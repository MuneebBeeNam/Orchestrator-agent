import { describe, expect, it } from 'vitest';
import {
  AntigravityAdapter,
  parseAgyModelsOutput,
  parseAgyUsageJson,
  parseAgyUsageOutput,
} from '../../src/providers/antigravity.js';
import { createInitialParserState } from '../../src/providers/types.js';

describe('AntigravityAdapter', () => {
  const adapter = new AntigravityAdapter();

  it('omits --effort for effort-suffixed models, passes it for base models, and sets headless permissions', () => {
    const planCmd = adapter.buildCommand({
      role: 'planner',
      model: 'gemini-4-neon-high',
      effort: 'medium',
      prompt: 'Architect storage layer',
      cwd: '/repo',
    });

    expect(planCmd.command).toBe('agy');
    expect(planCmd.args).toEqual([
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--model',
      'gemini-4-neon-high',
      '--mode',
      'plan',
      '-p=',
    ]);
    expect(planCmd.args).not.toContain('--effort');
    expect(planCmd.args).not.toContain('--dangerously-skip-permissions');
    expect(planCmd.stdin).toBeTruthy();
    expect(JSON.parse((planCmd.stdin ?? '').trim())).toEqual({
      event: 'user',
      message: {
        role: 'user',
        content: 'Architect storage layer',
      },
    });

    const baseModelCmd = adapter.buildCommand({
      role: 'planner',
      model: 'gemini-pro-orchestrator-neon',
      effort: 'high',
      prompt: 'Plan module',
      cwd: '/repo',
    });
    expect(baseModelCmd.args).toEqual(expect.arrayContaining(['--effort', 'high']));

    const autoImplCmd = adapter.buildCommand({
      role: 'implementer',
      model: 'gemini-4-carbon-medium',
      effort: 'medium',
      prompt: 'Commit and push',
      cwd: '/repo',
      sessionId: 'conv-77',
      permissionPolicy: 'full-access',
    });
    expect(autoImplCmd.args).toEqual(
      expect.arrayContaining(['--mode', 'auto', '--dangerously-skip-permissions']),
    );
    expect(autoImplCmd.args).toEqual(expect.arrayContaining(['--resume', 'conv-77']));
    expect(autoImplCmd.args).not.toContain('--effort');
    expect(autoImplCmd.args[autoImplCmd.args.length - 1]).toBe('-p=');

    const defaultImplCmd = adapter.buildCommand({
      role: 'implementer',
      model: 'gemini-4-carbon-medium',
      effort: 'medium',
      prompt: 'Write tests',
      cwd: '/repo',
    });
    expect(defaultImplCmd.args).toEqual(expect.arrayContaining(['--mode', 'auto', '--sandbox']));
    expect(defaultImplCmd.args).not.toContain('--dangerously-skip-permissions');

    const restrictedImplCmd = adapter.buildCommand({
      role: 'implementer',
      model: 'gemini-4-carbon-medium',
      effort: 'medium',
      prompt: 'Write tests',
      cwd: '/repo',
      permissionPolicy: 'edits-only',
    });
    expect(restrictedImplCmd.args).toEqual(expect.arrayContaining(['--mode', 'accept-edits']));
    expect(restrictedImplCmd.args).not.toContain('--dangerously-skip-permissions');
  });

  it('parses discovered TSV models and quota from agy models / agy usage output', () => {
    const models = parseAgyModelsOutput(
      [
        'gemini-4-neon-high\tGemini Neon (High)',
        'gemini-4-carbon-medium\tGemini Carbon (Medium)',
        'gemini-4-hydrogen-low\tGemini Hydrogen (Low)',
      ].join('\n'),
    );

    expect(models).toHaveLength(3);
    expect(models[0]).toMatchObject({
      id: 'gemini-4-neon-high',
      label: 'Gemini Neon (High)',
      tier: 'flagship',
      supportedEfforts: ['high'],
      defaultEffort: 'high',
      source: 'discovered',
    });
    expect(models[1]).toMatchObject({
      id: 'gemini-4-carbon-medium',
      label: 'Gemini Carbon (Medium)',
      tier: 'balanced',
      supportedEfforts: ['medium'],
      defaultEffort: 'medium',
    });
    expect(models[2]).toMatchObject({
      id: 'gemini-4-hydrogen-low',
      tier: 'fast',
      supportedEfforts: ['low'],
      defaultEffort: 'low',
    });

    const quota = parseAgyUsageOutput(
      [
        'Gemini Models\tWeekly Limit Remaining\t93%\t2026-12-30T20:43:06Z',
        'Gemini Models\tFive Hour Limit Remaining\t76%\t2026-12-27T19:07:35Z',
      ].join('\n'),
    );
    expect(quota?.fiveHourRemaining).toContain('76%');
    expect(quota?.fiveHourRemainingPercent).toBe(76);
    expect(quota?.fiveHourUsedPercent).toBe(24);
    expect(quota?.fiveHourResetsAt).toBe('2026-12-27T19:07:35.000Z');
    expect(quota?.weeklyRemaining).toContain('93%');
    expect(quota?.weeklyRemainingPercent).toBe(93);
    expect(quota?.summary).not.toContain('\t');
  });

  it('parses structured agy usage --json output with Gemini 5h and weekly buckets', () => {
    const jsonOut = JSON.stringify({
      status: 'SUCCESS',
      response: 'Gemini Models\tWeekly Limit Remaining\t93%\n',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                {
                  id: 'gemini-weekly',
                  name: 'Weekly Limit Remaining',
                  window: 'weekly',
                  remaining_fraction: 0.9333,
                  reset_time: '2026-12-30T20:43:06Z',
                },
                {
                  id: 'gemini-5h',
                  name: 'Five Hour Limit Remaining',
                  window: '5h',
                  remaining_fraction: 0.7605,
                  reset_time: '2026-12-27T19:07:35Z',
                },
              ],
            },
            {
              name: 'Claude and GPT models',
              buckets: [
                {
                  id: '3p-5h',
                  name: 'Five Hour Limit Remaining',
                  window: '5h',
                  remaining_fraction: 1,
                },
              ],
            },
          ],
        },
      },
    });

    const quota = parseAgyUsageJson(jsonOut);
    expect(quota).toMatchObject({
      provider: 'antigravity',
      fiveHourRemainingPercent: 76,
      fiveHourUsedPercent: 24,
      fiveHourResetsAt: '2026-12-27T19:07:35.000Z',
      weeklyRemainingPercent: 93,
      weeklyResetsAt: '2026-12-30T20:43:06.000Z',
    });
    expect(parseAgyUsageOutput(jsonOut)?.fiveHourRemainingPercent).toBe(76);
  });

  it('parses native agy stream-json init, step_update, result, and rate-limit events', () => {
    const state = createInitialParserState();

    const initEv = adapter.parseEventLine(
      JSON.stringify({
        event: 'init',
        conversation_id: 'agy-conv-1',
        init: { model: 'gemini-4-hydrogen-low' },
      }),
      state,
    );
    expect(initEv).toEqual([
      { type: 'session_init', provider: 'antigravity', sessionId: 'agy-conv-1' },
    ]);

    const deltaEv = adapter.parseEventLine(
      JSON.stringify({
        event: 'step_update',
        step_update: {
          conversation_id: 'agy-conv-1',
          step_index: 1,
          state: 'ACTIVE',
          step_type: 'agent_response',
          text_delta: 'Step 1\n',
        },
      }),
      state,
    );
    expect(deltaEv).toEqual([{ type: 'text_delta', provider: 'antigravity', text: 'Step 1\n' }]);

    const doneEv = adapter.parseEventLine(
      JSON.stringify({
        event: 'result',
        result: {
          conversation_id: 'agy-conv-1',
          status: 'SUCCESS',
          response: 'Step 1\n',
          usage: { input_tokens: 500, output_tokens: 40 },
        },
      }),
      state,
    );
    expect(doneEv.some((e) => e.type === 'usage')).toBe(true);
    expect(doneEv.some((e) => e.type === 'done')).toBe(true);
    expect(state.usage.inputTokens).toBe(500);

    const errState = createInitialParserState();
    const errEv = adapter.parseEventLine(
      JSON.stringify({
        event: 'result',
        result: {
          conversation_id: 'agy-conv-2',
          status: 'ERROR',
          error: 'Quota exceeded for 5-hour window; resets at 18:00 UTC.',
        },
      }),
      errState,
    );
    expect(errState.rateLimited).toBe(true);
    expect(errState.retryAfterText).toBe('18:00 UTC');
    expect(errEv.some((e) => e.type === 'rate_limited')).toBe(true);

    // Cancelled / denied turns must be surfaced as errors, never silently marked completed
    const cancelState = createInitialParserState();
    const toolStartEv = adapter.parseEventLine(
      JSON.stringify({
        event: 'step_update',
        step_update: {
          state: 'ACTIVE',
          step_type: 'tool',
          tool_name: 'run_command',
          tool_info: { name: 'run_command', parameters: { CommandLine: 'git add test.txt' } },
        },
      }),
      cancelState,
    );
    expect(toolStartEv).toEqual([
      {
        type: 'tool_use',
        provider: 'antigravity',
        tool: 'run_command',
        summary: 'git add test.txt',
      },
    ]);

    const toolFailEv = adapter.parseEventLine(
      JSON.stringify({
        event: 'step_update',
        step_update: {
          state: 'ERROR',
          step_type: 'tool',
          tool_name: 'run_command',
          tool_info: { name: 'run_command', error: 'user denied permission' },
        },
      }),
      cancelState,
    );
    expect(toolFailEv).toEqual([
      {
        type: 'tool_result',
        provider: 'antigravity',
        tool: 'run_command',
        ok: false,
        summary: 'user denied permission',
      },
    ]);

    const cancelResultEv = adapter.parseEventLine(
      JSON.stringify({
        event: 'result',
        result: {
          conversation_id: 'agy-conv-3',
          status: 'CANCELLED',
          response: '',
        },
      }),
      cancelState,
    );
    expect(cancelResultEv.some((e) => e.type === 'error')).toBe(true);
    expect(cancelResultEv.some((e) => e.type === 'done')).toBe(false);
    expect(cancelState.lastError).toContain('cancelled');
    expect(cancelState.lastError).toContain('run_command');
  });
});

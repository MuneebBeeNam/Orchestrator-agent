import { formatDetailedQuotaLines, getQuotaWindows } from '../../src/orchestrator/quota.js';
import { describe, expect, it } from 'vitest';
import {
  CodexAdapter,
  parseCodexModelsJson,
  parseCodexRateLimitsResult,
} from '../../src/providers/codex.js';
import { createInitialParserState } from '../../src/providers/types.js';

describe('CodexAdapter', () => {
  const adapter = new CodexAdapter();

  it('builds read-only planner exec command with stdin marker and temp output file', () => {
    const built = adapter.buildCommand({
      role: 'planner',
      model: 'gpt-5.4',
      effort: 'max',
      prompt: 'Plan module refactor',
      cwd: '/repo',
      systemPrompt: 'Planner instructions',
    });

    expect(built.command).toBe('codex');
    expect(built.args.slice(0, 2)).toEqual(['exec', '--json']);
    expect(built.args).toEqual(expect.arrayContaining(['-C', '/repo', '-m', 'gpt-5.4']));
    expect(built.args).toEqual(expect.arrayContaining(['--effort', 'xhigh']));
    expect(built.args).toEqual(expect.arrayContaining(['-s', 'read-only']));
    expect(built.args[built.args.length - 1]).toBe('-');
    expect(built.outputFile).toBeTruthy();
    expect(built.stdin).toContain('<instructions>');
    expect(built.stdin).toContain('Plan module refactor');
  });

  it('builds resume command when sessionId is provided', () => {
    const built = adapter.buildCommand({
      role: 'implementer',
      model: 'gpt-5.3-codex',
      effort: 'medium',
      prompt: 'Apply fixes',
      cwd: '/repo',
      sessionId: 'thread-999',
    });

    expect(built.args.slice(0, 5)).toEqual([
      'exec',
      '--approve-for-me',
      'resume',
      'thread-999',
      '--json',
    ]);
    expect(built.args[built.args.length - 1]).toBe('-');
  });

  it('keeps a resumed planner or reviewer read-only', () => {
    for (const role of ['planner', 'reviewer'] as const) {
      const { args } = adapter.buildCommand({
        role,
        model: 'gpt-6.3-astra',
        effort: 'high',
        prompt: 'Review',
        cwd: '/repo',
        sessionId: 'thread-1',
        permissionPolicy: 'full-access',
      });
      expect(args.slice(0, 5)).toEqual(['exec', '-s', 'read-only', 'resume', 'thread-1']);
      expect(args).not.toContain('--dangerously-bypass-approvals-and-sandbox');
    }
  });

  it('sandboxes by default and bypasses the sandbox only for full-access', () => {
    const defaultCmd = adapter.buildCommand({
      role: 'implementer',
      model: 'gpt-6.2-sol',
      effort: 'medium',
      prompt: 'Edit file',
      cwd: '/repo',
    });
    // Codex rejects `--approve-for-me` combined with `-s`.
    expect(defaultCmd.args).toContain('--approve-for-me');
    expect(defaultCmd.args).not.toContain('-s');
    expect(defaultCmd.args).not.toContain('--dangerously-bypass-approvals-and-sandbox');

    const fullAccessCmd = adapter.buildCommand({
      role: 'implementer',
      model: 'gpt-6.2-sol',
      effort: 'medium',
      prompt: 'Commit and push',
      cwd: '/repo',
      permissionPolicy: 'full-access',
    });
    expect(fullAccessCmd.args).toContain('--dangerously-bypass-approvals-and-sandbox');

    const editsOnlyCmd = adapter.buildCommand({
      role: 'implementer',
      model: 'gpt-6.2-sol',
      effort: 'medium',
      prompt: 'Edit file',
      cwd: '/repo',
      permissionPolicy: 'edits-only',
    });
    expect(editsOnlyCmd.args).toEqual(expect.arrayContaining(['-s', 'workspace-write']));
    expect(editsOnlyCmd.args).not.toContain('--approve-for-me');
    expect(editsOnlyCmd.args).not.toContain('--dangerously-bypass-approvals-and-sandbox');
  });

  it('parses Codex JSONL stream events cleanly', () => {
    const state = createInitialParserState();

    const startEvents = adapter.parseEventLine(
      JSON.stringify({ type: 'thread.started', thread_id: 'th-42' }),
      state,
    );
    expect(startEvents).toEqual([{ type: 'session_init', provider: 'codex', sessionId: 'th-42' }]);

    const cmdEvents = adapter.parseEventLine(
      JSON.stringify({
        type: 'item.started',
        item: { type: 'command_execution', command: 'npm test' },
      }),
      state,
    );
    expect(cmdEvents).toEqual([
      { type: 'tool_use', provider: 'codex', tool: 'shell', summary: 'npm test' },
    ]);

    const msgEvents = adapter.parseEventLine(
      JSON.stringify({
        type: 'item.completed',
        item: { type: 'agent_message', text: 'Implemented and verified.' },
      }),
      state,
    );
    expect(msgEvents).toEqual([
      { type: 'text_delta', provider: 'codex', text: 'Implemented and verified.' },
    ]);

    const doneEvents = adapter.parseEventLine(
      JSON.stringify({
        type: 'turn.completed',
        usage: { input_tokens: 900, output_tokens: 210 },
      }),
      state,
    );
    expect(doneEvents.some((e) => e.type === 'usage')).toBe(true);
    expect(doneEvents.some((e) => e.type === 'done')).toBe(true);
  });

  it('flags rate limit errors from turn.failed payloads', () => {
    const state = createInitialParserState();
    const events = adapter.parseEventLine(
      JSON.stringify({
        type: 'turn.failed',
        error: { message: 'HTTP 429 rate limit exceeded. Try again in 45 minutes.' },
      }),
      state,
    );

    expect(state.rateLimited).toBe(true);
    expect(state.retryAfterText).toBe('45 minutes');
    expect(events[0]).toMatchObject({ type: 'rate_limited', provider: 'codex' });
  });

  it('parses live Codex models from `codex debug models` JSON output', () => {
    const stdout = [
      'WARNING: failed to clean up stale arg0 temp dirs',
      JSON.stringify({
        models: [
          {
            slug: 'gpt-6.2-sol',
            display_name: 'GPT-6.2-Sol',
            description: 'Fast coding model',
            visibility: 'list',
            priority: 3,
            default_reasoning_level: 'low',
            supported_reasoning_levels: [
              { effort: 'low' },
              { effort: 'medium' },
              { effort: 'high' },
            ],
          },
          {
            slug: 'gpt-6.3-astra',
            display_name: 'GPT-6.3-Astra',
            description: 'Flagship Codex model',
            visibility: 'list',
            priority: 1,
            default_reasoning_level: 'low',
            supported_reasoning_levels: [
              { effort: 'low' },
              { effort: 'medium' },
              { effort: 'high' },
              { effort: 'xhigh' },
              { effort: 'max' },
              { effort: 'ultra' },
            ],
          },
          {
            slug: 'codex-auto-review',
            display_name: 'Codex Auto Review',
            visibility: 'hide',
            priority: 13,
          },
        ],
      }),
    ].join('\n');

    const models = parseCodexModelsJson(stdout);
    expect(models.map((m) => m.id)).toEqual(['gpt-6.3-astra', 'gpt-6.2-sol']);
    expect(models[0]).toMatchObject({
      label: 'GPT-6.3-Astra',
      tier: 'flagship',
      source: 'discovered',
      supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    });
    expect(models[1]).toMatchObject({
      label: 'GPT-6.2-Sol',
      tier: 'balanced',
    });
  });

  it('parses Codex app-server account/rateLimits/read payloads', () => {
    const quota = parseCodexRateLimitsResult({
      rateLimits: {
        limitId: 'codex',
        primary: {
          usedPercent: 18,
          windowDurationMins: 300,
          resetsAt: 1798410728,
        },
        secondary: {
          usedPercent: 12,
          windowDurationMins: 10080,
          resetsAt: 1798997528,
        },
      },
    });

    expect(quota).toMatchObject({
      provider: 'codex',
      fiveHourUsedPercent: 18,
      fiveHourRemainingPercent: 82,
      fiveHourResetsAt: new Date(1798410728 * 1000).toISOString(),
      weeklyRemainingPercent: 88,
      weeklyResetsAt: new Date(1798997528 * 1000).toISOString(),
    });
    expect(quota?.longWindow).toBeUndefined();
    expect(parseCodexRateLimitsResult({})).toBeNull();
    expect(parseCodexRateLimitsResult(null)).toBeNull();
  });

  it('does not call a 30-day limit weekly', () => {
    const now = Date.parse('2026-12-28T00:00:00.000Z');
    const resetsAt = now / 1000 + 30 * 24 * 3600 - 60;
    for (const primary of [
      { usedPercent: 0, windowDurationMins: 43200, resetsAt },
      // Close to its reset, only the duration tells the windows apart.
      { usedPercent: 0, windowDurationMins: 43200, resetsAt: now / 1000 + 3600 },
    ]) {
      const quota = parseCodexRateLimitsResult({ rateLimits: { primary } }, now);
      expect(quota).toMatchObject({ longWindow: 'month', summary: 'Monthly: 100% left' });
      expect(getQuotaWindows(quota, now)[0]).toMatchObject({ label: 'month', percent: 100 });
      expect(formatDetailedQuotaLines(quota, now)[0]).toContain('Monthly:  100% left · resets in');
    }
  });
});

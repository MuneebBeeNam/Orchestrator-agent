import { describe, expect, it } from 'vitest';
import {
  AntigravityAdapter,
  parseAgyModelsOutput,
  parseAgyUsageOutput,
} from '../../src/providers/antigravity.js';
import { createInitialParserState } from '../../src/providers/types.js';

describe('AntigravityAdapter', () => {
  const adapter = new AntigravityAdapter();

  it('builds agy print stream-json command for plan and implement roles', () => {
    const planCmd = adapter.buildCommand({
      role: 'planner',
      model: 'Gemini 4 Neon',
      effort: 'high',
      prompt: 'Architect storage layer',
      cwd: '/repo',
    });

    expect(planCmd.command).toBe('agy');
    expect(planCmd.args).toEqual([
      '-p',
      '--output-format',
      'stream-json',
      '--model',
      'Gemini 4 Neon',
      '--effort',
      'high',
      '--mode',
      'plan',
    ]);

    const implCmd = adapter.buildCommand({
      role: 'implementer',
      model: 'Gemini 4 Carbon',
      effort: 'medium',
      prompt: 'Write tests',
      cwd: '/repo',
      sessionId: 'conv-77',
      permissionPolicy: 'accept-edits',
    });

    expect(implCmd.args).toEqual(expect.arrayContaining(['--mode', 'accept-edits']));
    expect(implCmd.args).toEqual(expect.arrayContaining(['--resume', 'conv-77']));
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
      source: 'discovered',
    });
    expect(models[1]).toMatchObject({
      id: 'gemini-4-carbon-medium',
      label: 'Gemini Carbon (Medium)',
      tier: 'balanced',
    });
    expect(models[2]).toMatchObject({
      id: 'gemini-4-hydrogen-low',
      tier: 'fast',
    });

    const quota = parseAgyUsageOutput(
      [
        'Gemini Models\t5-Hour Limit Remaining\t78%\t2026-12-24T06:00:00Z',
        'Gemini Models\tWeekly Limit Remaining\t96%\t2026-12-30T20:43:06Z',
      ].join('\n'),
    );
    expect(quota?.fiveHourRemaining).toContain('78%');
    expect(quota?.weeklyRemaining).toContain('96%');
    expect(quota?.summary).not.toContain('\t');
  });

  it('parses stream-json events and rate limits', () => {
    const state = createInitialParserState();

    const ev1 = adapter.parseEventLine(
      JSON.stringify({ type: 'text_delta', conversation_id: 'agy-conv-1', text: 'Step 1\n' }),
      state,
    );
    expect(ev1).toEqual([
      { type: 'session_init', provider: 'antigravity', sessionId: 'agy-conv-1' },
      { type: 'text_delta', provider: 'antigravity', text: 'Step 1\n' },
    ]);

    const ev2 = adapter.parseEventLine(
      JSON.stringify({
        type: 'error',
        message: 'Quota exceeded for 5-hour window; resets at 18:00 UTC.',
      }),
      state,
    );
    expect(state.rateLimited).toBe(true);
    expect(state.retryAfterText).toBe('18:00 UTC');
    expect(ev2[0]).toMatchObject({ type: 'rate_limited', provider: 'antigravity' });
  });
});

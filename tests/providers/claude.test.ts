import { describe, expect, it } from 'vitest';
import {
  ClaudeAdapter,
  parseClaudeRateLimitEvent,
  parseClaudeUsageJson,
} from '../../src/providers/claude.js';
import { createInitialParserState } from '../../src/providers/types.js';

describe('ClaudeAdapter', () => {
  const adapter = new ClaudeAdapter();

  it('builds read-only plan command with effort, model, system prompt, and stdin', () => {
    const built = adapter.buildCommand({
      role: 'planner',
      model: 'opus',
      effort: 'xhigh',
      prompt: 'Design auth middleware',
      cwd: '/repo',
      systemPrompt: 'Read-only planner',
    });

    expect(built.command).toBe('claude');
    expect(built.stdin).toBe('Design auth middleware');
    expect(built.args).toContain('-p');
    expect(built.args).toContain('stream-json');
    expect(built.args).toContain('--verbose');
    expect(built.args).toContain('--include-partial-messages');
    expect(built.args).toEqual(expect.arrayContaining(['--model', 'opus', '--effort', 'xhigh']));
    expect(built.args).toEqual(expect.arrayContaining(['--permission-mode', 'plan']));
    expect(built.args).toEqual(
      expect.arrayContaining(['--append-system-prompt', 'Read-only planner']),
    );
  });

  it('builds implementer command with acceptEdits and resume session ID', () => {
    const built = adapter.buildCommand({
      role: 'implementer',
      model: 'sonnet',
      effort: 'none',
      prompt: 'Implement step 1',
      cwd: '/repo',
      sessionId: 'sess-abc',
      permissionPolicy: 'accept-edits',
    });

    expect(built.args).toEqual(expect.arrayContaining(['--permission-mode', 'acceptEdits']));
    expect(built.args).toEqual(expect.arrayContaining(['--effort', 'low']));
    expect(built.args).toEqual(expect.arrayContaining(['--resume', 'sess-abc']));
  });

  it('parses stream-json events cleanly including deltas, tool_use, usage, and session ID', () => {
    const state = createInitialParserState();

    const initEvents = adapter.parseEventLine(
      JSON.stringify({ type: 'system', subtype: 'init', session_id: 'claude-123' }),
      state,
    );
    expect(initEvents).toEqual([
      { type: 'session_init', provider: 'claude', sessionId: 'claude-123' },
    ]);

    const deltaEvents = adapter.parseEventLine(
      JSON.stringify({
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          delta: { type: 'text_delta', text: '# Plan\n' },
        },
      }),
      state,
    );
    expect(deltaEvents).toEqual([{ type: 'text_delta', provider: 'claude', text: '# Plan\n' }]);

    const toolEvents = adapter.parseEventLine(
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'src/cli.ts' } }],
        },
      }),
      state,
    );
    expect(toolEvents).toEqual([
      { type: 'tool_use', provider: 'claude', tool: 'Read', summary: 'src/cli.ts' },
    ]);

    const resultEvents = adapter.parseEventLine(
      JSON.stringify({
        type: 'result',
        result: '# Plan\n',
        usage: { input_tokens: 1200, output_tokens: 340 },
        total_cost_usd: 0.04,
      }),
      state,
    );
    expect(resultEvents.some((e) => e.type === 'usage')).toBe(true);
    expect(resultEvents.some((e) => e.type === 'done')).toBe(true);
    expect(state.accumulatedText).toBe('# Plan\n');
    expect(state.usage.inputTokens).toBe(1200);
  });

  it('detects 5-hour rate limit errors from Claude result payloads', () => {
    const state = createInitialParserState();
    const events = adapter.parseEventLine(
      JSON.stringify({
        type: 'result',
        is_error: true,
        result: 'You have hit your 5-hour usage limit. Please try again in 2h 15m.',
      }),
      state,
    );

    expect(state.rateLimited).toBe(true);
    expect(state.retryAfterText).toBe('2h 15m');
    expect(events).toEqual([
      expect.objectContaining({
        type: 'rate_limited',
        provider: 'claude',
        retryAfterText: '2h 15m',
      }),
    ]);
  });

  it('inserts a paragraph break between assistant text blocks separated by tool calls', () => {
    const state = createInitialParserState();

    adapter.parseEventLine(
      JSON.stringify({
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          delta: { type: 'text_delta', text: 'Checking git status.' },
        },
      }),
      state,
    );
    adapter.parseEventLine(
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use', name: 'Bash', input: { command: 'git status' } }],
        },
      }),
      state,
    );
    const secondDelta = adapter.parseEventLine(
      JSON.stringify({
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          delta: { type: 'text_delta', text: 'Working tree is clean.' },
        },
      }),
      state,
    );

    expect(secondDelta).toEqual([
      { type: 'text_delta', provider: 'claude', text: '\n\nWorking tree is clean.' },
    ]);
    expect(state.accumulatedText).toBe('Checking git status.\n\nWorking tree is clean.');
  });

  it('lists versioned Claude model names and IDs instead of generic Latest aliases', async () => {
    const models = await adapter.listModels();
    const ids = models.map((m) => m.id);
    expect(ids).toEqual([
      'claude-fable-5-2',
      'claude-opus-5-6',
      'claude-sonnet-5-6',
      'claude-haiku-5-5',
    ]);
    for (const model of models) {
      expect(model.label).not.toContain('(Latest)');
    }
  });

  it('parses zero-token claude /usage JSON output and returns null for API-key cost output', () => {
    const nowMs = Date.UTC(2026, 11, 27, 17, 0, 0);
    const stdout = JSON.stringify({
      is_error: false,
      num_turns: 0,
      result: [
        'You are currently using your subscription to power your Claude Code usage',
        '',
        'Current session: 3% used · 1h 22m of 5h · resets Dec 28, 2:10am (Asia/Karachi)',
        'Current week (all models): 29% used · day 7 of 7 · resets Dec 28, 9am (Asia/Karachi)',
      ].join('\n'),
    });

    const quota = parseClaudeUsageJson(stdout, nowMs);
    expect(quota).toMatchObject({
      provider: 'claude',
      fiveHourUsedPercent: 3,
      fiveHourRemainingPercent: 97,
      fiveHourResetsAt: new Date(nowMs + (300 - 82) * 60_000).toISOString(),
      fiveHourResetLabel: 'Dec 28, 2:10am',
      weeklyRemainingPercent: 71,
    });

    const subMinute = parseClaudeUsageJson(
      JSON.stringify({
        is_error: false,
        result: 'Current session: 0% used · <1m of 5h · resets 5:00am (UTC)',
      }),
      nowMs,
    );
    expect(subMinute?.fiveHourRemainingPercent).toBe(100);
    expect(subMinute?.fiveHourResetsAt).toBe(new Date(nowMs + 300 * 60_000).toISOString());

    const apiKeyOut = JSON.stringify({
      is_error: false,
      result: 'Estimated cost:        $0.0000\nUsage: 0 input, 0 output',
    });
    expect(parseClaudeUsageJson(apiKeyOut, nowMs)).toBeNull();
  });

  it('parses stream rate_limit_event and emits quota_update', () => {
    const payload = {
      type: 'rate_limit_event',
      session_id: 'claude-live-1',
      rate_limit_info: {
        status: 'allowed',
        rateLimitType: 'five_hour',
        resetsAt: 1798405800,
        unifiedWindows: {
          five_hour: { utilization: 0.14, resetsAt: 1798405800, status: 'allowed' },
          seven_day: { utilization: 0.29, resetsAt: 1798430400, status: 'allowed' },
        },
      },
    };

    const parsed = parseClaudeRateLimitEvent(payload);
    expect(parsed).toMatchObject({
      provider: 'claude',
      fiveHourUsedPercent: 14,
      fiveHourRemainingPercent: 86,
      fiveHourResetsAt: new Date(1798405800 * 1000).toISOString(),
      weeklyRemainingPercent: 71,
    });

    const state = createInitialParserState();
    const events = adapter.parseEventLine(JSON.stringify(payload), state);
    expect(events).toEqual([
      { type: 'session_init', provider: 'claude', sessionId: 'claude-live-1' },
      expect.objectContaining({
        type: 'quota_update',
        provider: 'claude',
        quota: expect.objectContaining({ fiveHourRemainingPercent: 86 }),
      }),
    ]);
  });
});

import { describe, expect, it } from 'vitest';
import { ClaudeAdapter } from '../../src/providers/claude.js';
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
});

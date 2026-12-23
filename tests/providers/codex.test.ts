import { describe, expect, it } from 'vitest';
import { CodexAdapter } from '../../src/providers/codex.js';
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

    expect(built.args.slice(0, 4)).toEqual(['exec', 'resume', 'thread-999', '--json']);
    expect(built.args[built.args.length - 1]).toBe('-');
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
});

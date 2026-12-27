import { PassThrough } from 'node:stream';
import { render } from 'ink';
import React from 'react';
import { describe, expect, it } from 'vitest';
import type { FeedEntry } from '../../src/orchestrator/engine.js';
import { StaticFeed } from '../../src/tui/components/Feed.js';

const entry = (n: number): FeedEntry => ({
  id: String(n),
  timestamp: '2026-01-01T00:00:00.000Z',
  kind: 'system',
  title: 'Note',
  text: `message-${n}.`,
  tools: [],
});

describe('StaticFeed', () => {
  it('prints every entry exactly once after the engine starts dropping old ones', async () => {
    const stdout = Object.assign(new PassThrough(), { columns: 100, rows: 30 });
    let output = '';
    stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));

    const limit = 5;
    const feedAt = (n: number, epoch = 0) =>
      React.createElement(StaticFeed, {
        epoch,
        columns: 100,
        entries: Array.from({ length: n }, (_, i) => entry(i + 1)).slice(-limit),
      });
    const app = render(feedAt(0), {
      stdout: stdout as unknown as NodeJS.WriteStream,
      patchConsole: false,
    });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 40));
    for (let n = 1; n <= 12; n++) {
      app.rerender(feedAt(n));
      await settle();
    }

    for (let n = 1; n <= 12; n++) {
      expect(output.split(`message-${n}.`), `message ${n}`).toHaveLength(2);
    }

    // Clearing the feed starts a new epoch, after which entries print again.
    output = '';
    app.rerender(feedAt(1, 1));
    await settle();
    expect(output).toContain('message-1.');
    app.unmount();
  });
});

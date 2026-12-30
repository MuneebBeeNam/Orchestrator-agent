import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import { render } from 'ink';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrchestrationEngine } from '../../src/orchestrator/engine.js';
import { BUILTIN_MODELS } from '../../src/providers/catalog.js';
import { ProviderRegistry } from '../../src/providers/registry.js';
import type { ProviderAdapter } from '../../src/providers/types.js';
import type * as ConfigModule from '../../src/storage/config.js';
import { getDefaultConfig, saveConfig } from '../../src/storage/config.js';
import { createWorkspaceSession } from '../../src/storage/sessions.js';
import { App } from '../../src/tui/App.js';
import type { ProviderId, ProviderRunRequest, ProviderStatus, QuotaInfo } from '../../src/types.js';
import { removeTempDir } from '../helpers/temp-dir.js';

// Never write to the real ~/.orchestrator-agent/config.json from a test.
vi.mock('../../src/storage/config.js', async (importOriginal) => ({
  ...(await importOriginal<typeof ConfigModule>()),
  saveConfig: vi.fn(async () => ({})),
}));

const KEY = {
  enter: '\r',
  newline: '\n',
  escape: '\x1b',
  tab: '\t',
  up: '\x1b[A',
  down: '\x1b[B',
  backspace: '\x7f',
  clearLine: '\x15',
};
const STATUSES = (['claude', 'codex', 'antigravity'] as const).map((id): ProviderStatus => ({
  id,
  displayName: id,
  binaryName: id,
  installed: true,
  authenticated: true,
  loginCommand: '',
  installHint: '',
  quota: {
    provider: id,
    summary: '',
    fiveHourRemainingPercent: 82,
    weeklyRemainingPercent: 9,
    fetchedAt: '2026-01-01T00:00:00.000Z',
  },
}));
const PLAN = Array.from({ length: 60 }, (_, i) => `- step number ${i + 1}.`).join('\n');
const DIFF = 'diff --git a/a.txt b/a.txt\n@@ -0,0 +1 @@\n+added line\n';

let cwd: string;
let cleanup: Array<() => void> = [];

beforeEach(async () => {
  cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'orch-app-'));
  await fs.writeFile(path.join(cwd, 'input-parser.ts'), '');
  vi.mocked(saveConfig).mockClear();
});

afterEach(async () => {
  cleanup.forEach((fn) => fn());
  cleanup = [];
  await removeTempDir(cwd);
});

async function startApp({
  columns = 120,
  rows = 40,
  getUsage = async () => null,
}: {
  columns?: number;
  rows?: number;
  getUsage?: (id: ProviderId) => Promise<QuotaInfo | null>;
} = {}) {
  const prompts: ProviderRunRequest[] = [];
  const adapter = (id: ProviderId) =>
    ({
      id,
      getUsage: () => getUsage(id),
      detect: async () => STATUSES.find((st) => st.id === id),
      listModels: async () => BUILTIN_MODELS.filter((m) => m.provider === id),
      run: async (req: ProviderRunRequest) => {
        prompts.push(req);
        return {
          provider: id,
          model: req.model,
          effort: req.effort,
          role: req.role,
          text: req.role === 'planner' ? PLAN : 'Built it.',
          durationMs: 1,
          rateLimited: false,
          exitCode: 0,
        };
      },
    }) as unknown as ProviderAdapter;
  const registry = new ProviderRegistry([
    adapter('claude'),
    adapter('codex'),
    adapter('antigravity'),
  ]);
  const engine = new OrchestrationEngine({
    cwd,
    registry,
    config: getDefaultConfig(),
    session: await createWorkspaceSession(cwd),
    workTree: { capture: async () => 'tree', diffSince: async () => DIFF },
  });

  const stdin = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode: () => undefined,
    ref: () => undefined,
    unref: () => undefined,
  });
  const stdout = Object.assign(new PassThrough(), { columns, rows });
  let raw = '';
  let last = '';
  stdout.on('data', (chunk: Buffer) => {
    raw += chunk.toString();
    const text = stripVTControlCharacters(chunk.toString());
    if (text.trim()) last = text;
  });
  const app = render(
    React.createElement(App, {
      cwd,
      engine,
      registry,
      initialStatuses: STATUSES,
      initialModels: BUILTIN_MODELS,
    }),
    {
      stdin: stdin as unknown as NodeJS.ReadStream,
      stdout: stdout as unknown as NodeJS.WriteStream,
      patchConsole: false,
      exitOnCtrlC: false,
    },
  );
  cleanup.push(() => app.unmount());
  // Unread keys would be merged into one, as if they had been pasted.
  // A timer here would let React's delayed effects run and hide lost keys.
  const keyRead = async () => {
    while (stdin.readableLength > 0) await new Promise<void>((r) => process.nextTick(r));
  };

  return {
    engine,
    prompts,
    raw: () => raw,
    /** Sends keys as separate events, with no time for React's delayed effects in between. */
    async pressAtOnce(...keys: string[]) {
      for (const key of keys) {
        stdin.write(key);
        await keyRead();
      }
    },
    /** The most recently drawn frame. */
    screen: () => last,
    async press(...keys: string[]) {
      for (const key of keys) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        stdin.write(key);
        await keyRead();
      }
      await new Promise((resolve) => setTimeout(resolve, 60));
    },
  };
}

describe('App', () => {
  it('runs a task through plan review, scrolling, approval, changes and acceptance', async () => {
    const app = await startApp();
    await app.press('Implement a widget', KEY.enter);
    await expect.poll(app.screen).toContain('Review the plan');
    expect(app.screen()).toContain('step number 1.');
    expect(app.screen()).not.toContain('step number 60.');
    await app.press('G');
    expect(app.screen()).toContain('step number 60.');

    await app.press('a');
    await expect.poll(app.screen).toContain('Request changes');
    expect(app.screen()).toContain('+ added line');

    await app.press('c', 'Rename it', KEY.enter);
    await expect.poll(() => app.prompts.length).toBe(3);
    expect(app.prompts[2]).toMatchObject({ role: 'implementer' });
    expect(app.prompts[2]?.prompt).toContain('Rename it');
    await expect.poll(app.screen).toContain('Request changes');
    await app.press(KEY.enter);
    expect(app.screen()).toContain('Describe a task');
    expect(app.engine.getSnapshot().session.runs[0]?.outcome).toBe('completed');
  });

  it('shows the new usage after every turn, however slowly the CLI reports it', async () => {
    const app = await startApp({
      getUsage: async (id) => {
        // The screen is redrawn several times before a real CLI has answered.
        await new Promise((resolve) => setTimeout(resolve, 300));
        return {
          provider: id,
          summary: '',
          weeklyRemainingPercent: id === 'codex' ? 64 : 37,
          fetchedAt: new Date().toISOString(),
        };
      },
    });
    const { planner, implementer } = app.engine.getSnapshot().config;
    const percent = (id: ProviderId) => (id === 'codex' ? '64%' : '37%');
    expect(planner.provider).not.toBe(implementer.provider);

    await app.press('Implement a widget', KEY.enter);
    await expect.poll(app.screen).toContain('Review the plan');
    await app.press('a');
    await expect.poll(app.screen).toContain('Request changes');
    await app.press(KEY.enter);
    await expect.poll(app.screen).toContain(percent(planner.provider));
    await expect.poll(app.screen).toContain(percent(implementer.provider));
  });

  it('shows how much of each limit a run used', async () => {
    const left: Partial<Record<ProviderId, number>> = {};
    const app = await startApp({
      getUsage: async (id) => {
        left[id] = (left[id] ?? 100) - 4;
        return {
          provider: id,
          summary: '',
          fiveHourRemainingPercent: left[id],
          fetchedAt: new Date().toISOString(),
        };
      },
    });
    await app.press('Implement a widget', KEY.enter);
    await expect.poll(app.screen).toContain('Review the plan');
    await app.press('a');
    await expect.poll(app.screen).toContain('Request changes');
    await expect.poll(app.raw).toContain('Usage for This Run');
    expect(app.raw()).toMatch(/\w+ 4% · \w+ 4% of the 5h limit/);
  });

  it('loses no keys that arrive before the previous one is fully processed', async () => {
    const app = await startApp();
    await app.press(' ', KEY.backspace);
    await app.pressAtOnce('/ask ', 'w', 'h', 'y', KEY.enter);
    await expect.poll(() => app.prompts.length).toBe(1);
    expect(app.prompts[0]!.prompt).toContain('why');
  });

  it('chooses permissions from a menu, and flags full access in the header', async () => {
    const app = await startApp();
    const policy = () => app.engine.getSnapshot().config.implementerPermissionPolicy;

    await app.press('/permissions', KEY.enter);
    expect(app.screen()).toMatch(/❯ sandboxed\s+✓/);
    await app.press(KEY.down, KEY.escape);
    expect(policy()).toBe('sandboxed');
    expect(saveConfig).not.toHaveBeenCalled();

    await app.press('/permissions auto', KEY.enter);
    expect(app.raw()).toContain('Unknown Value "auto"');
    expect(policy()).toBe('sandboxed');

    await app.press('/permissions', KEY.enter, KEY.up, KEY.enter);
    expect(policy()).toBe('full-access');
    expect(app.screen()).toContain('Full Access');
    expect(saveConfig).toHaveBeenCalledOnce();
  });

  it('edits several lines, completes files, and recalls history without losing a draft', async () => {
    const app = await startApp();
    await app.press('/ask first line', KEY.newline, 'about @pars');
    await expect.poll(app.screen).toContain('❯ input-parser.ts');
    await app.press(KEY.tab, KEY.enter);
    await expect.poll(() => app.prompts.length).toBe(1);
    expect(app.prompts[0]?.prompt).toContain('first line\nabout @input-parser.ts');

    await expect.poll(app.screen).toContain('Describe a task');
    await app.press('unsent', KEY.up);
    expect(app.screen()).toContain('/ask first line');
    await app.press(KEY.down);
    expect(app.screen()).toContain('unsent');
  });

  it('moves through wrapped text with the arrows before it opens the history', async () => {
    const app = await startApp({ columns: 60 });
    await app.press('/ask older', KEY.enter);
    await expect.poll(() => app.prompts.length).toBe(1);
    await expect.poll(app.screen).toContain('Describe a task');

    // 52 characters fit in a row, so this takes three.
    const long = 'x'.repeat(120);
    await app.press(long, KEY.up, 'A', KEY.up, 'B');
    expect(app.screen()).not.toContain('older');
    await app.press(KEY.up);
    expect(app.screen()).toContain('/ask older');
    await app.press(KEY.down, KEY.enter);
    await expect.poll(() => app.prompts.length).toBe(2);
    const text = app.prompts[1]!.prompt;
    expect(text).toMatch(/x+Bx+Ax+/);
  });

  it.each([
    [80, 24],
    [86, 26],
    [156, 45],
  ])(
    'never outgrows a %i×%i terminal, which would clear the scrollback',
    { timeout: 20_000 },
    async (columns, rows) => {
      const app = await startApp({ columns, rows });
      await app.press('/', KEY.escape, KEY.clearLine);
      await app.press(Array(12).fill('line').join('\n'), KEY.newline, '@');
      await expect.poll(app.screen).toContain('input-parser.ts');
      await app.press(KEY.escape, ...Array(13).fill([KEY.clearLine, KEY.backspace]).flat());
      for (const command of ['/usage', '/models', '/theme']) {
        await app.press(command, KEY.enter, KEY.escape);
      }
      await app.press('Implement a widget', KEY.enter);
      await expect.poll(app.screen).toContain('Review the plan');
      await app.press('a');
      await expect.poll(app.screen).toContain('Request changes');

      expect(app.raw()).toContain('Providers and limits');
      expect(app.raw()).toContain('soft pastel colors');
      expect(app.raw()).not.toContain('\x1b[2J');
    },
  );
});

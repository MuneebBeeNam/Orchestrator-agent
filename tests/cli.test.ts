import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import spawn from 'cross-spawn';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pkg from '../package.json';
import { removeTempDir } from './helpers/temp-dir.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const tsx = pathToFileURL(path.join(root, 'node_modules/tsx/dist/loader.mjs')).href;

let dir: string;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orch-cli-'));
});

afterAll(async () => {
  await removeTempDir(dir);
});

/** Runs the CLI with an empty home folder and PATH, so no real provider or setting is used. */
async function orch(...args: string[]): Promise<{ code: number | null; output: string }> {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PATH'),
  );
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['--import', tsx, path.join(root, 'src/cli.ts'), ...args],
      { cwd: dir, env: { ...env, PATH: '', HOME: dir, USERPROFILE: dir }, stdio: 'pipe' },
    );
    let output = '';
    child.stdout?.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr?.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stdin?.end();
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, output }));
  });
}

describe.concurrent('orch', { timeout: 30_000 }, () => {
  it('reports the package version', async () => {
    expect((await orch('--version')).output.trim()).toBe(pkg.version);
  });

  it('applies run flags that the main command also defines', async () => {
    const { code, output } = await orch(
      ...['run', 'Implement a widget', '--auto', '--review', '--no-smart'],
      ...['--planner', 'antigravity:plan-model', '--planner-effort', 'low'],
      ...['--impl', 'codex:impl-model', '--impl-effort', 'high'],
    );
    expect(output).toContain(
      'Planner: antigravity:plan-model [low] -> Implementer: codex:impl-model [high] (auto)',
    );
    // No provider is installed here, so the run must fail visibly.
    expect(code).toBe(1);
    expect(output.split('[Planner]')).toHaveLength(2);
  });

  it('rejects an unknown permission policy', async () => {
    const { code, output } = await orch('run', 'x', '--permissions', 'auto');
    expect(code).toBe(1);
    expect(output).toContain('Unknown permission policy');
  });
});

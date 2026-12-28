import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createWorkTreeTracker, listWorkspaceFiles } from '../../src/orchestrator/git.js';
import { execCapture } from '../../src/providers/process.js';
import { createWorkspaceSession } from '../../src/storage/sessions.js';
import { removeTempDir } from '../helpers/temp-dir.js';

let dir: string;

async function git(...args: string[]): Promise<string> {
  const res = await execCapture(
    'git',
    ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args],
    { cwd: dir },
  );
  if (res.exitCode !== 0) throw new Error(res.stderr);
  return res.stdout;
}

const write = (name: string, text: string) => fs.writeFile(path.join(dir, name), text);

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orch-git-'));
});

afterEach(async () => {
  await removeTempDir(dir);
});

describe('createWorkTreeTracker', () => {
  it('sees edited, new, staged and committed files, but not earlier changes', async () => {
    await git('init', '-q');
    await write('edited.txt', 'before\n');
    await write('mine.txt', 'original\n');
    await git('add', '.');
    await git('commit', '-qm', 'init');
    await write('mine.txt', 'user change made before the run\n');

    const tracker = createWorkTreeTracker(dir);
    const baseline = await tracker.capture();
    expect(baseline).toMatch(/^[0-9a-f]{40,64}$/);

    await write('committed.txt', 'committed content\n');
    await git('add', 'committed.txt');
    await git('commit', '-qm', 'by agent');
    await write('staged.txt', 'staged content\n');
    await git('add', 'staged.txt');
    await write('new.txt', 'new content\n');
    await write('edited.txt', 'after\n');
    await fs.mkdir(path.join(dir, '.orchestrator'));
    await write('.orchestrator/plan.md', 'internal state\n');
    const statusBefore = await git('status', '--short');

    const diff = await tracker.diffSince(baseline!);
    for (const text of ['+committed content', '+staged content', '+new content', '+after']) {
      expect(diff).toContain(text);
    }
    expect(diff).not.toContain('user change');
    expect(diff).not.toContain('internal state');
    // The user's own staging area is untouched.
    expect(await git('status', '--short')).toBe(statusBefore);
  });

  it('works before the first commit and when .orchestrator is ignored', async () => {
    await git('init', '-q');
    await write('.gitignore', '.orchestrator/\n');
    await fs.mkdir(path.join(dir, '.orchestrator'));
    await write('.orchestrator/plan.md', 'internal state\n');

    const tracker = createWorkTreeTracker(dir);
    const baseline = await tracker.capture();
    await write('first.txt', 'first content\n');
    expect(await tracker.diffSince(baseline!)).toContain('+first content');
  });

  it('keeps saved plans and sessions out of git without touching the project', async () => {
    await git('init', '-q');
    await createWorkspaceSession(dir);
    expect(await git('status', '--short')).toBe('');
  });

  it('lists files for completion, without ignored ones, in and outside of git', async () => {
    await fs.mkdir(path.join(dir, 'src'));
    await fs.mkdir(path.join(dir, 'node_modules'));
    await write('src/a.ts', '');
    await write('node_modules/x.js', '');
    expect(await listWorkspaceFiles(dir)).toEqual(['src/a.ts']);

    await git('init', '-q');
    await write('.gitignore', 'node_modules\n');
    expect((await listWorkspaceFiles(dir)).sort()).toEqual(['.gitignore', 'src/a.ts']);
  });

  it('returns nothing outside a git repository', async () => {
    expect(await createWorkTreeTracker(dir).capture()).toBeUndefined();
  });
});

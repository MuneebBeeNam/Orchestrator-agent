import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execCapture } from '../providers/process.js';

export interface GitContext {
  branch?: string;
  status?: string;
  diff?: string;
}

export type GitContextProvider = () => Promise<GitContext>;

/**
 * Snapshots the working tree so a later diff shows everything a run changed: edited, staged,
 * brand-new, and committed files, without the changes that were already there beforehand.
 */
export interface WorkTreeTracker {
  capture(): Promise<string | undefined>;
  diffSince(baseline: string): Promise<string | undefined>;
}

const SNAPSHOT_TIMEOUT_MS = 30_000;

export async function readGitContext(cwd: string): Promise<GitContext> {
  const [branchRes, statusRes, diffRes] = await Promise.all([
    execCapture('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd, timeoutMs: 3000 }),
    execCapture('git', ['status', '--short'], { cwd, timeoutMs: 3000 }),
    execCapture('git', ['diff', 'HEAD'], { cwd, timeoutMs: 4000 }),
  ]);

  return {
    branch: branchRes.exitCode === 0 ? branchRes.stdout.trim() || undefined : undefined,
    status: statusRes.exitCode === 0 ? statusRes.stdout.trim() : undefined,
    diff: diffRes.exitCode === 0 ? diffRes.stdout : undefined,
  };
}

async function captureTree(cwd: string): Promise<string | undefined> {
  const indexRes = await execCapture('git', ['rev-parse', '--git-path', 'index'], {
    cwd,
    timeoutMs: 5000,
  });
  if (indexRes.exitCode !== 0) return undefined;

  // Work on a copy of the index so the user's own staging area is never touched.
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'orch-index-'));
  try {
    const tempIndex = path.join(tempDir, 'index');
    // A repository without any staged file has no index yet; git then creates the temporary one.
    await fs.copyFile(path.resolve(cwd, indexRes.stdout.trim()), tempIndex).catch(() => undefined);

    const options = {
      cwd,
      env: { GIT_INDEX_FILE: tempIndex },
      timeoutMs: SNAPSHOT_TIMEOUT_MS,
    };
    const addRes = await execCapture('git', ['add', '-A', '--', ':/'], options);
    if (addRes.exitCode !== 0) return undefined;
    const treeRes = await execCapture('git', ['write-tree'], options);
    return treeRes.exitCode === 0 ? treeRes.stdout.trim() || undefined : undefined;
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

const MAX_LISTED_FILES = 20_000;

/** Lists workspace files for `@file` completion, leaving out whatever git ignores. */
export async function listWorkspaceFiles(cwd: string): Promise<string[]> {
  const res = await execCapture(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
    { cwd, timeoutMs: 5000 },
  );
  if (res.exitCode === 0) {
    return [...new Set(res.stdout.split('\0').filter(Boolean))].slice(0, MAX_LISTED_FILES);
  }

  // Not a git repository: walk a few levels instead.
  const files: string[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    const entries = await fs.readdir(path.join(cwd, dir), { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (files.length >= 2000) return;
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const relative = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isFile()) files.push(relative);
      else if (entry.isDirectory() && depth < 4) await walk(relative, depth + 1);
    }
  };
  await walk('', 0);
  return files;
}

export function createWorkTreeTracker(cwd: string): WorkTreeTracker {
  return {
    capture: () => captureTree(cwd),
    async diffSince(baseline) {
      const current = await captureTree(cwd);
      if (!current) return undefined;
      const res = await execCapture(
        'git',
        [
          'diff',
          '--no-color',
          '--no-ext-diff',
          '--stat',
          '--patch',
          baseline,
          current,
          '--',
          ':/',
          // Excluded here because `git add` fails on an excluded path that is also ignored.
          ':(exclude).orchestrator',
        ],
        { cwd, timeoutMs: SNAPSHOT_TIMEOUT_MS },
      );
      return res.exitCode === 0 ? res.stdout : undefined;
    },
  };
}

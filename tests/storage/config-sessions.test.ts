import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  getDefaultConfig,
  loadConfig,
  pickSmartDefaults,
  saveConfig,
} from '../../src/storage/config.js';
import {
  applySessionCompaction,
  attachProviderSessionId,
  createWorkspaceSession,
  listPlanFiles,
  listWorkspaceSessions,
  loadWorkspaceSession,
  markCompactionDelivered,
  reloadPlanArtifact,
  saveCompactionArtifact,
  savePlanArtifact,
  saveWorkspaceSession,
  slugify,
  stripPlanFrontmatter,
  upsertRunRecord,
} from '../../src/storage/sessions.js';
import type { ProviderStatus } from '../../src/types.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0, tempDirs.length).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

describe('storage/config', () => {
  it('returns default config when file does not exist and persists round-trip', async () => {
    const dir = await makeTempDir('orch-cfg-');
    const cfgPath = path.join(dir, 'config.json');

    const initial = await loadConfig(cfgPath);
    expect(initial.existed).toBe(false);
    expect(initial.config.mode).toBe('gated');

    const updated = {
      ...getDefaultConfig(),
      mode: 'auto' as const,
      reviewPass: true,
      planner: {
        provider: 'antigravity' as const,
        model: 'Gemini 4 Neon',
        effort: 'xhigh' as const,
      },
    };
    await saveConfig(updated, cfgPath);

    const loaded = await loadConfig(cfgPath);
    expect(loaded.existed).toBe(true);
    expect(loaded.config.mode).toBe('auto');
    expect(loaded.config.smartRouting).toBe(true);
    expect(loaded.config.reviewPass).toBe(true);
    expect(loaded.config.planner.provider).toBe('antigravity');
    expect(loaded.config.planner.effort).toBe('xhigh');
  });

  it('migrates legacy Claude aliases (opus/sonnet) and defaults smartRouting & auto effort', async () => {
    const dir = await makeTempDir('orch-legacy-');
    const cfgPath = path.join(dir, 'config.json');
    await fs.writeFile(
      cfgPath,
      JSON.stringify({
        version: 1,
        planner: { provider: 'claude', model: 'opus', effort: 'high' },
        implementer: { provider: 'claude', model: 'sonnet', effort: 'medium' },
        mode: 'gated',
        reviewPass: false,
        implementerPermissionPolicy: 'accept-edits',
        customModels: [],
      }),
      'utf8',
    );

    const loaded = await loadConfig(cfgPath);
    expect(loaded.existed).toBe(true);
    expect(loaded.config.planner.model).toBe('claude-opus-5-6');
    expect(loaded.config.implementer.model).toBe('claude-sonnet-5-6');
    expect(loaded.config.smartRouting).toBe(true);
    expect(loaded.config.implementerPermissionPolicy).toBe('sandboxed');

    const defaults = getDefaultConfig();
    expect(defaults.planner.effort).toBe('auto');
    expect(defaults.implementer.effort).toBe('auto');
    expect(defaults.planner.model).toBe('claude-opus-5-6');
    expect(defaults.implementerPermissionPolicy).toBe('sandboxed');
  });

  it('never treats the old default policy as opting in to full access', async () => {
    const cfgPath = path.join(await makeTempDir('orch-policy-'), 'config.json');
    const withPolicy = async (policy: string) => {
      await fs.writeFile(
        cfgPath,
        JSON.stringify({ ...getDefaultConfig(), implementerPermissionPolicy: policy }),
      );
      return (await loadConfig(cfgPath)).config.implementerPermissionPolicy;
    };
    expect(await withPolicy('auto')).toBe('sandboxed');
    expect(await withPolicy('edits-only')).toBe('edits-only');
    expect(await withPolicy('full-access')).toBe('full-access');
  });

  it('reports an invalid config, leaves it alone, and backs it up before the next save', async () => {
    const dir = await makeTempDir('orch-bad-');
    const cfgPath = path.join(dir, 'config.json');
    const broken = JSON.stringify({ ...getDefaultConfig(), mode: 'typo' });
    await fs.writeFile(cfgPath, broken);

    const loaded = await loadConfig(cfgPath);
    expect(loaded.existed).toBe(true);
    expect(loaded.issue).toContain('mode');
    expect(await fs.readFile(cfgPath, 'utf8')).toBe(broken);

    const { backupPath } = await saveConfig(getDefaultConfig(), cfgPath);
    expect(await fs.readFile(backupPath!, 'utf8')).toBe(broken);
    expect((await loadConfig(cfgPath)).issue).toBeUndefined();
    expect((await saveConfig(getDefaultConfig(), cfgPath)).backupPath).toBeUndefined();
  });

  it('accepts a config saved with a byte order mark', async () => {
    const cfgPath = path.join(await makeTempDir('orch-bom-'), 'config.json');
    await fs.writeFile(cfgPath, `\uFEFF${JSON.stringify(getDefaultConfig())}`);
    expect((await loadConfig(cfgPath)).issue).toBeUndefined();
  });

  it('picks two distinct connected providers in pickSmartDefaults to isolate 5h quotas', () => {
    const base = (
      id: ProviderStatus['id'],
      installed: boolean,
      authenticated: boolean,
    ): ProviderStatus => ({
      id,
      displayName: id,
      binaryName: id,
      installed,
      authenticated,
      loginCommand: `${id} login`,
      installHint: id,
    });

    const allThree = pickSmartDefaults([
      base('claude', true, true),
      base('codex', true, true),
      base('antigravity', true, true),
    ]);
    expect(allThree.planner.provider).toBe('claude');
    expect(allThree.implementer.provider).toBe('codex');
    expect(allThree.planner.provider).not.toBe(allThree.implementer.provider);

    const claudeAndAgy = pickSmartDefaults([
      base('claude', true, true),
      base('codex', false, false),
      base('antigravity', true, true),
    ]);
    expect(claudeAndAgy.planner.provider).toBe('claude');
    expect(claudeAndAgy.implementer.provider).toBe('antigravity');

    const onlyAgy = pickSmartDefaults([
      base('claude', false, false),
      base('codex', false, false),
      base('antigravity', true, true),
    ]);
    expect(onlyAgy.planner.provider).toBe('antigravity');
    expect(onlyAgy.implementer.provider).toBe('antigravity');
  });
});

describe('storage/sessions', () => {
  it('slugifies tasks cleanly and strips frontmatter on reload', async () => {
    expect(slugify('Add JWT Refresh Token Rotation!!!')).toBe('add-jwt-refresh-token-rotation');
    expect(slugify('   ')).toBe('task');

    const dir = await makeTempDir('orch-sess-');
    const artifact = await savePlanArtifact(dir, {
      task: 'Build rate limit tracker',
      planner: { provider: 'claude', model: 'opus', effort: 'high' },
      content: '# Plan\n\n1. Create quota tracker.',
    });

    const files = await listPlanFiles(dir);
    expect(files).toHaveLength(1);
    expect(files[0]?.filePath).toBe(artifact.filePath);

    // Simulate editing the markdown file externally in $EDITOR
    const raw = await fs.readFile(artifact.filePath, 'utf8');
    await fs.writeFile(artifact.filePath, `${raw}\n2. Add unit tests.\n`, 'utf8');

    const reloaded = await reloadPlanArtifact(artifact);
    expect(reloaded.content).toContain('2. Add unit tests.');
    expect(reloaded.content).not.toContain('createdAt:');
    expect(stripPlanFrontmatter(raw)).toBe('# Plan\n\n1. Create quota tracker.');
  });

  it('creates, updates, lists, and loads linked multi-provider workspace sessions', async () => {
    const dir = await makeTempDir('orch-ws-');
    let session = await createWorkspaceSession(dir);
    session = attachProviderSessionId(session, 'claude:planner', 'claude-sess-123');
    session = attachProviderSessionId(session, 'codex:implementer', 'codex-thread-456');
    session = upsertRunRecord(session, {
      id: 'run-1',
      startedAt: new Date().toISOString(),
      task: 'Implement CLI',
      mode: 'gated',
      planner: { provider: 'claude', model: 'opus', effort: 'high' },
      implementer: { provider: 'codex', model: 'gpt-5.4', effort: 'medium' },
      outcome: 'completed',
    });
    await saveWorkspaceSession(dir, session);

    const loaded = await loadWorkspaceSession(dir, session.id);
    expect(loaded).not.toBeNull();
    expect(loaded?.providerSessions['claude:planner']).toBe('claude-sess-123');
    expect(loaded?.providerSessions['codex:implementer']).toBe('codex-thread-456');
    expect(loaded?.runs).toHaveLength(1);

    const all = await listWorkspaceSessions(dir);
    expect(all).toHaveLength(1);
    expect(all[0]?.id).toBe(session.id);

    const compactPath = await saveCompactionArtifact(dir, session.id, '# Compacted Notes');
    expect(await fs.readFile(compactPath, 'utf8')).toContain('# Compacted Notes');

    const compacted = applySessionCompaction(session, '# Compacted Notes');
    expect(compacted.providerSessions).toEqual({});
    expect(compacted.compactedCount).toBe(1);
    expect(compacted.compactedDeliveredTo).toEqual([]);

    const delivered = markCompactionDelivered(compacted, 'claude:planner');
    expect(delivered.compactedDeliveredTo).toEqual(['claude:planner']);
  });

  it('drops native sessions saved without a role, which are unsafe to resume', async () => {
    const dir = await makeTempDir('orch-old-');
    const session = await createWorkspaceSession(dir);
    const old = { ...session, providerSessions: { claude: 'x', 'codex:planner': 'y' } };
    await saveWorkspaceSession(dir, old as typeof session);

    const loaded = await loadWorkspaceSession(dir, session.id);
    expect(loaded?.providerSessions).toEqual({ 'codex:planner': 'y' });
  });
});

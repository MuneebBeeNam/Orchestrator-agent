import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OrchestrationEngine } from '../../src/orchestrator/engine.js';
import {
  computeRunUsage,
  formatRunUsage,
  hasReportedQuota,
} from '../../src/orchestrator/runUsage.js';
import type { ProviderAdapter } from '../../src/providers/types.js';
import { getDefaultConfig } from '../../src/storage/config.js';
import { createWorkspaceSession, loadWorkspaceSession } from '../../src/storage/sessions.js';
import type { ProviderId, ProviderRunRequest, QuotaInfo } from '../../src/types.js';
import { removeTempDir } from '../helpers/temp-dir.js';

function quota(
  provider: ProviderId,
  fiveHourRemainingPercent?: number,
  extra: Partial<QuotaInfo> = {},
): QuotaInfo {
  return {
    provider,
    summary: '',
    fiveHourRemainingPercent,
    fetchedAt: '2026-01-01T12:00:00.000Z',
    ...extra,
  };
}

describe('computeRunUsage', () => {
  it('adds up the turns of each provider and ignores what happened between them', () => {
    const usage = computeRunUsage([
      { provider: 'claude', before: quota('claude', 80), after: quota('claude', 76) },
      {
        provider: 'antigravity',
        before: quota('antigravity', 100),
        after: quota('antigravity', 75),
      },
      { provider: 'claude', before: quota('claude', 60), after: quota('claude', 58) },
    ]);
    expect(formatRunUsage(usage)).toBe('Claude 6% · Antigravity 25% of the 5h limit');
  });

  it('reports a small share as under 1% and never as negative', () => {
    const usage = computeRunUsage([
      { provider: 'claude', before: quota('claude', 80), after: quota('claude', 81) },
      { provider: 'codex', before: quota('codex', 80.4), after: quota('codex', 80.1) },
    ]);
    expect(usage[0]?.percent).toBe(0);
    expect(formatRunUsage(usage)).toBe('Claude under 1% · Codex under 1% of the 5h limit');
  });

  it('uses the long limit when a plan has no 5-hour one', () => {
    const month = { longWindow: 'month' as const };
    const usage = computeRunUsage([
      {
        provider: 'codex',
        before: quota('codex', undefined, { ...month, weeklyRemainingPercent: 50 }),
        after: quota('codex', undefined, { ...month, weeklyRemainingPercent: 47 }),
      },
    ]);
    expect(formatRunUsage(usage)).toBe('Codex 3% of the monthly limit');
  });

  it('gives a lower bound when the limit was reset or a reading failed', () => {
    const resetDuringTurn = {
      provider: 'claude' as const,
      before: quota('claude', 90, { fiveHourResetsAt: '2026-01-01T11:30:00.000Z' }),
      after: quota('claude', 85),
    };
    expect(formatRunUsage(computeRunUsage([resetDuringTurn]))).toBe(
      'Claude at least 15% of the 5h limit',
    );
    const good = {
      provider: 'codex' as const,
      before: quota('codex', 9),
      after: quota('codex', 7),
    };
    const failed = { ...good, after: null };
    expect(formatRunUsage(computeRunUsage([good, failed]))).toBe(
      'Codex at least 2% of the 5h limit',
    );
    expect(computeRunUsage([failed])).toEqual([]);
  });

  it('skips models that count against a limit the CLI answer leaves out', () => {
    const slot = { provider: 'antigravity' as const, effort: 'auto' as const };
    expect(hasReportedQuota({ ...slot, model: 'gemini-4-neon-high' })).toBe(true);
    expect(hasReportedQuota({ ...slot, model: 'claude-opus-5-5-medium' })).toBe(false);
  });
});

describe('usage of a run in the engine', () => {
  let cwd: string;
  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'orch-usage-'));
  });
  afterEach(() => removeTempDir(cwd));

  async function createEngine(cost: number, getUsageDelay = 0) {
    const left: Record<ProviderId, number> = { claude: 90, codex: 70, antigravity: 50 };
    const getAdapter = (id: ProviderId) =>
      ({
        id,
        getUsage: async () => {
          const now = left[id];
          await new Promise((resolve) => setTimeout(resolve, getUsageDelay));
          return quota(id, now, { fetchedAt: new Date().toISOString() });
        },
        run: async (req: ProviderRunRequest) => {
          left[id] -= cost;
          return {
            provider: id,
            model: req.model,
            effort: req.effort,
            role: req.role,
            text: 'Done.',
            durationMs: 1,
            rateLimited: false,
            exitCode: 0,
          };
        },
      }) as unknown as ProviderAdapter;
    return new OrchestrationEngine({
      cwd,
      registry: { getAdapter },
      config: {
        ...getDefaultConfig(),
        mode: 'gated',
        planner: { provider: 'claude', model: 'opus', effort: 'low' },
        implementer: { provider: 'codex', model: 'gpt', effort: 'low' },
      },
      session: await createWorkspaceSession(cwd),
      gitContext: async () => ({}),
      workTree: { capture: async () => 'tree', diffSince: async () => '' },
    });
  }

  it('shows and saves the usage after the run, including requested changes', async () => {
    const engine = await createEngine(5);
    await engine.startTask('Implement a widget');
    expect(engine.getSnapshot().feed.map((f) => f.title)).not.toContain('Usage for This Run');
    await engine.approvePlan();
    await engine.whenUsageReported();
    expect(engine.getSnapshot().feed.at(-1)).toMatchObject({
      title: 'Usage for This Run',
      text: 'Claude 5% · Codex 5% of the 5h limit',
    });
    expect(engine.getSnapshot().telemetry.codex.quota?.fiveHourRemainingPercent).toBe(65);

    await engine.requestChanges('Rename it');
    await engine.whenUsageReported();
    expect(engine.getSnapshot().feed.at(-1)?.text).toBe('Claude 5% · Codex 10% of the 5h limit');

    const saved = await loadWorkspaceSession(cwd, engine.getSnapshot().session.id);
    expect(saved?.runs[0]).toMatchObject({
      outcome: 'completed',
      usage: [
        { provider: 'claude', window: '5h', percent: 5 },
        { provider: 'codex', window: '5h', percent: 10 },
      ],
    });
  });

  it('reports a plan that was cancelled at the gate', async () => {
    const engine = await createEngine(3);
    await engine.startTask('Implement a widget');
    await engine.cancelPendingPlan();
    await engine.whenUsageReported();
    expect(engine.getSnapshot().feed.at(-1)?.text).toBe('Claude 3% of the 5h limit');
  });

  it('finishes without waiting for slow limits, and does not interrupt the next task', async () => {
    const engine = await createEngine(2, 150);
    await engine.startTask('what is this?');
    expect(engine.getSnapshot().phase).toBe('completed');
    expect(engine.getSnapshot().session.runs[0]?.usage).toBeUndefined();
    const first = engine.whenUsageReported();

    await engine.startTask('what is that?');
    await Promise.all([first, engine.whenUsageReported()]);
    const { feed, session } = engine.getSnapshot();
    expect(feed.filter((f) => f.title === 'Usage for This Run')).toHaveLength(1);
    expect(session.runs.map((r) => r.usage?.length)).toEqual([1, 1]);
  });
});

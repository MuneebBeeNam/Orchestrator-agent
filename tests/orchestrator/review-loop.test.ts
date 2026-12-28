import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OrchestrationEngine } from '../../src/orchestrator/engine.js';
import type { WorkTreeTracker } from '../../src/orchestrator/git.js';
import { parseReviewVerdict } from '../../src/orchestrator/prompts.js';
import type { ProviderAdapter } from '../../src/providers/types.js';
import { DEFAULT_SLOTS_BY_PROVIDER, getDefaultConfig } from '../../src/storage/config.js';
import { createWorkspaceSession } from '../../src/storage/sessions.js';
import type {
  OrchestratorConfig,
  ProviderId,
  ProviderRunRequest,
  ProviderRunResult,
} from '../../src/types.js';
import { removeTempDir } from '../helpers/temp-dir.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(removeTempDir));
});

type Call = ProviderRunRequest & { provider: ProviderId };

async function setup(options: {
  config?: Partial<OrchestratorConfig>;
  reviews?: string[];
  onRun?: (call: Call) => Partial<ProviderRunResult> | undefined;
  workTree?: WorkTreeTracker;
}) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'orch-review-'));
  tempDirs.push(cwd);
  const calls: Call[] = [];
  const reviews = [...(options.reviews ?? [])];

  const getAdapter = (provider: ProviderId) =>
    ({
      id: provider,
      run: async (req: ProviderRunRequest): Promise<ProviderRunResult> => {
        const call = { ...req, provider };
        calls.push(call);
        return {
          provider,
          model: req.model,
          effort: req.effort,
          role: req.role,
          text: req.role === 'reviewer' ? (reviews.shift() ?? 'APPROVED') : `${req.role} output`,
          sessionId: `${provider}-${req.role === 'implementer' ? 'impl' : 'plan'}`,
          durationMs: 1,
          rateLimited: false,
          exitCode: 0,
          ...options.onRun?.(call),
        };
      },
    }) as unknown as ProviderAdapter;

  const engine = new OrchestrationEngine({
    cwd,
    registry: { getAdapter },
    config: { ...getDefaultConfig(), mode: 'auto', reviewPass: true, ...options.config },
    session: await createWorkspaceSession(cwd),
    gitContext: async () => ({ diff: 'fallback diff' }),
    workTree: options.workTree ?? { capture: async () => undefined, diffSince: async () => '' },
  });
  return { engine, calls, roles: () => calls.map((c) => c.role) };
}

const TASK = 'Implement a widget module';

describe('review loop', () => {
  it('sends findings to the Implementer and completes once approved', async () => {
    const { engine, calls, roles } = await setup({
      reviews: ['CHANGES REQUIRED\n- src/a.ts: missing null check', 'APPROVED'],
    });
    await engine.startTask(TASK);

    expect(roles()).toEqual(['planner', 'implementer', 'reviewer', 'implementer', 'reviewer']);
    expect(calls[3]?.prompt).toContain('missing null check');
    expect(engine.getSnapshot().phase).toBe('completed');
    expect(engine.getSnapshot().session.runs[0]?.outcome).toBe('completed');
  });

  it('stops after two fix rounds and never records rejected work as completed', async () => {
    const { engine, roles } = await setup({ reviews: Array(5).fill('CHANGES REQUIRED: no') });
    await engine.startTask(TASK);

    expect(roles().filter((r) => r === 'reviewer')).toHaveLength(3);
    expect(engine.getSnapshot().phase).toBe('needs_attention');
    expect(engine.getSnapshot().session.runs[0]?.outcome).toBe('needs_attention');
  });

  it('asks for attention, without looping, when the verdict is unclear', async () => {
    const { engine, roles } = await setup({ reviews: ['Looks fine to me.'] });
    await engine.startTask(TASK);

    expect(roles()).toEqual(['planner', 'implementer', 'reviewer']);
    expect(engine.getSnapshot().phase).toBe('needs_attention');
  });

  it('resumes a rate-limited fix on the replacement provider with the findings', async () => {
    let implementerTurns = 0;
    const { engine, calls } = await setup({
      reviews: ['CHANGES REQUIRED\n- finding-42', 'APPROVED'],
      onRun: (call) =>
        call.role === 'implementer' && ++implementerTurns === 2
          ? { rateLimited: true, error: 'usage limit reached' }
          : undefined,
    });
    await engine.startTask(TASK);
    expect(engine.getSnapshot().phase).toBe('rate_limited');

    await engine.swapOnRateLimit(DEFAULT_SLOTS_BY_PROVIDER.antigravity.implementer);
    const resumed = calls.filter((c) => c.provider === 'antigravity');
    expect(resumed).toHaveLength(1);
    expect(resumed[0]?.prompt).toContain('finding-42');
    expect(engine.getSnapshot().phase).toBe('completed');
  });

  it('reviews what changed since approval, falling back to the plain git diff', async () => {
    const tracked = await setup({
      workTree: { capture: async () => 'tree-1', diffSince: async (base) => `diff from ${base}` },
    });
    await tracked.engine.startTask(TASK);
    expect(tracked.calls[2]?.prompt).toContain('diff from tree-1');

    const untracked = await setup({});
    await untracked.engine.startTask(TASK);
    expect(untracked.calls[2]?.prompt).toContain('fallback diff');
  });

  it('can be aborted while the working tree is being captured', async () => {
    let release = (): void => undefined;
    const { engine, roles } = await setup({
      workTree: {
        capture: () => new Promise((resolve) => (release = () => resolve('tree'))),
        diffSince: async () => '',
      },
    });
    const run = engine.startTask(TASK);
    await expect.poll(() => engine.getSnapshot().phase === 'planning' && roles().length).toBe(1);
    await expect.poll(() => engine.getSnapshot().activePlan?.status).toBe('approved');
    await expect.poll(() => engine.getSnapshot().isRunning).toBe(true);
    engine.abort();
    release();
    await run;

    expect(roles()).toEqual(['planner']);
    expect(engine.getSnapshot().session.runs[0]?.outcome).toBe('cancelled');
  });
});

describe('sessions and outcomes', () => {
  it('keeps separate sessions per role on a shared provider', async () => {
    const { planner, implementer } = DEFAULT_SLOTS_BY_PROVIDER.codex;
    const { engine, calls } = await setup({ config: { planner, implementer } });
    await engine.startTask(TASK);
    await engine.startTask(TASK);

    const sessions = calls.map((c) => [c.role, c.sessionId]);
    expect(sessions).toEqual([
      ['planner', undefined],
      ['implementer', undefined],
      ['reviewer', 'codex-plan'],
      ['planner', 'codex-plan'],
      ['implementer', 'codex-impl'],
      ['reviewer', 'codex-plan'],
    ]);
  });

  it('records a plan cancelled at the approval gate as cancelled', async () => {
    const { engine } = await setup({ config: { mode: 'gated' } });
    await engine.startTask(TASK);
    await engine.cancelPendingPlan();
    expect(engine.getSnapshot().session.runs[0]?.outcome).toBe('cancelled');
  });

  it('warns that a sandbox can block git, but not with Claude or full access', async () => {
    const warned = async (config: Partial<OrchestratorConfig>): Promise<boolean> => {
      const { engine } = await setup({ config });
      await engine.startTask('commit and push');
      return engine.getSnapshot().feed.some((f) => f.title === 'Sandboxed Git');
    };
    expect(await warned({})).toBe(true);
    expect(await warned({ implementerPermissionPolicy: 'full-access' })).toBe(false);
    expect(await warned({ implementer: DEFAULT_SLOTS_BY_PROVIDER.claude.implementer })).toBe(false);
  });
});

describe('parseReviewVerdict', () => {
  it.each([
    ['APPROVED: matches the plan', 'approved'],
    ['**APPROVED**', 'approved'],
    ['I checked the diff.\n\n## Verdict: CHANGES REQUIRED\n- x', 'changes_required'],
    ['**Verdict:** `CHANGES_REQUIRED`', 'changes_required'],
    ['CHANGES REQUIRED\nIt can be APPROVED later.', 'changes_required'],
    ['Approved plan step 1 is missing.', 'unclear'],
    ['NOT APPROVED', 'unclear'],
    ['', 'unclear'],
  ])('reads %j as %s', (text, verdict) => {
    expect(parseReviewVerdict(text)).toBe(verdict);
  });
});

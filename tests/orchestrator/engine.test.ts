import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OrchestrationEngine } from '../../src/orchestrator/engine.js';
import type { ProviderAdapter } from '../../src/providers/types.js';
import { getDefaultConfig } from '../../src/storage/config.js';
import { createWorkspaceSession } from '../../src/storage/sessions.js';
import type {
  NormalizedEvent,
  ProviderId,
  ProviderRunRequest,
  ProviderRunResult,
} from '../../src/types.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orch-engine-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0, tempDirs.length).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

function createMockAdapter(
  id: ProviderId,
  handler: (
    req: ProviderRunRequest,
    onEvent: (e: NormalizedEvent) => void,
    signal?: AbortSignal,
  ) => Promise<Partial<ProviderRunResult>>,
): ProviderAdapter {
  return {
    id,
    displayName: id,
    binaryName: id,
    loginCommand: `${id} login`,
    installHint: id,
    detect: async () => ({
      id,
      displayName: id,
      binaryName: id,
      installed: true,
      authenticated: true,
      loginCommand: `${id} login`,
      installHint: id,
    }),
    listModels: async () => [],
    getUsage: async () => null,
    buildCommand: (req) => ({ command: id, args: [req.model], stdin: req.prompt }),
    parseEventLine: () => [],
    run: async (req, onEvent, signal) => {
      const partial = await handler(req, onEvent, signal);
      return {
        provider: id,
        model: req.model,
        effort: req.effort,
        role: req.role,
        text: partial.text ?? '',
        sessionId: partial.sessionId,
        usage: partial.usage,
        durationMs: partial.durationMs ?? 25,
        rateLimited: partial.rateLimited ?? false,
        retryAfterText: partial.retryAfterText,
        exitCode: partial.exitCode ?? 0,
        error: partial.error,
      };
    },
  };
}

describe('OrchestrationEngine', () => {
  it('runs gated Plan -> Revise -> Approve -> Implement -> Review lifecycle with separate providers', async () => {
    const cwd = await makeTempDir();
    const session = await createWorkspaceSession(cwd);
    const config = {
      ...getDefaultConfig(),
      mode: 'gated' as const,
      reviewPass: true,
      planner: { provider: 'claude' as const, model: 'opus', effort: 'high' as const },
      implementer: { provider: 'codex' as const, model: 'gpt-5.4', effort: 'medium' as const },
    };

    const claudeCalls: ProviderRunRequest[] = [];
    const codexCalls: ProviderRunRequest[] = [];

    const claude = createMockAdapter('claude', async (req, onEvent) => {
      claudeCalls.push(req);
      onEvent({ type: 'session_init', provider: 'claude', sessionId: 'cl-sess-1' });
      const text =
        req.role === 'reviewer'
          ? 'APPROVED: Matches plan cleanly.'
          : req.prompt.includes('Plan Revision Request')
            ? '# Revised Plan\n\n1. Create slugify.ts with unicode support.'
            : '# Initial Plan\n\n1. Create slugify.ts.';
      onEvent({ type: 'text_delta', provider: 'claude', text });
      return { text, sessionId: 'cl-sess-1', usage: { inputTokens: 500, outputTokens: 200 } };
    });

    const codex = createMockAdapter('codex', async (req, onEvent) => {
      codexCalls.push(req);
      onEvent({ type: 'session_init', provider: 'codex', sessionId: 'cx-thread-1' });
      const text = 'Created slugify.ts and passed all unit tests.';
      onEvent({ type: 'text_delta', provider: 'codex', text });
      return { text, sessionId: 'cx-thread-1', usage: { inputTokens: 700, outputTokens: 350 } };
    });

    const engine = new OrchestrationEngine({
      cwd,
      config,
      session,
      registry: {
        getAdapter: (id) => (id === 'claude' ? claude : codex),
      },
      gitContext: async () => ({
        branch: 'feat/slugify',
        status: '',
        diff: '+export function slugify() {}',
      }),
    });

    await engine.startTask('Build slugify helper');
    let snap = engine.getSnapshot();
    expect(snap.phase).toBe('awaiting_approval');
    expect(snap.activePlan?.content).toContain('# Initial Plan');
    expect(snap.session.providerSessions.claude).toBe('cl-sess-1');
    expect(codexCalls).toHaveLength(0);

    // Revise plan -> resumes Claude session
    await engine.revisePlan('Add unicode normalization');
    snap = engine.getSnapshot();
    expect(snap.phase).toBe('awaiting_approval');
    expect(claudeCalls[1]?.sessionId).toBe('cl-sess-1');
    expect(snap.activePlan?.content).toContain('# Revised Plan');

    // Approve plan -> runs Codex implementer, then Claude reviewer
    await engine.approvePlan();
    snap = engine.getSnapshot();
    expect(snap.phase).toBe('completed');
    expect(codexCalls).toHaveLength(1);
    expect(codexCalls[0]?.prompt).toContain('# Revised Plan');
    expect(claudeCalls).toHaveLength(3);
    expect(claudeCalls[2]?.role).toBe('reviewer');
    expect(snap.telemetry.claude.turns).toBe(3);
    expect(snap.telemetry.codex.turns).toBe(1);
    expect(snap.sameProviderWarning).toBe(false);
  });

  it('auto-hands off plan straight to implementer in auto mode', async () => {
    const cwd = await makeTempDir();
    const session = await createWorkspaceSession(cwd);
    const config = { ...getDefaultConfig(), mode: 'auto' as const, reviewPass: false };

    const claude = createMockAdapter('claude', async () => ({
      text: '# Auto Plan\n1. Do work.',
    }));
    const codex = createMockAdapter('codex', async () => ({
      text: 'Auto implementation done.',
    }));

    const engine = new OrchestrationEngine({
      cwd,
      config,
      session,
      registry: { getAdapter: (id) => (id === 'claude' ? claude : codex) },
      gitContext: async () => ({}),
    });

    await engine.startTask('Ship feature automatically');
    const snap = engine.getSnapshot();
    expect(snap.phase).toBe('completed');
    expect(snap.activePlan?.status).toBe('implemented');
    expect(snap.lastImplementerSummary).toBe('Auto implementation done.');
  });

  it('preserves saved plan on implementer 5h rate limit and recovers seamlessly on provider swap', async () => {
    const cwd = await makeTempDir();
    const session = await createWorkspaceSession(cwd);
    const config = { ...getDefaultConfig(), mode: 'gated' as const, reviewPass: false };

    const claude = createMockAdapter('claude', async () => ({
      text: '# Solid Plan\n1. Write parser.',
    }));
    const codex = createMockAdapter('codex', async () => ({
      rateLimited: true,
      retryAfterText: '3 hours',
      error: '5-hour usage limit reached',
      exitCode: 1,
    }));
    const agy = createMockAdapter('antigravity', async () => ({
      text: 'Antigravity completed the plan cleanly!',
      sessionId: 'agy-99',
    }));

    const adapters = { claude, codex, antigravity: agy };
    const engine = new OrchestrationEngine({
      cwd,
      config,
      session,
      registry: { getAdapter: (id) => adapters[id] },
      gitContext: async () => ({}),
    });

    await engine.startTask('Write parser');
    expect(engine.getSnapshot().phase).toBe('awaiting_approval');
    const savedPlanPath = engine.getSnapshot().activePlan?.filePath;

    await engine.approvePlan();
    let snap = engine.getSnapshot();
    expect(snap.phase).toBe('rate_limited');
    expect(snap.rateLimitInfo?.provider).toBe('codex');
    expect(snap.activePlan?.filePath).toBe(savedPlanPath);

    // Swap rate-limited implementer to Antigravity without re-running Planner!
    await engine.swapOnRateLimit({
      provider: 'antigravity',
      model: 'Gemini 4 Carbon',
      effort: 'medium',
    });

    snap = engine.getSnapshot();
    expect(snap.phase).toBe('completed');
    expect(snap.config.implementer.provider).toBe('antigravity');
    expect(snap.lastImplementerSummary).toBe('Antigravity completed the plan cleanly!');
    expect(snap.telemetry.claude.turns).toBe(1);
    expect(snap.telemetry.codex.turns).toBe(1);
    expect(snap.telemetry.antigravity.turns).toBe(1);
  });
});

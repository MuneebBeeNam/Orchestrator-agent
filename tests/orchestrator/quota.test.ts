import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OrchestrationEngine } from '../../src/orchestrator/engine.js';
import {
  QuotaTracker,
  formatDetailedQuotaLines,
  formatHeaderQuotaBadge,
  formatResetCountdown,
  pickFresherQuota,
} from '../../src/orchestrator/quota.js';
import type { ProviderAdapter } from '../../src/providers/types.js';
import { getDefaultConfig } from '../../src/storage/config.js';
import { createWorkspaceSession } from '../../src/storage/sessions.js';
import type { ProviderStatus, ProviderTelemetry, QuotaInfo } from '../../src/types.js';
import { removeTempDir } from '../helpers/temp-dir.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0, tempDirs.length).map(removeTempDir));
});

function makeStatus(overrides: Partial<ProviderStatus> = {}): ProviderStatus {
  return {
    id: 'claude',
    displayName: 'Claude Pro',
    binaryName: 'claude',
    installed: true,
    authenticated: true,
    loginCommand: 'claude auth login',
    installHint: 'npm i -g @anthropic-ai/claude-code',
    ...overrides,
  };
}

describe('Quota formatting & tracking', () => {
  it('formats reset countdowns across hours, minutes, sub-minute, days, and expired windows', () => {
    const now = Date.UTC(2026, 11, 27, 17, 0, 0);
    expect(formatResetCountdown(new Date(now + 97 * 60_000).toISOString(), now)).toEqual({
      text: '1h37m',
      expired: false,
    });
    expect(formatResetCountdown(new Date(now + 300 * 60_000).toISOString(), now)).toEqual({
      text: '5h00m',
      expired: false,
    });
    expect(formatResetCountdown(new Date(now + 42 * 60_000).toISOString(), now)).toEqual({
      text: '42m',
      expired: false,
    });
    expect(formatResetCountdown(new Date(now + 20_000).toISOString(), now)).toEqual({
      text: '<1m',
      expired: false,
    });
    expect(formatResetCountdown(new Date(now + 75 * 60 * 60_000).toISOString(), now)).toEqual({
      text: '3d 3h',
      expired: false,
    });
    expect(formatResetCountdown(new Date(now - 5_000).toISOString(), now)).toEqual({
      text: 'now',
      expired: true,
    });
  });

  it('picks fresher quota timestamps cleanly', () => {
    const older: QuotaInfo = {
      provider: 'claude',
      summary: 'old',
      fiveHourRemainingPercent: 97,
      fetchedAt: '2026-12-27T17:00:00.000Z',
    };
    const newer: QuotaInfo = {
      provider: 'claude',
      summary: 'new',
      fiveHourRemainingPercent: 94,
      fetchedAt: '2026-12-27T17:05:00.000Z',
    };
    expect(pickFresherQuota(older, newer)?.fiveHourRemainingPercent).toBe(94);
    expect(pickFresherQuota(newer, older)?.fiveHourRemainingPercent).toBe(94);
  });

  it('renders header quota badges for all provider health and quota tiers', () => {
    const now = Date.UTC(2026, 11, 27, 17, 0, 0);

    expect(formatHeaderQuotaBadge(makeStatus({ installed: false }), undefined, now)).toEqual({
      text: 'not installed',
      dim: true,
    });
    expect(formatHeaderQuotaBadge(makeStatus({ authenticated: false }), undefined, now)).toEqual({
      text: 'run login',
      color: 'yellow',
    });

    const healthyQuota: QuotaInfo = {
      provider: 'antigravity',
      summary: '5h 76%',
      fiveHourRemainingPercent: 76,
      fiveHourResetsAt: new Date(now + 97 * 60_000).toISOString(),
      fetchedAt: new Date(now).toISOString(),
    };
    expect(formatHeaderQuotaBadge(makeStatus({ quota: healthyQuota }), undefined, now)).toEqual({
      text: '5h 76% · rst 1h37m',
      dim: true,
    });

    const lowQuota: QuotaInfo = {
      provider: 'claude',
      summary: '5h 22%',
      fiveHourRemainingPercent: 22,
      fiveHourResetsAt: new Date(now + 40 * 60_000).toISOString(),
      fetchedAt: new Date(now).toISOString(),
    };
    expect(formatHeaderQuotaBadge(makeStatus({ quota: lowQuota }), undefined, now)).toEqual({
      text: '5h 22% · rst 40m',
      color: 'yellow',
    });

    const criticalQuota: QuotaInfo = {
      provider: 'codex',
      summary: '5h 8%',
      fiveHourRemainingPercent: 8,
      fiveHourResetsAt: new Date(now + 15 * 60_000).toISOString(),
      fetchedAt: new Date(now).toISOString(),
    };
    expect(formatHeaderQuotaBadge(makeStatus({ quota: criticalQuota }), undefined, now)).toEqual({
      text: '5h 8% · rst 15m',
      color: 'red',
    });

    const expiredQuota: QuotaInfo = {
      provider: 'codex',
      summary: '5h 20%',
      fiveHourRemainingPercent: 20,
      fiveHourResetsAt: new Date(now - 60_000).toISOString(),
      fetchedAt: new Date(now - 3600_000).toISOString(),
    };
    expect(formatHeaderQuotaBadge(makeStatus({ quota: expiredQuota }), undefined, now)).toEqual({
      text: '5h 100% · ready',
      dim: true,
    });

    const limitedTelemetry: ProviderTelemetry = {
      provider: 'claude',
      turns: 1,
      inputTokens: 0,
      outputTokens: 0,
      totalDurationMs: 100,
      rateLimitedAt: new Date(now + 1000).toISOString(),
      retryAfterText: '2h 15m',
    };
    expect(
      formatHeaderQuotaBadge(makeStatus({ quota: healthyQuota }), limitedTelemetry, now),
    ).toEqual({
      text: '5h 0% · rst 2h 15m',
      color: 'red',
    });
  });

  it('formats detailed quota lines and records live quota_update events in engine telemetry', async () => {
    const now = Date.UTC(2026, 11, 27, 17, 0, 0);
    const lines = formatDetailedQuotaLines(
      {
        provider: 'antigravity',
        summary: 'fallback',
        fiveHourRemainingPercent: 76,
        fiveHourResetsAt: new Date(now + 97 * 60_000).toISOString(),
        weeklyRemainingPercent: 93,
        weeklyResetsAt: new Date(now + 75 * 3600_000).toISOString(),
        fetchedAt: new Date(now).toISOString(),
      },
      now,
    );
    expect(lines[0]).toContain('5h Limit: 76% left · resets in 1h37m');
    expect(lines[1]).toContain('Weekly:   93% left · resets in 3d 3h');

    const tracker = new QuotaTracker();
    tracker.recordRateLimit('claude', '1h');
    tracker.recordQuota('claude', {
      provider: 'claude',
      summary: '5h: 97% left',
      fiveHourRemainingPercent: 97,
      fetchedAt: new Date(Date.now() + 5000).toISOString(),
    });
    expect(tracker.getTelemetry().claude.rateLimitedAt).toBeUndefined();

    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orch-quota-'));
    tempDirs.push(dir);
    const session = await createWorkspaceSession(dir);
    const liveQuota: QuotaInfo = {
      provider: 'claude',
      summary: '5h: 88% left',
      fiveHourRemainingPercent: 88,
      fiveHourResetsAt: new Date(now + 120 * 60_000).toISOString(),
      fetchedAt: new Date(now).toISOString(),
    };
    const mockClaude: ProviderAdapter = {
      id: 'claude',
      displayName: 'Claude Pro',
      binaryName: 'claude',
      loginCommand: 'claude auth login',
      installHint: 'claude',
      detect: async () => makeStatus(),
      listModels: async () => [],
      getUsage: async () => null,
      buildCommand: (req) => ({ command: 'claude', args: [req.model], stdin: req.prompt }),
      parseEventLine: () => [],
      run: async (req, onEvent) => {
        onEvent({ type: 'quota_update', provider: 'claude', quota: liveQuota });
        return {
          provider: 'claude',
          model: req.model,
          effort: req.effort,
          role: req.role,
          text: 'Answered.',
          durationMs: 20,
          rateLimited: false,
          exitCode: 0,
        };
      },
    };

    const engine = new OrchestrationEngine({
      cwd: dir,
      config: { ...getDefaultConfig(), smartRouting: true },
      session,
      registry: { getAdapter: () => mockClaude },
      gitContext: async () => ({}),
    });

    await engine.startTask('what does src/cli.ts do?');
    expect(engine.getSnapshot().telemetry.claude.quota).toMatchObject({
      fiveHourRemainingPercent: 88,
    });
  });
});

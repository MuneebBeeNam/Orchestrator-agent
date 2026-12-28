import type {
  ProviderId,
  ProviderRunResult,
  ProviderStatus,
  ProviderTelemetry,
  QuotaInfo,
  SlotConfig,
} from '../types.js';

function emptyTelemetry(provider: ProviderId): ProviderTelemetry {
  return {
    provider,
    turns: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalDurationMs: 0,
  };
}

export function pickFresherQuota(a?: QuotaInfo | null, b?: QuotaInfo | null): QuotaInfo | null {
  if (!a && !b) return null;
  if (!a) return b ?? null;
  if (!b) return a;
  const msA = Date.parse(a.fetchedAt);
  const msB = Date.parse(b.fetchedAt);
  if (Number.isNaN(msA)) return b;
  if (Number.isNaN(msB)) return a;
  return msB >= msA ? b : a;
}

export function formatResetCountdown(
  isoTimestamp?: string,
  nowMs = Date.now(),
): { text: string; expired: boolean } | null {
  if (!isoTimestamp) return null;
  const targetMs = Date.parse(isoTimestamp);
  if (Number.isNaN(targetMs)) return null;

  const diffMs = targetMs - nowMs;
  if (diffMs <= 0) {
    return { text: 'now', expired: true };
  }

  const totalMinutes = Math.floor(diffMs / 60_000);
  if (totalMinutes < 1) {
    return { text: '<1m', expired: false };
  }

  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    const remHours = hours % 24;
    return {
      text: remHours > 0 ? `${days}d ${remHours}h` : `${days}d`,
      expired: false,
    };
  }

  if (hours === 0) {
    return { text: `${mins}m`, expired: false };
  }

  return {
    text: `${hours}h${String(mins).padStart(2, '0')}m`,
    expired: false,
  };
}

export function formatLocalResetClock(isoTimestamp?: string): string | null {
  if (!isoTimestamp) return null;
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) return null;
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function formatHeaderQuotaBadge(
  status: ProviderStatus,
  telemetry?: ProviderTelemetry,
  nowMs = Date.now(),
): { text: string; color?: string; dim?: boolean } {
  if (!status.installed) {
    return { text: 'not installed', dim: true };
  }
  if (!status.authenticated) {
    return { text: 'run login', color: 'yellow' };
  }

  const quota = pickFresherQuota(status.quota, telemetry?.quota);

  if (telemetry?.rateLimitedAt) {
    const rateLimitMs = Date.parse(telemetry.rateLimitedAt);
    const quotaMs = quota ? Date.parse(quota.fetchedAt) : Number.NaN;
    const hasNewerHealthyQuota =
      quota?.fiveHourRemainingPercent !== undefined &&
      quota.fiveHourRemainingPercent > 0 &&
      !Number.isNaN(quotaMs) &&
      (Number.isNaN(rateLimitMs) || quotaMs > rateLimitMs);

    if (!hasNewerHealthyQuota) {
      const retry = telemetry.retryAfterText?.trim();
      return {
        text: retry ? `5h 0% · rst ${retry.slice(0, 14)}` : '5h 0% · limited',
        color: 'red',
      };
    }
  }

  if (quota?.fiveHourRemainingPercent !== undefined) {
    const pct = quota.fiveHourRemainingPercent;
    const cd = quota.fiveHourResetsAt ? formatResetCountdown(quota.fiveHourResetsAt, nowMs) : null;

    let text: string;
    if (cd) {
      text = cd.expired ? '5h 100% · ready' : `5h ${pct}% · rst ${cd.text}`;
    } else if (quota.fiveHourResetLabel) {
      const shortLabel = quota.fiveHourResetLabel.replace(/\s*\([^)]+\)\s*$/, '').trim();
      text = `5h ${pct}% · ${shortLabel.slice(0, 18)}`;
    } else if (pct >= 100) {
      text = '5h 100% · ready';
    } else {
      text = `5h ${pct}% left`;
    }

    if (pct <= 10 && !cd?.expired) {
      return { text, color: 'red' };
    }
    if (pct <= 30 && !cd?.expired) {
      return { text, color: 'yellow' };
    }
    return { text, dim: true };
  }

  return { text: '5h n/a', dim: true };
}

export interface QuotaWindow {
  label: '5h' | 'week' | 'month';
  percent: number;
  reset?: string;
}

/** The provider's quota windows for display, with a window whose reset time has passed as full. */
export function getQuotaWindows(quota?: QuotaInfo | null, nowMs = Date.now()): QuotaWindow[] {
  const toWindow = (
    label: QuotaWindow['label'],
    percent?: number,
    resetsAt?: string,
    resetLabel?: string,
  ): QuotaWindow[] => {
    if (percent === undefined) return [];
    const countdown = resetsAt ? formatResetCountdown(resetsAt, nowMs) : null;
    if (countdown?.expired) return [{ label, percent: 100 }];
    return [{ label, percent, reset: countdown?.text ?? resetLabel }];
  };
  return [
    ...toWindow(
      '5h',
      quota?.fiveHourRemainingPercent,
      quota?.fiveHourResetsAt,
      quota?.fiveHourResetLabel,
    ),
    ...toWindow(quota?.longWindow ?? 'week', quota?.weeklyRemainingPercent, quota?.weeklyResetsAt),
  ];
}

export function formatDetailedQuotaLines(quota?: QuotaInfo | null, nowMs = Date.now()): string[] {
  if (!quota) return [];
  const lines: string[] = [];

  if (quota.fiveHourRemainingPercent !== undefined) {
    const cd = quota.fiveHourResetsAt ? formatResetCountdown(quota.fiveHourResetsAt, nowMs) : null;
    const clock = quota.fiveHourResetsAt ? formatLocalResetClock(quota.fiveHourResetsAt) : null;

    let resetSuffix = '';
    if (cd && !cd.expired) {
      resetSuffix = ` · resets in ${cd.text}${clock ? ` (${clock})` : ''}`;
    } else if (cd?.expired) {
      resetSuffix = ' · window reset ready';
    } else if (quota.fiveHourResetLabel) {
      resetSuffix = ` · resets ${quota.fiveHourResetLabel}`;
    }

    lines.push(`5h Limit: ${quota.fiveHourRemainingPercent}% left${resetSuffix}`);
  }

  if (quota.weeklyRemainingPercent !== undefined) {
    const cd = quota.weeklyResetsAt ? formatResetCountdown(quota.weeklyResetsAt, nowMs) : null;
    const weeklyReset = cd && !cd.expired ? ` · resets in ${cd.text}` : '';
    const label = quota.longWindow === 'month' ? 'Monthly: ' : 'Weekly:  ';
    lines.push(`${label} ${quota.weeklyRemainingPercent}% left${weeklyReset}`);
  }

  if (lines.length === 0 && quota.summary) {
    lines.push(quota.summary);
  }

  return lines;
}

export class QuotaTracker {
  private readonly stats: Record<ProviderId, ProviderTelemetry> = {
    claude: emptyTelemetry('claude'),
    codex: emptyTelemetry('codex'),
    antigravity: emptyTelemetry('antigravity'),
  };

  recordRun(result: ProviderRunResult): void {
    const entry = this.stats[result.provider];
    entry.turns += 1;
    entry.totalDurationMs += result.durationMs;
    entry.lastUsedAt = new Date().toISOString();
    if (result.usage?.inputTokens) {
      entry.inputTokens += result.usage.inputTokens;
    }
    if (result.usage?.outputTokens) {
      entry.outputTokens += result.usage.outputTokens;
    }
    if (result.rateLimited) {
      entry.rateLimitedAt = new Date().toISOString();
      entry.retryAfterText = result.retryAfterText;
    } else if (!result.error) {
      entry.rateLimitedAt = undefined;
      entry.retryAfterText = undefined;
    }
  }

  recordQuota(provider: ProviderId, quota: QuotaInfo): void {
    const entry = this.stats[provider];
    entry.quota = { ...quota };
    if (quota.fiveHourRemainingPercent !== undefined && quota.fiveHourRemainingPercent > 0) {
      const rateLimitMs = entry.rateLimitedAt ? Date.parse(entry.rateLimitedAt) : Number.NaN;
      const quotaMs = Date.parse(quota.fetchedAt);
      if (Number.isNaN(rateLimitMs) || (!Number.isNaN(quotaMs) && quotaMs >= rateLimitMs)) {
        entry.rateLimitedAt = undefined;
        entry.retryAfterText = undefined;
      }
    }
  }

  recordRateLimit(provider: ProviderId, retryAfterText?: string): void {
    const entry = this.stats[provider];
    entry.rateLimitedAt = new Date().toISOString();
    entry.retryAfterText = retryAfterText;
  }

  clearRateLimit(provider: ProviderId): void {
    const entry = this.stats[provider];
    entry.rateLimitedAt = undefined;
    entry.retryAfterText = undefined;
  }

  getTelemetry(): Record<ProviderId, ProviderTelemetry> {
    return {
      claude: {
        ...this.stats.claude,
        quota: this.stats.claude.quota ? { ...this.stats.claude.quota } : undefined,
      },
      codex: {
        ...this.stats.codex,
        quota: this.stats.codex.quota ? { ...this.stats.codex.quota } : undefined,
      },
      antigravity: {
        ...this.stats.antigravity,
        quota: this.stats.antigravity.quota ? { ...this.stats.antigravity.quota } : undefined,
      },
    };
  }

  isSameProvider(planner: SlotConfig, implementer: SlotConfig): boolean {
    return planner.provider === implementer.provider;
  }
}

import type { ProviderId, ProviderRunResult, ProviderTelemetry, SlotConfig } from '../types.js';

function emptyTelemetry(provider: ProviderId): ProviderTelemetry {
  return {
    provider,
    turns: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalDurationMs: 0,
  };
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
      claude: { ...this.stats.claude },
      codex: { ...this.stats.codex },
      antigravity: { ...this.stats.antigravity },
    };
  }

  isSameProvider(planner: SlotConfig, implementer: SlotConfig): boolean {
    return planner.provider === implementer.provider;
  }
}

import type { ProviderId, QuotaInfo, RunUsage, SlotConfig } from '../types.js';

export interface TurnQuota {
  provider: ProviderId;
  before: QuotaInfo | null;
  after: QuotaInfo | null;
}

const PROVIDER_LABEL: Record<ProviderId, string> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity',
};
const WINDOW_LABEL: Record<RunUsage['window'], string> = {
  '5h': '5h',
  week: 'weekly',
  month: 'monthly',
};

/** Antigravity counts its Claude and GPT models against a limit that `getUsage()` does not report. */
export function hasReportedQuota(slot: SlotConfig): boolean {
  return slot.provider !== 'antigravity' || !/^(claude|gpt)/i.test(slot.model);
}

function measureTurn({ provider, before, after }: TurnQuota): RunUsage | null {
  if (!before || !after) return null;
  const measure = (
    window: RunUsage['window'],
    remainingBefore?: number,
    remainingAfter?: number,
    resetsAt?: string,
  ): RunUsage | null => {
    if (remainingBefore === undefined || remainingAfter === undefined) return null;
    const used = remainingBefore - remainingAfter;
    // After a reset, only what was used since then is known. A rise of 1 point can be rounding.
    const wasReset =
      used < -1 || (resetsAt !== undefined && Date.parse(resetsAt) <= Date.parse(after.fetchedAt));
    return wasReset
      ? { provider, window, percent: 100 - remainingAfter, atLeast: true }
      : { provider, window, percent: Math.max(0, used) };
  };
  return (
    measure(
      '5h',
      before.fiveHourRemainingPercent,
      after.fiveHourRemainingPercent,
      before.fiveHourResetsAt,
    ) ??
    measure(
      after.longWindow ?? 'week',
      before.weeklyRemainingPercent,
      after.weeklyRemainingPercent,
      before.weeklyResetsAt,
    )
  );
}

/** Adds up how much of each provider's limit the turns of a run used. */
export function computeRunUsage(turns: TurnQuota[]): RunUsage[] {
  const totals: RunUsage[] = [];
  const incomplete = new Set<ProviderId>();
  for (const turn of turns) {
    const usage = measureTurn(turn);
    if (!usage) {
      incomplete.add(turn.provider);
      continue;
    }
    const total = totals.find((t) => t.provider === usage.provider && t.window === usage.window);
    if (!total) {
      totals.push(usage);
    } else {
      total.percent += usage.percent;
      if (usage.atLeast) total.atLeast = true;
    }
  }
  return (
    totals
      .map((total) => (incomplete.has(total.provider) ? { ...total, atLeast: true } : total))
      // "At least 0%" says nothing.
      .filter((total) => !total.atLeast || total.percent >= 1)
  );
}

/** For example "Claude 6% · Antigravity 25% of the 5h limit", with one line per kind of limit. */
export function formatRunUsage(usage: RunUsage[]): string {
  const lines: string[] = [];
  for (const window of ['5h', 'week', 'month'] as const) {
    const parts = usage
      .filter((u) => u.window === window)
      .map(({ provider, percent, atLeast }) => {
        const rounded = Math.round(percent);
        const amount = rounded < 1 ? 'under 1%' : `${atLeast ? 'at least ' : ''}${rounded}%`;
        return `${PROVIDER_LABEL[provider]} ${amount}`;
      });
    if (parts.length > 0) lines.push(`${parts.join(' · ')} of the ${WINDOW_LABEL[window]} limit`);
  }
  return lines.join('\n');
}

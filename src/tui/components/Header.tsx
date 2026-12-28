import path from 'node:path';
import React, { useEffect, useState } from 'react';
import { Box, Text } from 'ink';
import {
  formatHeaderQuotaBadge,
  getQuotaWindows,
  pickFresherQuota,
} from '../../orchestrator/quota.js';
import type {
  AgentRole,
  EffortLevel,
  ExecutionMode,
  ProviderId,
  ProviderStatus,
  ProviderTelemetry,
  SlotConfig,
} from '../../types.js';
import type { Stage } from '../pipeline.js';
import { useTheme } from '../theme.js';
import { QuotaBar } from './QuotaBar.js';

interface HeaderProps {
  cwd: string;
  statuses: ProviderStatus[];
  telemetry: Record<ProviderId, ProviderTelemetry>;
  planner: SlotConfig;
  implementer: SlotConfig;
  stages: Stage[];
  mode: ExecutionMode;
  smartRouting: boolean;
  reviewPass: boolean;
  fullAccess: boolean;
  sameProviderWarning: boolean;
  activeRole?: AgentRole | null;
  activeResolvedEffort?: { effort: EffortLevel; auto: boolean } | null;
  columns: number;
  compact: boolean;
}

const PROVIDER_SHORT: Record<ProviderId, string> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity',
};
const NAME_WIDTH = 13;

const MODE_LABEL: Record<ExecutionMode, string> = {
  gated: 'asks before building',
  auto: 'builds without asking',
  'plan-only': 'plan only',
  direct: 'no plans',
};

/** The tightest limit in a few characters, for small terminals. */
function summarizeQuota(
  status: ProviderStatus,
  telemetry: ProviderTelemetry | undefined,
  nowMs: number,
): { text: string; color?: 'danger' | 'warning'; dim?: boolean } {
  const badge = formatHeaderQuotaBadge(status, telemetry, nowMs);
  if (!status.installed || !status.authenticated) return { text: badge.text, color: 'warning' };
  if (telemetry?.rateLimitedAt && badge.color === 'red') return { text: 'limit', color: 'danger' };
  const [tightest] = getQuotaWindows(pickFresherQuota(status.quota, telemetry?.quota), nowMs).sort(
    (a, b) => a.percent - b.percent,
  );
  if (!tightest) return { text: '?', dim: true };
  const color = tightest.percent <= 10 ? 'danger' : tightest.percent <= 30 ? 'warning' : undefined;
  return { text: `${tightest.percent}% ${tightest.label}`, color, dim: !color };
}

function ProviderRow({
  status,
  telemetry,
  nowMs,
  columns,
}: {
  status: ProviderStatus;
  telemetry?: ProviderTelemetry;
  nowMs: number;
  columns: number;
}): React.ReactElement {
  const theme = useTheme();
  const ready = status.installed && status.authenticated;
  const badge = formatHeaderQuotaBadge(status, telemetry, nowMs);
  const limited = ready && Boolean(telemetry?.rateLimitedAt) && badge.color === 'red';
  const windows = getQuotaWindows(pickFresherQuota(status.quota, telemetry?.quota), nowMs);
  // Each window needs at most 22 columns next to its bar.
  const barSize = Math.max(4, Math.min(24, Math.floor((columns - NAME_WIDTH - 4) / 2) - 22));

  return (
    <Text wrap="truncate-end">
      <Text color={limited ? theme.danger : ready ? theme.success : theme.warning}>
        {ready ? '●' : '○'}{' '}
      </Text>
      <Text bold>{PROVIDER_SHORT[status.id].padEnd(NAME_WIDTH)}</Text>
      {limited || !ready || windows.length === 0 ? (
        <Text color={limited ? theme.danger : ready ? undefined : theme.warning} dimColor={ready}>
          {!status.installed
            ? 'not installed · run "orch setup"'
            : !status.authenticated
              ? `not signed in · run "${status.loginCommand}"`
              : limited
                ? `limit reached${telemetry?.retryAfterText ? ` · retry ${telemetry.retryAfterText}` : ''}`
                : 'quota unknown'}
        </Text>
      ) : (
        windows.map((w) => (
          <React.Fragment key={w.label}>
            <QuotaBar window={w} size={barSize} />
            {'  '}
          </React.Fragment>
        ))
      )}
    </Text>
  );
}

function StageItem({ stage, detail }: { stage: Stage; detail?: string }): React.ReactElement {
  const theme = useTheme();
  const roleColor = {
    plan: theme.planner,
    approve: theme.warning,
    implement: theme.implementer,
    review: theme.reviewer,
  }[stage.id];
  const [icon, color] = {
    idle: ['○', undefined],
    active: ['◉', roleColor],
    done: ['✓', theme.success],
    stopped: ['✗', theme.danger],
  }[stage.state] as [string, string | undefined];

  return (
    <Text>
      <Text color={color} dimColor={stage.state === 'idle'}>
        {icon}
      </Text>{' '}
      <Text bold color={roleColor} inverse={stage.state === 'active'}>
        {stage.state === 'active' ? ` ${stage.label} ` : stage.label}
      </Text>
      {detail ? ` ${detail}` : ''}
    </Text>
  );
}

export const Header = React.memo(function Header({
  cwd,
  statuses,
  telemetry,
  planner,
  implementer,
  stages,
  mode,
  smartRouting,
  reviewPass,
  fullAccess,
  sameProviderWarning,
  activeRole,
  activeResolvedEffort,
  columns,
  compact,
}: HeaderProps): React.ReactElement {
  const theme = useTheme();
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    timer.unref?.();
    return () => clearInterval(timer);
  }, []);

  const describeSlot = (slot: SlotConfig, isActive: boolean): string => {
    const effort =
      isActive && activeResolvedEffort && slot.effort === 'auto'
        ? `auto→${activeResolvedEffort.effort}`
        : slot.effort;
    return columns < 100 ? slot.model : `${slot.model} (${effort})`;
  };
  const details: Partial<Record<Stage['id'], string>> = {
    plan: describeSlot(planner, activeRole === 'planner' || activeRole === 'reviewer'),
    implement: describeSlot(implementer, activeRole === 'implementer'),
  };

  const pipeline = (
    <Text wrap="truncate-end">
      {stages.map((stage, i) => (
        <React.Fragment key={stage.id}>
          {i > 0 ? (
            <Text>
              {'  '}
              <Text dimColor>→</Text>
              {'  '}
            </Text>
          ) : (
            ''
          )}
          <StageItem stage={stage} detail={details[stage.id]} />
        </React.Fragment>
      ))}
    </Text>
  );

  if (compact) {
    return (
      <Box flexDirection="column" paddingX={1}>
        <Text wrap="truncate-end">
          {statuses.map((st, i) => {
            const { text, color, dim } = summarizeQuota(st, telemetry[st.id], nowMs);
            return (
              <Text key={st.id}>
                {i > 0 ? (
                  <Text>
                    {' '}
                    <Text dimColor>│</Text>{' '}
                  </Text>
                ) : (
                  ''
                )}
                <Text bold>{PROVIDER_SHORT[st.id]}</Text>{' '}
                <Text color={color && theme[color]} dimColor={dim}>
                  {text}
                </Text>
              </Text>
            );
          })}
        </Text>
        {pipeline}
      </Box>
    );
  }

  return (
    <Box flexDirection="column" borderStyle="round" borderDimColor paddingX={1} width={columns}>
      <Box justifyContent="space-between">
        <Text wrap="truncate-end">
          <Text bold color={theme.accent}>
            orch
          </Text>
          <Text dimColor> · </Text>
          {path.basename(cwd) || cwd}
        </Text>
        <Box flexShrink={0} marginLeft={2}>
          {fullAccess && (
            <Text bold color={theme.danger}>
              Full Access{'  '}
            </Text>
          )}
          <Text dimColor>
            {MODE_LABEL[mode]}
            {smartRouting || mode !== 'gated' ? '' : ' · always plans'}
            {reviewPass ? ' · reviews' : ''}
          </Text>
        </Box>
      </Box>
      {statuses.map((st) => (
        <ProviderRow
          key={st.id}
          status={st}
          telemetry={telemetry[st.id]}
          nowMs={nowMs}
          columns={columns - 4}
        />
      ))}
      {pipeline}
      {sameProviderWarning && (
        <Text color={theme.warning} wrap="truncate-end">
          Both roles use {PROVIDER_SHORT[planner.provider]}. Pick another provider for one of them
          with /models to spread your limits.
        </Text>
      )}
    </Box>
  );
});

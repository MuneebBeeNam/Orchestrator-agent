import path from 'node:path';
import React, { useEffect, useState } from 'react';
import { Box, Text } from 'ink';
import { formatHeaderQuotaBadge } from '../../orchestrator/quota.js';
import type {
  AgentRole,
  EffortLevel,
  ExecutionMode,
  ProviderId,
  ProviderStatus,
  ProviderTelemetry,
  SlotConfig,
} from '../../types.js';

interface HeaderProps {
  cwd: string;
  sessionId: string;
  statuses: ProviderStatus[];
  telemetry: Record<ProviderId, ProviderTelemetry>;
  planner: SlotConfig;
  implementer: SlotConfig;
  mode: ExecutionMode;
  smartRouting: boolean;
  reviewPass: boolean;
  sameProviderWarning: boolean;
  activeRole?: AgentRole | null;
  activeResolvedEffort?: { effort: EffortLevel; auto: boolean } | null;
  columns?: number;
  compact?: boolean;
}

const PROVIDER_SHORT: Record<ProviderId, string> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity',
};

function formatEffortTag(
  slot: SlotConfig,
  isActiveSlot: boolean,
  activeResolved?: { effort: EffortLevel; auto: boolean } | null,
): string {
  if (isActiveSlot && activeResolved && slot.effort === 'auto') {
    return `auto→${activeResolved.effort}`;
  }
  return slot.effort;
}

function formatModeLabel(mode: ExecutionMode): string {
  switch (mode) {
    case 'gated':
      return 'Confirm: Ask';
    case 'auto':
      return 'Confirm: Auto';
    case 'plan-only':
      return 'Plan Only';
    case 'direct':
      return 'Direct Only';
  }
}

export const Header = React.memo(function Header({
  cwd,
  sessionId,
  statuses,
  telemetry,
  planner,
  implementer,
  mode,
  smartRouting,
  reviewPass,
  sameProviderWarning,
  activeRole,
  activeResolvedEffort,
  columns = 120,
  compact = false,
}: HeaderProps): React.ReactElement {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 30_000);
    timer.unref?.();
    return () => {
      clearInterval(timer);
    };
  }, []);

  const folderName = path.basename(cwd) || cwd;
  const plannerActive = activeRole === 'planner' || activeRole === 'reviewer';
  const implActive = activeRole === 'implementer';
  const plannerEffortTag = formatEffortTag(planner, plannerActive, activeResolvedEffort);
  const implEffortTag = formatEffortTag(implementer, implActive, activeResolvedEffort);

  if (compact) {
    return (
      <Box paddingX={1} justifyContent="space-between" width="100%">
        <Text color="cyan" bold>
          orch · {folderName}
        </Text>
        <Text>
          <Text color="magenta">{planner.model}</Text>
          <Text color="cyan">[{plannerEffortTag}]</Text>
          <Text dimColor> → </Text>
          <Text color="green">{implementer.model}</Text>
          <Text color="green">[{implEffortTag}]</Text>
        </Text>
      </Box>
    );
  }

  const stackedProviders = columns < 112;

  const titleRow = (
    <Box gap={1}>
      <Text bold color="cyan">
        orchestrator-agent
      </Text>
      <Text dimColor>·</Text>
      <Text color="white">{folderName}</Text>
      <Text dimColor>({sessionId})</Text>
    </Box>
  );

  const providerColumns = (
    <Box gap={stackedProviders ? 3 : 2}>
      {statuses.map((st) => {
        const stats = telemetry[st.id];
        const badge = formatHeaderQuotaBadge(st, stats, nowMs);
        const isLimited = Boolean(stats?.rateLimitedAt) && badge.color === 'red';
        const dotColor = !st.installed
          ? 'gray'
          : isLimited
            ? 'yellow'
            : st.authenticated
              ? 'green'
              : 'yellow';
        const dotIcon = !st.installed ? '○' : !st.authenticated ? '◐' : '●';

        return (
          <Box key={st.id} flexDirection="column">
            <Text color={dotColor}>
              {dotIcon} {PROVIDER_SHORT[st.id]}
            </Text>
            <Text color={badge.color} dimColor={badge.dim}>
              {badge.text}
            </Text>
          </Box>
        );
      })}
    </Box>
  );

  return (
    <Box
      flexDirection="column"
      width="100%"
      borderStyle="single"
      borderTop
      borderBottom={false}
      borderLeft={false}
      borderRight={false}
      borderDimColor
      paddingX={1}
    >
      {stackedProviders ? (
        <Box flexDirection="column" width="100%">
          {titleRow}
          {providerColumns}
        </Box>
      ) : (
        <Box justifyContent="space-between" alignItems="flex-start" width="100%">
          {titleRow}
          {providerColumns}
        </Box>
      )}

      <Box justifyContent="space-between" width="100%" flexWrap="wrap">
        <Box gap={1}>
          <Text bold color="magenta">
            Plan:
          </Text>
          <Text color="white">
            {PROVIDER_SHORT[planner.provider]} · {planner.model}
          </Text>
          <Text color="cyan">[{plannerEffortTag}]</Text>
          <Text dimColor>→</Text>
          <Text bold color="green">
            Impl:
          </Text>
          <Text color="white">
            {PROVIDER_SHORT[implementer.provider]} · {implementer.model}
          </Text>
          <Text color="green">[{implEffortTag}]</Text>
        </Box>

        <Box gap={2}>
          <Text dimColor>{formatModeLabel(mode)}</Text>
          {!smartRouting && <Text color="yellow">Always Plan</Text>}
          {reviewPass && <Text color="blue">Diff Review: ON</Text>}
        </Box>
      </Box>

      {sameProviderWarning && mode !== 'direct' && mode !== 'plan-only' && (
        <Box>
          <Text color="yellow">
            Tip: Planner &amp; Implementer share {PROVIDER_SHORT[planner.provider]} — run /models to
            split across two subscriptions.
          </Text>
        </Box>
      )}
    </Box>
  );
});

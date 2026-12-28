import React from 'react';
import { Box, Text } from 'ink';
import { useKeys } from '../hooks/useKeys.js';
import { getQuotaWindows, pickFresherQuota } from '../../orchestrator/quota.js';
import type { ProviderId, ProviderStatus, ProviderTelemetry } from '../../types.js';
import { useTheme } from '../theme.js';
import { KeyHints } from './KeyHints.js';
import { QuotaBar } from './QuotaBar.js';

interface StatusModalProps {
  statuses: ProviderStatus[];
  telemetry: Record<ProviderId, ProviderTelemetry>;
  columns: number;
  refreshing: boolean;
  onRefresh: () => void;
  onClose: () => void;
}

function formatUsage(stats?: ProviderTelemetry): string {
  if (!stats?.turns) return 'not used in this session';
  const seconds = Math.round(stats.totalDurationMs / 1000);
  const time = seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  const tokens = (n: number): string => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
  return `this session: ${stats.turns} ${stats.turns === 1 ? 'turn' : 'turns'} · ${tokens(stats.inputTokens)} tokens in, ${tokens(stats.outputTokens)} out · ${time}`;
}

export function StatusModal({
  statuses,
  telemetry,
  columns,
  refreshing,
  onRefresh,
  onClose,
}: StatusModalProps): React.ReactElement {
  const theme = useTheme();
  useKeys((input, key) => {
    if (key.escape || key.return || input.toLowerCase() === 'q') onClose();
    else if (input.toLowerCase() === 'r') onRefresh();
  });

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={theme.accent} paddingX={1}>
      <Text bold color={theme.accent}>
        Providers and limits{refreshing ? ' · refreshing…' : ''}
      </Text>

      {statuses.map((st) => {
        const stats = telemetry[st.id];
        const windows = getQuotaWindows(pickFresherQuota(st.quota, stats?.quota));
        const ready = st.installed && st.authenticated;
        return (
          <Box key={st.id} flexDirection="column" marginTop={1}>
            <Text wrap="truncate-end">
              <Text color={ready ? theme.success : theme.warning}>{ready ? '● ' : '○ '}</Text>
              <Text bold>{st.displayName}</Text>{' '}
              <Text dimColor>
                {[st.version, ready ? undefined : st.authDetail].filter(Boolean).join(' · ')}
              </Text>
            </Text>
            {windows.map((w) => (
              <Box key={w.label} paddingLeft={2}>
                <QuotaBar
                  window={{ ...w, label: w.label.padEnd(5) as typeof w.label }}
                  size={Math.max(10, Math.min(40, columns - 40))}
                  resetWidth={20}
                />
              </Box>
            ))}
            <Text wrap="truncate-end">
              {'  '}
              {!st.installed ? (
                <Text color={theme.warning}>Install: {st.installHint}</Text>
              ) : !st.authenticated ? (
                <Text color={theme.warning}>Sign in: {st.loginCommand}</Text>
              ) : (
                <Text dimColor>{formatUsage(stats)}</Text>
              )}
            </Text>
          </Box>
        );
      })}

      <Box marginTop={1}>
        <KeyHints
          hints={[
            ['r', 'Refresh'],
            ['Esc', 'Close'],
          ]}
        />
      </Box>
    </Box>
  );
}

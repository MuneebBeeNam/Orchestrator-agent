import React from 'react';
import { Box, Text, useInput } from 'ink';
import { formatDetailedQuotaLines, pickFresherQuota } from '../../orchestrator/quota.js';
import type { ProviderId, ProviderStatus, ProviderTelemetry } from '../../types.js';

interface StatusModalProps {
  statuses: ProviderStatus[];
  telemetry: Record<ProviderId, ProviderTelemetry>;
  refreshing: boolean;
  onRefresh: () => void;
  onClose: () => void;
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function StatusModal({
  statuses,
  telemetry,
  refreshing,
  onRefresh,
  onClose,
}: StatusModalProps): React.ReactElement {
  useInput((input, key) => {
    if (key.escape || input.toLowerCase() === 'q') {
      onClose();
    } else if (input.toLowerCase() === 'r') {
      onRefresh();
    }
  });

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor="cyan"
      paddingX={1}
      marginBottom={1}
    >
      <Box justifyContent="space-between">
        <Text bold color="cyan">
          Connected Sessions & Quota Telemetry {refreshing ? '(refreshing...)' : ''}
        </Text>
        <Text dimColor>[r] Refresh · [Esc] Close</Text>
      </Box>

      <Box flexDirection="column" gap={1} marginTop={1}>
        {statuses.map((st) => {
          const stats = telemetry[st.id];
          const quota = pickFresherQuota(st.quota, stats?.quota);
          const quotaLines = formatDetailedQuotaLines(quota);
          const statusColor = !st.installed
            ? 'gray'
            : stats?.rateLimitedAt
              ? 'yellow'
              : st.authenticated
                ? 'green'
                : 'yellow';

          return (
            <Box key={st.id} flexDirection="column">
              <Box justifyContent="space-between">
                <Text bold color={statusColor}>
                  ● {st.displayName} ({st.binaryName}
                  {st.version ? ` · ${st.version}` : ''})
                </Text>
                <Text color={statusColor}>
                  {!st.installed
                    ? 'Not installed'
                    : st.authenticated
                      ? (st.authDetail ?? 'Connected')
                      : (st.authDetail ?? 'Not signed in')}
                </Text>
              </Box>

              {quotaLines.map((line, idx) => (
                <Text key={`${st.id}-quota-${idx}`} color="cyan">
                  {'  '}
                  {line}
                </Text>
              ))}

              <Text dimColor>
                {'  '}Session telemetry: {stats?.turns ?? 0} turns · in {stats?.inputTokens ?? 0} /
                out {stats?.outputTokens ?? 0} tokens ·{' '}
                {formatDuration(stats?.totalDurationMs ?? 0)}
                {stats?.rateLimitedAt
                  ? ` · RATE LIMITED${stats.retryAfterText ? ` (${stats.retryAfterText})` : ''}`
                  : ''}
              </Text>

              {!st.installed && <Text color="yellow"> Install: {st.installHint}</Text>}
              {st.installed && !st.authenticated && (
                <Text color="yellow"> Sign in from your terminal: {st.loginCommand}</Text>
              )}
            </Box>
          );
        })}
      </Box>
    </Box>
  );
}

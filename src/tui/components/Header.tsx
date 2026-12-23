import path from 'node:path';
import React from 'react';
import { Box, Text } from 'ink';
import type {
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
  reviewPass: boolean;
  sameProviderWarning: boolean;
}

const PROVIDER_SHORT: Record<ProviderId, string> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity',
};

export function Header({
  cwd,
  sessionId,
  statuses,
  telemetry,
  planner,
  implementer,
  mode,
  reviewPass,
  sameProviderWarning,
}: HeaderProps): React.ReactElement {
  const folderName = path.basename(cwd) || cwd;

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor="cyan"
      paddingX={1}
      marginBottom={1}
    >
      <Box justifyContent="space-between">
        <Box gap={1}>
          <Text bold color="cyan">
            orchestrator-agent
          </Text>
          <Text dimColor>·</Text>
          <Text color="white">{folderName}</Text>
          <Text dimColor>({sessionId})</Text>
        </Box>
        <Box gap={2}>
          {statuses.map((st) => {
            const isLimited = Boolean(telemetry[st.id]?.rateLimitedAt);
            const dotColor = isLimited
              ? 'yellow'
              : st.installed && st.authenticated
                ? 'green'
                : st.installed
                  ? 'yellow'
                  : 'gray';
            const suffix = isLimited
              ? ' (5h limit)'
              : st.installed && !st.authenticated
                ? ' (login)'
                : !st.installed
                  ? ' (missing)'
                  : '';
            return (
              <Text key={st.id} color={dotColor}>
                ● {PROVIDER_SHORT[st.id]}
                {suffix}
              </Text>
            );
          })}
        </Box>
      </Box>

      <Box marginTop={0} justifyContent="space-between" flexWrap="wrap">
        <Box gap={1}>
          <Text bold color="magenta">
            Planner:
          </Text>
          <Text color="white">
            {PROVIDER_SHORT[planner.provider]} · {planner.model}
          </Text>
          <Text color="cyan">[{planner.effort}]</Text>
          <Text dimColor> ──▶ </Text>
          <Text bold color="green">
            Implementer:
          </Text>
          <Text color="white">
            {PROVIDER_SHORT[implementer.provider]} · {implementer.model}
          </Text>
          <Text color="green">[{implementer.effort}]</Text>
        </Box>

        <Box gap={2}>
          <Text color="yellow">Mode: {mode}</Text>
          <Text color={reviewPass ? 'blue' : 'gray'}>Review: {reviewPass ? 'ON' : 'OFF'}</Text>
        </Box>
      </Box>

      {sameProviderWarning && mode !== 'direct' && mode !== 'plan-only' && (
        <Box marginTop={0}>
          <Text color="yellow">
            Tip: Planner & Implementer share {PROVIDER_SHORT[planner.provider]} — run /models to
            split across two subscriptions and keep 5h limits separate.
          </Text>
        </Box>
      )}
    </Box>
  );
}

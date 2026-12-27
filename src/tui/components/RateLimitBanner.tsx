import React, { useState } from 'react';
import { Box, Text } from 'ink';
import { useKeys } from '../hooks/useKeys.js';
import type { RateLimitState } from '../../orchestrator/engine.js';
import type { ModelDescriptor, ProviderStatus, SlotConfig } from '../../types.js';
import { useTheme } from '../theme.js';
import { KeyHints } from './KeyHints.js';

interface RateLimitBannerProps {
  rateLimitInfo: RateLimitState;
  models: ModelDescriptor[];
  statuses: ProviderStatus[];
  active: boolean;
  onSelectReplacement: (slot: SlotConfig) => void;
  onDismiss: () => void;
}

export function RateLimitBanner({
  rateLimitInfo,
  models,
  statuses,
  active,
  onSelectReplacement,
  onDismiss,
}: RateLimitBannerProps): React.ReactElement {
  const theme = useTheme();
  const connectedIds = new Set(
    statuses.filter((s) => s.installed && s.authenticated).map((s) => s.id),
  );
  const candidates = models
    .filter((m) => m.provider !== rateLimitInfo.provider)
    .sort((a, b) => {
      const aConn = connectedIds.has(a.provider) ? 0 : 1;
      const bConn = connectedIds.has(b.provider) ? 0 : 1;
      return aConn - bConn;
    })
    .slice(0, 8);

  const [selectedIdx, setSelectedIdx] = useState(0);

  useKeys(
    (_input, key) => {
      if (!active) return;
      if (key.escape) {
        onDismiss();
        return;
      }
      if (candidates.length === 0) return;

      if (key.upArrow) {
        setSelectedIdx((i) => (i - 1 + candidates.length) % candidates.length);
      } else if (key.downArrow) {
        setSelectedIdx((i) => (i + 1) % candidates.length);
      } else if (key.return) {
        const chosen = candidates[selectedIdx];
        if (chosen) {
          onSelectReplacement({
            provider: chosen.provider,
            model: chosen.id,
            effort: chosen.defaultEffort,
          });
        }
      }
    },
    { isActive: active },
  );

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={theme.danger} paddingX={1}>
      <Text bold color={theme.danger} wrap="truncate-end">
        {rateLimitInfo.provider} reached its limit
        {rateLimitInfo.retryAfterText ? ` · available again ${rateLimitInfo.retryAfterText}` : ''}
      </Text>
      <Text dimColor wrap="truncate-end">
        Your task and plan are saved. Choose who continues as {rateLimitInfo.role}:
      </Text>
      <Box flexDirection="column" marginY={1}>
        {candidates.map((m, idx) => {
          const isSelected = idx === selectedIdx;
          const connected = connectedIds.has(m.provider);
          return (
            <Text key={`${m.provider}:${m.id}`} wrap="truncate-end">
              <Text color={theme.accent}>{isSelected ? '❯ ' : '  '}</Text>
              <Text
                bold={isSelected}
                color={isSelected ? theme.accent : undefined}
                dimColor={!connected}
              >
                {m.label} ({m.defaultEffort})
              </Text>{' '}
              <Text dimColor>
                {m.provider}
                {connected ? '' : ' · not signed in'}
              </Text>
            </Text>
          );
        })}
      </Box>
      <KeyHints
        hints={[
          ['↑↓', 'Move'],
          ['Enter', 'Continue'],
          ['Esc', 'Cancel task'],
        ]}
      />
    </Box>
  );
}

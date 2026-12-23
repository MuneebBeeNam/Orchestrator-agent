import React, { useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { RateLimitState } from '../../orchestrator/engine.js';
import type { ModelDescriptor, ProviderStatus, SlotConfig } from '../../types.js';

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

  useInput(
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
    <Box
      flexDirection="column"
      borderStyle="double"
      borderColor="red"
      paddingX={1}
      marginBottom={1}
    >
      <Text bold color="red">
        5-Hour Quota / Rate Limit Reached on {rateLimitInfo.provider} ({rateLimitInfo.role})
      </Text>
      <Text>{rateLimitInfo.message}</Text>
      {rateLimitInfo.retryAfterText && (
        <Text color="yellow">Estimated reset / retry: {rateLimitInfo.retryAfterText}</Text>
      )}

      <Box marginTop={1} flexDirection="column">
        <Text bold color="cyan">
          Select another provider to continue without losing your plan (↑/↓ + Enter, Esc to abort):
        </Text>
        {candidates.map((m, idx) => {
          const isSelected = idx === selectedIdx;
          const isConn = connectedIds.has(m.provider);
          return (
            <Text
              key={`${m.provider}:${m.id}`}
              color={isSelected ? 'green' : isConn ? 'white' : 'gray'}
            >
              {isSelected ? '❯ ' : '  '}
              {m.provider} · {m.label} [{m.defaultEffort}] {isConn ? '● connected' : '○ offline'}
            </Text>
          );
        })}
      </Box>
    </Box>
  );
}

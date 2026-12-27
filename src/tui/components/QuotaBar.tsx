import React from 'react';
import { Text } from 'ink';
import type { QuotaWindow } from '../../orchestrator/quota.js';
import { useTheme } from '../theme.js';

export function QuotaBar({
  window: { label, percent, reset },
  size,
  resetWidth = 9,
}: {
  window: QuotaWindow;
  size: number;
  resetWidth?: number;
}): React.ReactElement {
  const theme = useTheme();
  const color = percent <= 10 ? theme.danger : percent <= 30 ? theme.warning : theme.success;
  // Never show an empty bar while something is left, or a full one after some was used.
  const filled =
    percent <= 0
      ? 0
      : percent >= 100
        ? size
        : Math.min(size - 1, Math.max(1, Math.round((percent / 100) * size)));
  const resetText = reset ? `↻ ${reset}` : '';

  return (
    <Text wrap="truncate-end">
      <Text dimColor>{label}</Text> <Text color={color}>{'━'.repeat(filled)}</Text>
      <Text dimColor>{'─'.repeat(size - filled)}</Text>{' '}
      <Text bold={percent <= 30} color={percent <= 30 ? color : undefined}>
        {`${percent}%`.padStart(4)}
      </Text>{' '}
      <Text dimColor>{resetText.slice(0, resetWidth).padEnd(resetWidth)}</Text>
    </Text>
  );
}

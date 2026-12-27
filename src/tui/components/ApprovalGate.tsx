import path from 'node:path';
import React, { useMemo, useState } from 'react';
import { Box, Text } from 'ink';
import { useKeys } from '../hooks/useKeys.js';
import type { PlanArtifact, SlotConfig } from '../../types.js';
import { useScroll } from '../hooks/useScroll.js';
import { renderMarkdown } from '../markdown.js';
import { useTheme } from '../theme.js';
import { FeedbackInput } from './FeedbackInput.js';
import { KeyHints } from './KeyHints.js';
import { Lines } from './Lines.js';

interface ApprovalGateProps {
  plan: PlanArtifact;
  implementer: SlotConfig;
  columns: number;
  /** Rows available for the whole panel. */
  rows: number;
  onApprove: () => void;
  onRevise: (feedback: string) => void;
  onEditExternal: () => void;
  onChangeImplementer: () => void;
  onCancel: () => void;
}

export function ApprovalGate({
  plan,
  implementer,
  columns,
  rows,
  onApprove,
  onRevise,
  onEditExternal,
  onChangeImplementer,
  onCancel,
}: ApprovalGateProps): React.ReactElement {
  const theme = useTheme();
  const [revising, setRevising] = useState(false);
  const lines = useMemo(
    () => renderMarkdown(plan.content, columns - 4, theme),
    [columns, plan.content, theme],
  );
  // Border (2), title, two separators and the hints.
  const height = Math.max(3, Math.min(lines.length, rows - 6));
  const scroll = useScroll(lines.length, height);
  const lastRow = Math.min(lines.length, scroll.offset + height);

  useKeys(
    (input, key) => {
      if (scroll.handleKey(input, key)) return;
      const lower = input.toLowerCase();
      if (lower === 'a' || key.return) onApprove();
      else if (lower === 'r') setRevising(true);
      else if (lower === 'e') onEditExternal();
      else if (lower === 'm') onChangeImplementer();
      else if (lower === 'x' || key.escape) onCancel();
    },
    { isActive: !revising },
  );

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={theme.warning} paddingX={1}>
      <Box justifyContent="space-between">
        <Text wrap="truncate-end">
          <Text bold color={theme.warning}>
            Review the plan
          </Text>{' '}
          <Text dimColor>{path.basename(plan.filePath)}</Text>
        </Text>
        <Box flexShrink={0} marginLeft={2}>
          <Text dimColor>
            {lines.length > height
              ? `${scroll.offset + 1}–${lastRow} of ${lines.length} ${lastRow < lines.length ? '▼' : '▲'}`
              : ''}
          </Text>
        </Box>
      </Box>
      <Box marginY={1}>
        <Lines lines={lines.slice(scroll.offset, lastRow)} />
      </Box>
      {revising ? (
        <FeedbackInput
          label="What should change?"
          onSubmit={(feedback) => {
            setRevising(false);
            onRevise(feedback);
          }}
          onCancel={() => setRevising(false)}
        />
      ) : (
        <KeyHints
          hints={[
            ['a', `Approve → ${implementer.model}`, theme.success],
            ['r', 'Revise'],
            ['e', 'Edit'],
            ['m', 'Change model'],
            ['x', 'Cancel', theme.danger],
            ...(lines.length > height ? [['↑↓ PgUp PgDn', 'Scroll'] as [string, string]] : []),
          ]}
        />
      )}
    </Box>
  );
}

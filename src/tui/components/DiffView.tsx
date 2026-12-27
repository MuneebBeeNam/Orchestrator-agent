import React, { useMemo, useState } from 'react';
import { Box, Text } from 'ink';
import { useKeys } from '../hooks/useKeys.js';
import { renderDiff } from '../diff.js';
import { useScroll } from '../hooks/useScroll.js';
import { useTheme } from '../theme.js';
import { FeedbackInput } from './FeedbackInput.js';
import { KeyHints, type KeyHint } from './KeyHints.js';
import { Lines } from './Lines.js';

interface DiffViewProps {
  diff: string;
  columns: number;
  /** Rows available for the whole panel. */
  rows: number;
  /** Omitted when there is no finished plan to send feedback on. */
  onRequestChanges?: (feedback: string) => void;
  onClose: () => void;
}

export function DiffView({
  diff,
  columns,
  rows,
  onRequestChanges,
  onClose,
}: DiffViewProps): React.ReactElement {
  const theme = useTheme();
  const [writing, setWriting] = useState(false);
  const { lines, files } = useMemo(
    () => renderDiff(diff, columns - 4, theme),
    [columns, diff, theme],
  );
  const height = Math.max(3, Math.min(lines.length, rows - 6));
  const scroll = useScroll(lines.length, height);
  const lastRow = Math.min(lines.length, scroll.offset + height);
  const added = files.reduce((sum, f) => sum + f.added, 0);
  const removed = files.reduce((sum, f) => sum + f.removed, 0);

  useKeys(
    (input, key) => {
      if (scroll.handleKey(input, key)) return;
      if (key.return || key.escape || input === 'q') onClose();
      else if (input.toLowerCase() === 'c' && onRequestChanges) setWriting(true);
      else if (key.rightArrow) {
        const next = files.find((f) => f.row > scroll.offset);
        if (next) scroll.scrollTo(next.row);
      } else if (key.leftArrow) {
        const previous = files.filter((f) => f.row < scroll.offset).pop();
        if (previous) scroll.scrollTo(previous.row);
      }
    },
    { isActive: !writing },
  );

  const hints: KeyHint[] = [
    ['Enter', onRequestChanges ? 'Accept' : 'Close', theme.success],
    ...(onRequestChanges ? ([['c', 'Request changes']] as KeyHint[]) : []),
    ...(lines.length > height
      ? ([
          ['↑↓ PgUp PgDn', 'Scroll'],
          ['←→', 'File'],
        ] as KeyHint[])
      : []),
  ];

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={theme.implementer} paddingX={1}>
      <Box justifyContent="space-between">
        <Text wrap="truncate-end">
          <Text bold color={theme.implementer}>
            Changes{' '}
          </Text>
          {files.length} {files.length === 1 ? 'file' : 'files'}{' '}
          <Text color={theme.success}>+{added}</Text> <Text color={theme.danger}>-{removed}</Text>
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
      {writing && onRequestChanges ? (
        <FeedbackInput
          label="What should change?"
          onSubmit={onRequestChanges}
          onCancel={() => setWriting(false)}
        />
      ) : (
        <KeyHints hints={hints} />
      )}
    </Box>
  );
}

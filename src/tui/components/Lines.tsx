import React from 'react';
import { Box, Text } from 'ink';
import type { Line } from '../text.js';

/** Prints rows that were already wrapped to the available width. */
export const Lines = React.memo(function Lines({
  lines,
  dim = false,
}: {
  lines: Line[];
  dim?: boolean;
}): React.ReactElement {
  return (
    <Box flexDirection="column">
      {lines.map((line, row) => (
        <Text key={row} wrap="truncate-end">
          {line.length === 0
            ? ' '
            : line.map((segment, i) => (
                <Text
                  key={i}
                  color={segment.color}
                  bold={segment.bold}
                  italic={segment.italic}
                  underline={segment.underline}
                  dimColor={dim || segment.dim}
                >
                  {segment.text}
                </Text>
              ))}
        </Text>
      ))}
    </Box>
  );
});

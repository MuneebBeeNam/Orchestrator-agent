import React from 'react';
import { Text } from 'ink';
import { useTheme } from '../theme.js';

export type KeyHint = [key: string, label: string, color?: string];

/**
 * One row of keyboard hints, such as "Enter Accept · Esc Close".
 *
 * Dim and bold share one terminal reset code, and Ink loses the change when they touch. Here and in
 * other components, keep an unstyled space between dim and bold text.
 */
export function KeyHints({ hints }: { hints: KeyHint[] }): React.ReactElement {
  const theme = useTheme();
  return (
    <Text wrap="truncate-end">
      {hints.map(([key, label, color], i) => (
        <Text key={key}>
          {i > 0 ? (
            <>
              {' '}
              <Text dimColor>·</Text>{' '}
            </>
          ) : (
            ''
          )}
          <Text bold color={color ?? theme.accent}>
            {key}
          </Text>{' '}
          <Text dimColor>{label}</Text>
        </Text>
      ))}
    </Text>
  );
}

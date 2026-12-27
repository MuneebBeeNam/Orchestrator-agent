import React, { useState } from 'react';
import { Text } from 'ink';
import { useKeys } from '../hooks/useKeys.js';
import { useTheme } from '../theme.js';

/** A one-line text field. It shows the end of the text when that does not fit. */
export function FeedbackInput({
  label,
  onSubmit,
  onCancel,
}: {
  label: string;
  onSubmit: (text: string) => void;
  onCancel: () => void;
}): React.ReactElement {
  const theme = useTheme();
  const [text, setText] = useState('');

  useKeys((input, key) => {
    if (key.escape) onCancel();
    else if (key.return) {
      if (text.trim()) onSubmit(text.trim());
    } else if (key.backspace || key.delete) setText((prev) => prev.slice(0, -1));
    else if (input && !key.ctrl && !key.meta) {
      setText((prev) => prev + input.replace(/[\r\n]+/g, ' '));
    }
  });

  return (
    <Text wrap="truncate-start">
      <Text bold color={theme.accent}>
        {label}{' '}
      </Text>
      {text}
      <Text color={theme.accent}>█</Text>
      {text ? '' : <Text dimColor> Enter to send, Esc to go back</Text>}
    </Text>
  );
}

import React, { useState } from 'react';
import { Box, Text } from 'ink';
import { useKeys } from '../hooks/useKeys.js';
import { useTheme } from '../theme.js';
import { KeyHints } from './KeyHints.js';

export interface MenuOption {
  value: string;
  description: string;
}

export interface MenuSpec {
  title: string;
  options: MenuOption[];
  current: string;
  onSelect: (value: string) => void;
}

export function SelectMenu({
  menu,
  onClose,
}: {
  menu: MenuSpec;
  onClose: () => void;
}): React.ReactElement {
  const theme = useTheme();
  const { options } = menu;
  const [index, setIndex] = useState(() =>
    Math.max(
      0,
      options.findIndex((o) => o.value === menu.current),
    ),
  );
  const labelWidth = Math.max(...options.map((o) => o.value.length));

  useKeys((_input, key) => {
    if (key.escape) onClose();
    else if (key.upArrow) setIndex((i) => (i - 1 + options.length) % options.length);
    else if (key.downArrow) setIndex((i) => (i + 1) % options.length);
    else if (key.return) {
      onClose();
      menu.onSelect(options[index]!.value);
    }
  });

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={theme.accent} paddingX={1}>
      <Text bold color={theme.accent}>
        {menu.title}
      </Text>
      <Box flexDirection="column" marginY={1}>
        {options.map((option, i) => (
          <Text key={option.value} wrap="truncate-end">
            <Text color={theme.accent}>{i === index ? '❯ ' : '  '}</Text>
            <Text bold={i === index} color={i === index ? theme.accent : undefined}>
              {option.value.padEnd(labelWidth)}
            </Text>
            <Text color={theme.success}>{option.value === menu.current ? ' ✓ ' : '   '}</Text>
            <Text dimColor>{option.description}</Text>
          </Text>
        ))}
      </Box>
      <KeyHints
        hints={[
          ['↑↓', 'Move'],
          ['Enter', 'Choose'],
          ['Esc', 'Close'],
        ]}
      />
    </Box>
  );
}

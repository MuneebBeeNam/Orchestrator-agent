import React, { useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { SLASH_COMMANDS } from '../commands.js';

interface PromptInputProps {
  disabled: boolean;
  isRunning: boolean;
  onSubmit: (value: string) => void;
  onAbort: () => void;
}

export function PromptInput({
  disabled,
  isRunning,
  onSubmit,
  onAbort,
}: PromptInputProps): React.ReactElement {
  const [value, setValue] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState(-1);

  const suggestions = useMemo(() => {
    const trimmed = value.trimStart();
    if (!trimmed.startsWith('/')) return [];
    const token = trimmed.split(/\s+/)[0]?.toLowerCase() ?? '';
    return SLASH_COMMANDS.filter((cmd) => cmd.name.startsWith(token)).slice(0, 6);
  }, [value]);

  useInput(
    (input, key) => {
      if (isRunning) {
        if (key.escape || (key.ctrl && input === 'c')) {
          onAbort();
        }
        return;
      }

      if (disabled) return;

      if (key.return) {
        const trimmed = value.trim();
        if (!trimmed) return;
        setHistory((prev) => [trimmed, ...prev.slice(0, 49)]);
        setHistoryIdx(-1);
        setValue('');
        onSubmit(trimmed);
        return;
      }

      if (key.tab && suggestions.length > 0) {
        const match = suggestions[0];
        if (match) {
          setValue(`${match.name} `);
        }
        return;
      }

      if (key.upArrow && history.length > 0) {
        const nextIdx = Math.min(historyIdx + 1, history.length - 1);
        setHistoryIdx(nextIdx);
        setValue(history[nextIdx] ?? '');
        return;
      }

      if (key.downArrow) {
        if (historyIdx <= 0) {
          setHistoryIdx(-1);
          setValue('');
        } else {
          const nextIdx = historyIdx - 1;
          setHistoryIdx(nextIdx);
          setValue(history[nextIdx] ?? '');
        }
        return;
      }

      if (key.backspace || key.delete) {
        setValue((prev) => prev.slice(0, -1));
        return;
      }

      if (key.ctrl && input === 'u') {
        setValue('');
        return;
      }

      if (input && !key.ctrl && !key.meta) {
        setValue((prev) => prev + input);
      }
    },
    { isActive: !disabled || isRunning },
  );

  return (
    <Box flexDirection="column">
      {!disabled && !isRunning && suggestions.length > 0 && (
        <Box
          flexDirection="column"
          borderStyle="single"
          borderColor="gray"
          paddingX={1}
          marginBottom={0}
        >
          {suggestions.map((cmd, idx) => (
            <Text key={cmd.name} color={idx === 0 ? 'cyan' : 'gray'}>
              {idx === 0 ? '▸ ' : '  '}
              {cmd.usage} <Text dimColor>— {cmd.description}</Text>
            </Text>
          ))}
        </Box>
      )}

      <Box
        borderStyle="round"
        borderColor={isRunning ? 'yellow' : disabled ? 'gray' : 'cyan'}
        paddingX={1}
        justifyContent="space-between"
      >
        <Box>
          <Text bold color={isRunning ? 'yellow' : 'cyan'}>
            {isRunning ? 'running> ' : 'orch> '}
          </Text>
          {isRunning ? (
            <Text dimColor>Agent working... press Esc or Ctrl+C to abort</Text>
          ) : value.length > 0 ? (
            <>
              <Text>{value}</Text>
              {!disabled && <Text color="cyan">█</Text>}
            </>
          ) : (
            <Text dimColor>Describe a task or type /help (Tab completes slash commands)</Text>
          )}
        </Box>
      </Box>
    </Box>
  );
}

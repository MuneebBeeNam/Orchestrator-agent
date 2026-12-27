import React, { useEffect, useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { SLASH_COMMANDS } from '../commands.js';

interface PromptInputProps {
  disabled: boolean;
  isRunning: boolean;
  maxSuggestions?: number;
  onSubmit: (value: string) => void;
  onAbort: () => void;
}

function findPrevWordBoundary(text: string, cursor: number): number {
  let i = Math.max(0, Math.min(cursor, text.length));
  while (i > 0 && /\s/.test(text[i - 1] ?? '')) i -= 1;
  while (i > 0 && !/\s/.test(text[i - 1] ?? '')) i -= 1;
  return i;
}

function findNextWordBoundary(text: string, cursor: number): number {
  let i = Math.max(0, Math.min(cursor, text.length));
  while (i < text.length && !/\s/.test(text[i] ?? '')) i += 1;
  while (i < text.length && /\s/.test(text[i] ?? '')) i += 1;
  return i;
}

export const PromptInput = React.memo(function PromptInput({
  disabled,
  isRunning,
  maxSuggestions = 5,
  onSubmit,
  onAbort,
}: PromptInputProps): React.ReactElement {
  const [value, setValue] = useState('');
  const [cursor, setCursor] = useState(0);
  const [cursorVisible, setCursorVisible] = useState(true);
  const [history, setHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState(-1);

  const isTypingActive = !disabled && !isRunning;

  // Blink the cursor smoothly while idle/editing; reset to visible on every edit/move.
  useEffect(() => {
    if (!isTypingActive) {
      setCursorVisible(false);
      return;
    }
    setCursorVisible(true);
    const timer = setInterval(() => {
      setCursorVisible((prev) => !prev);
    }, 530);
    return () => clearInterval(timer);
  }, [isTypingActive, value, cursor]);

  const suggestions = useMemo(() => {
    const trimmed = value.trimStart();
    if (!trimmed.startsWith('/')) return [];
    const token = trimmed.split(/\s+/)[0]?.toLowerCase() ?? '';
    return SLASH_COMMANDS.filter((cmd) => cmd.name.startsWith(token)).slice(
      0,
      Math.max(2, maxSuggestions),
    );
  }, [maxSuggestions, value]);

  const safeCursor = Math.max(0, Math.min(cursor, value.length));

  useInput(
    (input, key) => {
      if (isRunning) {
        if (key.escape || (key.ctrl && input === 'c')) {
          onAbort();
        }
        return;
      }

      if (disabled) return;

      // Submit
      if (key.return) {
        const trimmed = value.trim();
        if (!trimmed) return;
        setHistory((prev) => [trimmed, ...prev.slice(0, 49)]);
        setHistoryIdx(-1);
        setValue('');
        setCursor(0);
        onSubmit(trimmed);
        return;
      }

      // Tab slash-command autocomplete
      if (key.tab && suggestions.length > 0) {
        const match = suggestions[0];
        if (match) {
          const completed = `${match.name} `;
          setValue(completed);
          setCursor(completed.length);
        }
        return;
      }

      // Cursor horizontal movement (char or word)
      if (key.leftArrow) {
        setCursor((c) =>
          key.ctrl || key.meta ? findPrevWordBoundary(value, c) : Math.max(0, c - 1),
        );
        return;
      }

      if (key.rightArrow) {
        setCursor((c) =>
          key.ctrl || key.meta ? findNextWordBoundary(value, c) : Math.min(value.length, c + 1),
        );
        return;
      }

      // Start / end of line (Ctrl+A / Ctrl+E)
      if (key.ctrl && input === 'a') {
        setCursor(0);
        return;
      }

      if (key.ctrl && input === 'e') {
        setCursor(value.length);
        return;
      }

      // History navigation (Up / Down)
      if (key.upArrow && history.length > 0) {
        const nextIdx = Math.min(historyIdx + 1, history.length - 1);
        const nextVal = history[nextIdx] ?? '';
        setHistoryIdx(nextIdx);
        setValue(nextVal);
        setCursor(nextVal.length);
        return;
      }

      if (key.downArrow) {
        if (historyIdx <= 0) {
          setHistoryIdx(-1);
          setValue('');
          setCursor(0);
        } else {
          const nextIdx = historyIdx - 1;
          const nextVal = history[nextIdx] ?? '';
          setHistoryIdx(nextIdx);
          setValue(nextVal);
          setCursor(nextVal.length);
        }
        return;
      }

      // Backward delete at cursor (in Ink 5 on Windows Terminal, Backspace sends \x7f -> key.delete)
      if (key.backspace || key.delete) {
        if (safeCursor > 0) {
          setValue((prev) => prev.slice(0, safeCursor - 1) + prev.slice(safeCursor));
          setCursor(safeCursor - 1);
        }
        return;
      }

      // Forward delete at cursor (Ctrl+D)
      if (key.ctrl && input === 'd') {
        if (safeCursor < value.length) {
          setValue((prev) => prev.slice(0, safeCursor) + prev.slice(safeCursor + 1));
        }
        return;
      }

      // Delete word before cursor (Ctrl+W)
      if (key.ctrl && input === 'w') {
        const start = findPrevWordBoundary(value, safeCursor);
        setValue((prev) => prev.slice(0, start) + prev.slice(safeCursor));
        setCursor(start);
        return;
      }

      // Delete to start of line (Ctrl+U)
      if (key.ctrl && input === 'u') {
        setValue((prev) => prev.slice(safeCursor));
        setCursor(0);
        return;
      }

      // Delete to end of line (Ctrl+K)
      if (key.ctrl && input === 'k') {
        setValue((prev) => prev.slice(0, safeCursor));
        return;
      }

      // Printable character or pasted text inserted at cursor
      if (input && !key.ctrl && !key.meta) {
        const clean = input.replace(/\r?\n/g, ' ');
        setValue((prev) => prev.slice(0, safeCursor) + clean + prev.slice(safeCursor));
        setCursor(safeCursor + clean.length);
      }
    },
    { isActive: !disabled || isRunning },
  );

  const beforeCursor = value.slice(0, safeCursor);
  const charAtCursor = value[safeCursor] ?? '';
  const afterCursor = safeCursor < value.length ? value.slice(safeCursor + 1) : '';

  return (
    <Box flexDirection="column" width="100%">
      {!disabled && !isRunning && suggestions.length > 0 && (
        <Box flexDirection="column" paddingX={2} marginBottom={0}>
          {suggestions.map((cmd, idx) => (
            <Text key={cmd.name} color={idx === 0 ? 'cyan' : 'gray'}>
              {idx === 0 ? '▸ ' : '  '}
              {cmd.usage} <Text dimColor>— {cmd.description}</Text>
            </Text>
          ))}
        </Box>
      )}

      <Box
        width="100%"
        borderStyle="single"
        borderTop
        borderBottom
        borderLeft={false}
        borderRight={false}
        borderColor={isRunning ? 'yellow' : disabled ? 'gray' : 'cyan'}
        borderDimColor={disabled && !isRunning}
        paddingX={1}
      >
        <Text bold color={isRunning ? 'yellow' : disabled ? 'gray' : 'cyan'}>
          {isRunning ? '⏳ ' : '❯ '}
        </Text>

        {isRunning ? (
          <Text dimColor>Agent working... press Esc or Ctrl+C to abort</Text>
        ) : value.length > 0 ? (
          <Text>
            {beforeCursor}
            {safeCursor < value.length ? (
              <Text
                backgroundColor={cursorVisible ? 'cyan' : undefined}
                color={cursorVisible ? 'black' : 'white'}
              >
                {charAtCursor}
              </Text>
            ) : (
              <Text color="cyan">{cursorVisible ? '█' : ' '}</Text>
            )}
            {afterCursor}
          </Text>
        ) : (
          <Text>
            {!disabled && <Text color="cyan">{cursorVisible ? '█' : ' '}</Text>}
            <Text dimColor>Ask a question, describe a task, or type /help</Text>
          </Text>
        )}
      </Box>
    </Box>
  );
});

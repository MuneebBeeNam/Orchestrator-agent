import React, { useEffect, useMemo, useState } from 'react';
import { Box, Text } from 'ink';
import { useKeys } from '../hooks/useKeys.js';
import {
  findCompletionTarget,
  getSuggestions,
  type CompletionTarget,
  type Suggestion,
} from '../completion.js';
import { layoutInput } from '../text.js';
import { useTheme } from '../theme.js';
import { Spinner } from './Spinner.js';

interface PromptInputProps {
  /** Hides the prompt while a panel has the keyboard. The draft and history are kept. */
  hidden: boolean;
  isRunning: boolean;
  runningLabel: string;
  columns: number;
  maxSuggestions: number;
  maxInputRows: number;
  loadFiles: () => Promise<string[]>;
  onSubmit: (value: string) => void;
  onAbort: () => void;
}

interface Draft {
  value: string;
  cursor: number;
}

const EMPTY: Draft = { value: '', cursor: 0 };

function getTargetId(target: CompletionTarget | null): string | null {
  return target && `${target.kind}:${target.start}`;
}

function findPrevWordBoundary(text: string, cursor: number): number {
  let i = cursor;
  while (i > 0 && /\s/.test(text[i - 1]!)) i -= 1;
  while (i > 0 && !/\s/.test(text[i - 1]!)) i -= 1;
  return i;
}

function findNextWordBoundary(text: string, cursor: number): number {
  let i = cursor;
  while (i < text.length && !/\s/.test(text[i]!)) i += 1;
  while (i < text.length && /\s/.test(text[i]!)) i += 1;
  return i;
}

export const PromptInput = React.memo(function PromptInput({
  hidden,
  isRunning,
  runningLabel,
  columns,
  maxSuggestions,
  maxInputRows,
  loadFiles,
  onSubmit,
  onAbort,
}: PromptInputProps): React.ReactElement | null {
  const theme = useTheme();
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [cursorVisible, setCursorVisible] = useState(true);
  const [history, setHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState(-1);
  const [unsent, setUnsent] = useState<Draft>(EMPTY);
  const [files, setFiles] = useState<string[]>([]);
  const [selected, setSelected] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);

  const { value, cursor } = draft;
  const isTyping = !hidden && !isRunning;

  // Blink the cursor while idle; show it right away after every edit or move.
  useEffect(() => {
    setCursorVisible(isTyping);
    if (!isTyping) return;
    const timer = setInterval(() => setCursorVisible((prev) => !prev), 530);
    return () => clearInterval(timer);
  }, [isTyping, draft]);

  const target = useMemo(() => findCompletionTarget(value, cursor), [value, cursor]);
  const targetId = getTargetId(target);
  const isFileTarget = target?.kind === 'file';

  useEffect(() => {
    if (!isFileTarget) return;
    let active = true;
    void loadFiles().then((list) => {
      if (active) setFiles(list);
    });
    return () => {
      active = false;
    };
  }, [isFileTarget, loadFiles]);

  const suggestions = useMemo(
    () => (targetId === dismissed ? [] : getSuggestions(target, files)),
    [dismissed, files, target, targetId],
  );
  const selectedIdx = Math.min(selected, Math.max(0, suggestions.length - 1));

  const edit = (nextValue: string, nextCursor: number): void => {
    setDraft({ value: nextValue, cursor: nextCursor });
    setSelected(0);
    if (!nextValue) setDismissed(null);
  };
  const insert = (text: string): void =>
    edit(value.slice(0, cursor) + text + value.slice(cursor), cursor + text.length);
  const moveTo = (nextCursor: number): void => setDraft({ value, cursor: nextCursor });

  const submit = (text: string): void => {
    const trimmed = text.trim();
    if (!trimmed) return;
    setHistory((prev) => [trimmed, ...prev.filter((h) => h !== trimmed).slice(0, 49)]);
    setHistoryIdx(-1);
    edit('', 0);
    onSubmit(trimmed);
  };
  const accept = (suggestion: Suggestion): void => {
    if (!target) return;
    const before = value.slice(0, target.start) + suggestion.insert;
    edit(before + value.slice(cursor).trimStart(), before.length);
  };

  const showHistory = (index: number): void => {
    if (historyIdx === -1) setUnsent(draft);
    const next = index === -1 ? unsent : { value: history[index]!, cursor: history[index]!.length };
    setHistoryIdx(index);
    // Recalled text must not reopen its suggestions, or the arrows would stop moving in history.
    setDismissed(getTargetId(findCompletionTarget(next.value, next.cursor)));
    setDraft(next);
  };
  const moveVertically = (delta: 1 | -1): void => {
    const lineStart = value.lastIndexOf('\n', cursor - 1) + 1;
    const lineEnd = value.indexOf('\n', cursor);
    const column = cursor - lineStart;
    if (delta === -1 && lineStart > 0) {
      const previousStart = value.lastIndexOf('\n', lineStart - 2) + 1;
      moveTo(Math.min(previousStart + column, lineStart - 1));
    } else if (delta === 1 && lineEnd !== -1) {
      const nextEnd = value.indexOf('\n', lineEnd + 1);
      moveTo(Math.min(lineEnd + 1 + column, nextEnd === -1 ? value.length : nextEnd));
    } else if (delta === -1 && historyIdx < history.length - 1) {
      showHistory(historyIdx + 1);
    } else if (delta === 1 && historyIdx >= 0) {
      showHistory(historyIdx - 1);
    }
  };

  useKeys(
    (input, key) => {
      if (isRunning) {
        // Ctrl+C is handled by the app, which also covers panels.
        if (key.escape) onAbort();
        return;
      }

      const suggestion = suggestions[selectedIdx];
      if (key.return) {
        if (suggestion?.runs) submit(suggestion.insert);
        else if (suggestion) accept(suggestion);
        else if (value[cursor - 1] === '\\') {
          edit(`${value.slice(0, cursor - 1)}\n${value.slice(cursor)}`, cursor);
        } else submit(value);
        return;
      }
      // Ctrl+J sends a line feed; Alt+Enter arrives as an escaped carriage return.
      if (input === '\n' || input === '\r') return insert('\n');

      if (suggestion) {
        if (key.tab) return accept(suggestion);
        if (key.escape) return setDismissed(targetId);
        if (key.upArrow) {
          return setSelected((selectedIdx - 1 + suggestions.length) % suggestions.length);
        }
        if (key.downArrow) return setSelected((selectedIdx + 1) % suggestions.length);
      }
      if (key.upArrow) return moveVertically(-1);
      if (key.downArrow) return moveVertically(1);

      const byWord = key.ctrl || key.meta;
      if (key.leftArrow) {
        return moveTo(byWord ? findPrevWordBoundary(value, cursor) : Math.max(0, cursor - 1));
      }
      if (key.rightArrow) {
        return moveTo(
          byWord ? findNextWordBoundary(value, cursor) : Math.min(value.length, cursor + 1),
        );
      }

      // On Windows, Ink reports Backspace (\x7f) as `delete`.
      if (key.backspace || key.delete) {
        if (cursor > 0) edit(value.slice(0, cursor - 1) + value.slice(cursor), cursor - 1);
        return;
      }

      if (key.ctrl) {
        const lineStart = value.lastIndexOf('\n', cursor - 1) + 1;
        const nextBreak = value.indexOf('\n', cursor);
        const lineEnd = nextBreak === -1 ? value.length : nextBreak;
        if (input === 'a') moveTo(lineStart);
        else if (input === 'e') moveTo(lineEnd);
        else if (input === 'd') edit(value.slice(0, cursor) + value.slice(cursor + 1), cursor);
        else if (input === 'u') edit(value.slice(0, lineStart) + value.slice(cursor), lineStart);
        else if (input === 'k') edit(value.slice(0, cursor) + value.slice(lineEnd), cursor);
        else if (input === 'w') {
          const start = findPrevWordBoundary(value, cursor);
          edit(value.slice(0, start) + value.slice(cursor), start);
        }
        return;
      }

      if (input && !key.meta && !key.tab) {
        insert(input.replace(/\r\n?/g, '\n').replace(/\t/g, '  '));
      }
    },
    { isActive: !hidden },
  );

  if (hidden) return null;

  const { rows, cursorRow } = layoutInput(value, cursor, columns - 7);
  const firstRow = Math.max(0, Math.min(cursorRow - maxInputRows + 1, rows.length - maxInputRows));
  const firstSuggestion = Math.max(
    0,
    Math.min(selectedIdx - Math.floor(maxSuggestions / 2), suggestions.length - maxSuggestions),
  );
  const visibleSuggestions = suggestions.slice(firstSuggestion, firstSuggestion + maxSuggestions);
  const labelWidth = Math.min(38, Math.max(0, ...suggestions.map((s) => s.label.length)));

  return (
    <Box flexDirection="column">
      {isTyping && visibleSuggestions.length > 0 && (
        <Box flexDirection="column" paddingX={1}>
          {visibleSuggestions.map((s, i) => {
            const isSelected = firstSuggestion + i === selectedIdx;
            return (
              <Text key={s.label} wrap="truncate-end">
                <Text color={theme.accent}>{isSelected ? '❯ ' : '  '}</Text>
                <Text bold={isSelected} color={isSelected ? theme.accent : undefined}>
                  {s.label.padEnd(labelWidth)}
                </Text>{' '}
                <Text dimColor>{s.description}</Text>
              </Text>
            );
          })}
        </Box>
      )}

      <Box
        borderStyle="round"
        borderColor={isRunning ? theme.warning : theme.accent}
        paddingX={1}
        width={columns}
      >
        {isRunning ? (
          <Text wrap="truncate-end">
            <Spinner color={theme.warning} /> {runningLabel}
            <Text dimColor> · Esc to stop</Text>
          </Text>
        ) : (
          <Box flexDirection="column">
            {rows.slice(firstRow, firstRow + maxInputRows).map((row, i) => {
              const index = firstRow + i;
              const at = index === cursorRow ? cursor - row.start : -1;
              return (
                <Text key={index} wrap="truncate-end">
                  <Text bold color={theme.accent}>
                    {index === 0 ? '❯ ' : '  '}
                  </Text>
                  {at < 0 ? row.text : row.text.slice(0, at)}
                  {at >= 0 && (
                    <Text inverse={cursorVisible} color={theme.accent}>
                      {row.text[at] ?? ' '}
                    </Text>
                  )}
                  {at >= 0 ? row.text.slice(at + 1) : ''}
                  {value ? '' : <Text dimColor>Describe a task or ask a question</Text>}
                </Text>
              );
            })}
          </Box>
        )}
      </Box>
    </Box>
  );
});

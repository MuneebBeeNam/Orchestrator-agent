import React, { useMemo, useRef } from 'react';
import { Box, Static, Text } from 'ink';
import type { FeedEntry } from '../../orchestrator/engine.js';
import { renderMarkdown } from '../markdown.js';
import { sanitize, wrapLine, type Line } from '../text.js';
import { useTheme, type Theme } from '../theme.js';
import { KeyHints } from './KeyHints.js';
import { Lines } from './Lines.js';
import { Spinner } from './Spinner.js';

const PREVIEW_ROWS = 6;

function getEntryStyle(kind: FeedEntry['kind'], theme: Theme): { color?: string; icon: string } {
  switch (kind) {
    case 'user':
      return { color: theme.accent, icon: '❯' };
    case 'planner':
      return { color: theme.planner, icon: '◆' };
    case 'implementer':
      return { color: theme.implementer, icon: '●' };
    case 'reviewer':
      return { color: theme.reviewer, icon: '◎' };
    case 'gate':
      return { color: theme.warning, icon: '⚑' };
    case 'error':
      return { color: theme.danger, icon: '✗' };
    case 'system':
      return { icon: '·' };
  }
}

function formatLocalTime(timestamp: string): string {
  return new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function renderBody(entry: FeedEntry, width: number, theme: Theme): Line[] {
  if (['planner', 'implementer', 'reviewer'].includes(entry.kind)) {
    return renderMarkdown(entry.text, width, theme);
  }
  const color = entry.kind === 'error' ? theme.danger : undefined;
  return sanitize(entry.text)
    .split('\n')
    .flatMap((text) => wrapLine([{ text, color, bold: entry.kind === 'user' }], width));
}

function FeedItem({
  entry,
  columns,
  maxRows,
}: {
  entry: FeedEntry;
  columns: number;
  /** Shows only the latest rows, for an entry that is still streaming. */
  maxRows?: number;
}): React.ReactElement {
  const theme = useTheme();
  const style = getEntryStyle(entry.kind, theme);
  const body = useMemo(
    () => renderBody(entry, columns - 4, theme),
    [columns, entry, entry.text, theme],
  );
  const time = formatLocalTime(entry.timestamp);

  if (entry.kind === 'user') {
    return (
      <Box flexDirection="column" marginBottom={1} paddingX={1}>
        <Text dimColor wrap="truncate-end">
          {'─'.repeat(Math.max(0, columns - 2))}
        </Text>
        <Box>
          <Text bold color={style.color}>
            {style.icon}{' '}
          </Text>
          <Lines lines={body} />
        </Box>
        <Text dimColor wrap="truncate-end">
          {'  '}
          {time}
          {entry.subtitle ? ` · ${entry.subtitle}` : ''}
        </Text>
      </Box>
    );
  }

  const tools = entry.tools.slice(entry.streaming ? -3 : -8);
  const hiddenTools = entry.tools.length - tools.length;
  const visible = entry.streaming
    ? body.slice(-(maxRows ?? body.length))
    : entry.preview
      ? body.slice(0, PREVIEW_ROWS)
      : body;
  const hiddenRows = body.length - visible.length;

  return (
    <Box
      flexDirection="column"
      width={columns}
      borderStyle="bold"
      borderRight={false}
      borderTop={false}
      borderBottom={false}
      borderLeftColor={style.color}
      borderDimColor={entry.kind === 'system'}
      paddingX={1}
      marginBottom={1}
    >
      <Text wrap="truncate-end">
        {entry.streaming ? (
          <Spinner color={style.color} />
        ) : (
          <Text color={style.color}>{style.icon}</Text>
        )}{' '}
        <Text bold color={style.color}>
          {entry.title}
        </Text>{' '}
        <Text dimColor>
          {time}
          {entry.subtitle ? ` · ${entry.subtitle}` : ''}
        </Text>
      </Text>

      {entry.thinking && (
        <Text dimColor italic wrap="truncate-end">
          {sanitize(entry.thinking)
            .replace(/\s+/g, ' ')
            .slice(-(columns - 6))}
        </Text>
      )}

      {!entry.streaming && hiddenTools > 0 && (
        <Text dimColor>
          … {hiddenTools} earlier {hiddenTools === 1 ? 'step' : 'steps'}
        </Text>
      )}
      {tools.map((t, i) => (
        <Text key={i} wrap="truncate-end">
          <Text color={t.ok === false ? theme.danger : t.ok ? theme.success : theme.warning}>
            {t.ok === false ? '✗' : t.ok ? '✓' : '▸'}
          </Text>
          <Text dimColor>
            {' '}
            {t.tool}
            {t.summary ? ` ${sanitize(t.summary).replace(/\s+/g, ' ')}` : ''}
          </Text>
        </Text>
      ))}

      {visible.length > 0 && (
        <Box flexDirection="column" marginTop={tools.length > 0 ? 1 : 0}>
          {entry.streaming && hiddenRows > 0 && (
            <Text dimColor>
              … {hiddenRows} earlier {hiddenRows === 1 ? 'row' : 'rows'}
            </Text>
          )}
          <Lines lines={visible} dim={entry.kind === 'system'} />
          {!entry.streaming && hiddenRows > 0 && (
            <Text dimColor>
              … {hiddenRows} more {hiddenRows === 1 ? 'row' : 'rows'} in the saved plan
            </Text>
          )}
        </Box>
      )}
    </Box>
  );
}

interface StaticFeedProps {
  entries: FeedEntry[];
  epoch: number;
  columns: number;
}

/**
 * Renders completed feed entries once into native terminal scrollback via Ink <Static>,
 * so typing or blinking cursors never re-render historical messages or clear the screen.
 *
 * <Static> prints only items beyond the number it has already seen, so its list must keep growing.
 * The engine keeps just its latest entries; passing those directly would hide every new message
 * once that limit is reached.
 */
export const StaticFeed = React.memo(function StaticFeed({
  entries,
  epoch,
  columns,
}: StaticFeedProps): React.ReactElement {
  const printed = useRef({ epoch, ids: new Set<string>(), items: [] as FeedEntry[] });
  if (printed.current.epoch !== epoch) {
    printed.current = { epoch, ids: new Set(), items: [] };
  }
  const { ids } = printed.current;
  const added = entries.filter((entry) => !ids.has(entry.id));
  if (added.length > 0) {
    for (const entry of added) ids.add(entry.id);
    printed.current.items = [...printed.current.items, ...added];
  }

  return (
    <Static key={epoch} items={printed.current.items}>
      {(entry) => <FeedItem key={entry.id} entry={entry} columns={columns} />}
    </Static>
  );
});

/** Rows an active card needs besides its text: title, thinking, tools, spacing and a notice. */
const ACTIVE_CARD_CHROME = 8;

export const ActiveStreamCard = React.memo(function ActiveStreamCard({
  entry,
  rows,
  columns,
}: {
  entry: FeedEntry | null;
  rows: number;
  columns: number;
}): React.ReactElement | null {
  if (!entry) return null;
  return (
    <FeedItem entry={entry} columns={columns} maxRows={Math.max(2, rows - ACTIVE_CARD_CHROME)} />
  );
});

/** Height of WelcomeHint, for the row budget. */
export const WELCOME_ROWS = 9;

const EXAMPLES: Array<[example: string, meaning: string]> = [
  ['Add a dark mode toggle', 'one model plans, you approve, another builds'],
  ['What does src/cli.ts do?', 'answered right away, nothing is changed'],
  ['Run the tests', 'done right away, without a plan'],
];

export const WelcomeHint = React.memo(function WelcomeHint({
  columns,
}: {
  columns: number;
}): React.ReactElement {
  const theme = useTheme();
  return (
    <Box flexDirection="column" paddingX={2} paddingY={1}>
      <Text bold color={theme.accent}>
        Plan with one AI, build with another.
      </Text>
      <Box flexDirection="column" marginY={1}>
        {EXAMPLES.map(([example, meaning]) => (
          <Text key={example} wrap="truncate-end">
            <Text color={theme.accent}>› </Text>
            {example.padEnd(28)}
            {columns >= 80 && <Text dimColor>{meaning}</Text>}
          </Text>
        ))}
      </Box>
      <KeyHints
        hints={[
          ['/', 'commands'],
          ['@', 'files'],
          ['Ctrl+J', 'new line'],
          ['/models', 'choose models'],
        ]}
      />
    </Box>
  );
});

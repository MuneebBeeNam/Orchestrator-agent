import React from 'react';
import { Box, Static, Text } from 'ink';
import type { FeedEntry } from '../../orchestrator/engine.js';
import { Spinner } from './Spinner.js';

function getEntryStyle(kind: FeedEntry['kind']): {
  accent: string;
  icon: string;
  dimBody?: boolean;
} {
  switch (kind) {
    case 'user':
      return { accent: 'cyan', icon: '❯' };
    case 'planner':
      return { accent: 'magenta', icon: '◆' };
    case 'implementer':
      return { accent: 'green', icon: '●' };
    case 'reviewer':
      return { accent: 'blue', icon: '◎' };
    case 'gate':
      return { accent: 'yellow', icon: '⚑' };
    case 'error':
      return { accent: 'red', icon: '✗' };
    case 'system':
    default:
      return { accent: 'gray', icon: '·', dimBody: true };
  }
}

function tailLines(text: string, maxLines: number): string {
  const lines = text.split(/\r?\n/);
  if (lines.length <= maxLines) return text;
  const hidden = lines.length - maxLines;
  return `… (${hidden} earlier lines)\n${lines.slice(-maxLines).join('\n')}`;
}

function FeedItem({
  entry,
  maxLines,
}: {
  entry: FeedEntry;
  maxLines?: number;
}): React.ReactElement {
  const style = getEntryStyle(entry.kind);
  const timeStr = entry.timestamp.slice(11, 19);

  if (entry.kind === 'user') {
    return (
      <Box flexDirection="column" marginBottom={1} paddingX={1} width="100%">
        <Box justifyContent="space-between" width="100%">
          <Box>
            <Text bold color="cyan">
              ❯{' '}
            </Text>
            <Text bold color="white">
              {entry.text}
            </Text>
          </Box>
          <Box marginLeft={2} flexShrink={0}>
            <Text dimColor>
              {entry.subtitle ? `${entry.subtitle} · ` : ''}
              {timeStr}
            </Text>
          </Box>
        </Box>
      </Box>
    );
  }

  const recentTools = entry.streaming ? entry.tools.slice(-3) : entry.tools.slice(-8);
  const displayText = entry.text ? (maxLines ? tailLines(entry.text, maxLines) : entry.text) : '';

  return (
    <Box
      flexDirection="column"
      width="100%"
      borderStyle="bold"
      borderLeft
      borderRight={false}
      borderTop={false}
      borderBottom={false}
      borderLeftColor={style.accent}
      paddingLeft={1}
      paddingRight={1}
      marginBottom={1}
    >
      <Box justifyContent="space-between" width="100%">
        <Box gap={1}>
          {entry.streaming ? (
            <Spinner color={style.accent} />
          ) : (
            <Text color={style.accent} bold>
              {style.icon}
            </Text>
          )}
          <Text bold color={style.accent}>
            {entry.title}
          </Text>
          {entry.subtitle && <Text dimColor>· {entry.subtitle}</Text>}
        </Box>
        <Box marginLeft={2} flexShrink={0}>
          <Text dimColor>{timeStr}</Text>
        </Box>
      </Box>

      {entry.thinking && (
        <Box marginTop={0} paddingLeft={2}>
          <Text dimColor italic>
            thinking: {entry.thinking.replace(/\s+/g, ' ').slice(0, 100)}
          </Text>
        </Box>
      )}

      {recentTools.length > 0 && (
        <Box flexDirection="column" marginTop={0} paddingLeft={2}>
          {recentTools.map((t, idx) => (
            <Text
              key={`${entry.id}-tool-${idx}`}
              color={t.ok === false ? 'red' : undefined}
              dimColor={t.ok !== false}
            >
              {t.ok === false ? '✗' : t.ok === true ? '✓' : '▸'} {t.tool}
              {t.summary ? `: ${t.summary}` : ''}
            </Text>
          ))}
        </Box>
      )}

      {displayText.length > 0 && (
        <Box marginTop={0} paddingLeft={2}>
          <Text color={entry.kind === 'error' ? 'red' : undefined} dimColor={style.dimBody}>
            {displayText}
          </Text>
        </Box>
      )}
    </Box>
  );
}

interface StaticFeedProps {
  entries: FeedEntry[];
  epoch: number;
}

/**
 * Renders completed feed entries once into native terminal scrollback via Ink <Static>,
 * so typing or blinking cursors never re-render historical messages or clear the screen.
 */
export const StaticFeed = React.memo(function StaticFeed({
  entries,
  epoch,
}: StaticFeedProps): React.ReactElement {
  return (
    <Static key={epoch} items={entries}>
      {(entry) => <FeedItem key={entry.id} entry={entry} />}
    </Static>
  );
});

interface ActiveStreamCardProps {
  entry: FeedEntry | null;
  maxLines: number;
}

export const ActiveStreamCard = React.memo(function ActiveStreamCard({
  entry,
  maxLines,
}: ActiveStreamCardProps): React.ReactElement | null {
  if (!entry) return null;
  return <FeedItem entry={entry} maxLines={Math.max(3, maxLines)} />;
});

export const WelcomeHint = React.memo(function WelcomeHint(): React.ReactElement {
  return (
    <Box flexDirection="column" paddingX={1} marginBottom={1}>
      <Text color="white">
        Ready. Questions &amp; quick git/CLI tasks run in 1 turn; coding tasks split{' '}
        <Text bold color="magenta">
          Planner
        </Text>{' '}
        →{' '}
        <Text bold color="green">
          Implementer
        </Text>{' '}
        across separate 5h quotas.
      </Text>
      <Text dimColor>/models · /effort · /compact · /plan · /direct · /ask · /usage · /help</Text>
    </Box>
  );
});

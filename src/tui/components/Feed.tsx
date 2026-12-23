import React from 'react';
import { Box, Text } from 'ink';
import type { FeedEntry } from '../../orchestrator/engine.js';
import { Spinner } from './Spinner.js';

interface FeedProps {
  entries: FeedEntry[];
}

function getStyle(kind: FeedEntry['kind']): { border: string; label: string } {
  switch (kind) {
    case 'user':
      return { border: 'white', label: 'white' };
    case 'planner':
      return { border: 'magenta', label: 'magenta' };
    case 'implementer':
      return { border: 'green', label: 'green' };
    case 'reviewer':
      return { border: 'blue', label: 'blue' };
    case 'gate':
      return { border: 'yellow', label: 'yellow' };
    case 'error':
      return { border: 'red', label: 'red' };
    case 'system':
    default:
      return { border: 'gray', label: 'gray' };
  }
}

function truncateLines(text: string, maxLines: number): string {
  const lines = text.split(/\r?\n/);
  if (lines.length <= maxLines) return text;
  const hidden = lines.length - maxLines;
  return `${lines.slice(-maxLines).join('\n')}\n… (${hidden} earlier lines clipped in view)`;
}

export function Feed({ entries }: FeedProps): React.ReactElement {
  if (entries.length === 0) {
    return (
      <Box flexDirection="column" paddingX={1} marginBottom={1}>
        <Text color="white">
          Ready to orchestrate. Enter a coding task below to have your{' '}
          <Text bold color="magenta">
            Planner
          </Text>{' '}
          design a plan and your{' '}
          <Text bold color="green">
            Implementer
          </Text>{' '}
          build it on a separate subscription.
        </Text>
        <Text dimColor>
          Slash commands: /models · /effort · /swap · /mode · /review · /usage · /connect · /help
        </Text>
      </Box>
    );
  }

  const visible = entries.slice(-10);

  return (
    <Box flexDirection="column" gap={1} marginBottom={1}>
      {visible.map((entry) => {
        const style = getStyle(entry.kind);
        const recentTools = entry.tools.slice(-5);
        const displayText = entry.text ? truncateLines(entry.text, entry.streaming ? 16 : 24) : '';

        return (
          <Box
            key={entry.id}
            flexDirection="column"
            borderStyle="single"
            borderColor={style.border}
            paddingX={1}
          >
            <Box justifyContent="space-between">
              <Box gap={1}>
                {entry.streaming && <Spinner color={style.label} />}
                <Text bold color={style.label}>
                  {entry.title}
                </Text>
                {entry.subtitle && <Text dimColor>({entry.subtitle})</Text>}
              </Box>
              <Text dimColor>{entry.timestamp.slice(11, 19)}</Text>
            </Box>

            {entry.thinking && (
              <Box marginTop={0}>
                <Text dimColor italic>
                  thinking: {entry.thinking.replace(/\s+/g, ' ').slice(0, 110)}
                </Text>
              </Box>
            )}

            {recentTools.length > 0 && (
              <Box flexDirection="column" marginTop={0}>
                {recentTools.map((t, idx) => (
                  <Text key={`${entry.id}-tool-${idx}`} dimColor>
                    {t.ok === false ? '✗' : t.ok === true ? '✓' : '▸'} {t.tool}
                    {t.summary ? `: ${t.summary}` : ''}
                  </Text>
                ))}
              </Box>
            )}

            {displayText.length > 0 && (
              <Box marginTop={0}>
                <Text>{displayText}</Text>
              </Box>
            )}
          </Box>
        );
      })}
    </Box>
  );
}

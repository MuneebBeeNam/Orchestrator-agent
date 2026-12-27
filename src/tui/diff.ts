import { sanitize, wrapLine, type Line } from './text.js';
import type { Theme } from './theme.js';

export interface DiffFile {
  name: string;
  added: number;
  removed: number;
  /** Row where this file starts in the rendered output. */
  row: number;
}

export interface RenderedDiff {
  lines: Line[];
  files: DiffFile[];
}

interface ParsedFile {
  name: string;
  note?: string;
  added: number;
  removed: number;
  body: Array<{ kind: '+' | '-' | ' ' | '@' | '!'; text: string; number?: number }>;
}

function parseDiff(diff: string): ParsedFile[] {
  const files: ParsedFile[] = [];
  let current: ParsedFile | undefined;
  let inHunk = false;
  let oldNumber = 0;
  let newNumber = 0;

  for (const raw of sanitize(diff).split('\n')) {
    if (raw.startsWith('diff --git ')) {
      const name = raw.match(/ "?b\/(.+?)"?$/)?.[1] ?? raw.slice('diff --git '.length);
      current = { name, added: 0, removed: 0, body: [] };
      files.push(current);
      inHunk = false;
      continue;
    }
    if (!current) continue; // The --stat summary before the first file.

    const hunk = raw.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/);
    if (hunk) {
      inHunk = true;
      oldNumber = Number(hunk[1]);
      newNumber = Number(hunk[2]);
      current.body.push({ kind: '@', text: hunk[3]!.trim() });
    } else if (!inHunk) {
      if (raw.startsWith('new file')) current.note = 'new';
      else if (raw.startsWith('deleted file')) current.note = 'deleted';
      else if (raw.startsWith('rename from ')) current.note = `renamed from ${raw.slice(12)}`;
      else if (raw.startsWith('Binary files')) {
        current.body.push({ kind: '!', text: 'Binary file' });
      }
    } else if (raw.startsWith('+')) {
      current.added += 1;
      current.body.push({ kind: '+', text: raw.slice(1), number: newNumber++ });
    } else if (raw.startsWith('-')) {
      current.removed += 1;
      current.body.push({ kind: '-', text: raw.slice(1), number: oldNumber++ });
    } else if (raw.startsWith(' ')) {
      oldNumber += 1;
      current.body.push({ kind: ' ', text: raw.slice(1), number: newNumber++ });
    } else if (raw.startsWith('\\')) {
      current.body.push({ kind: '!', text: 'No newline at end of file' });
    }
  }
  return files;
}

export function renderDiff(diff: string, width: number, theme: Theme): RenderedDiff {
  const lines: Line[] = [];
  const files: DiffFile[] = [];
  const hang: Line = [{ text: '       ' }];

  for (const file of parseDiff(diff)) {
    if (lines.length > 0) lines.push([]);
    files.push({
      name: file.name,
      added: file.added,
      removed: file.removed,
      row: lines.length,
    });
    lines.push(
      ...wrapLine(
        [
          { text: file.name, bold: true, color: theme.accent },
          ...(file.note ? [{ text: ` (${file.note})`, dim: true }] : []),
          { text: ` +${file.added}`, color: theme.success },
          { text: ` -${file.removed}`, color: theme.danger },
        ],
        width,
      ),
    );
    file.body.forEach((entry, index) => {
      if (entry.kind === '@') {
        if (index > 0 || entry.text) lines.push([{ text: `     ⋯ ${entry.text}`, dim: true }]);
        return;
      }
      if (entry.kind === '!') {
        lines.push([{ text: `       ${entry.text}`, dim: true }]);
        return;
      }
      const color =
        entry.kind === '+' ? theme.success : entry.kind === '-' ? theme.danger : undefined;
      lines.push(
        ...wrapLine(
          [
            { text: `${String(entry.number).padStart(4)} `, dim: true },
            { text: `${entry.kind} ${entry.text}`, color },
          ],
          width,
          { hard: true, hang },
        ),
      );
    });
  }
  return { lines, files };
}

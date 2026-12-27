import { SLASH_COMMANDS } from './commands.js';

export interface Suggestion {
  label: string;
  description?: string;
  /** Text that replaces the token when the suggestion is accepted. */
  insert: string;
  /** Pressing Enter runs the command right away instead of waiting for arguments. */
  runs?: boolean;
}

export interface CompletionTarget {
  kind: 'command' | 'file';
  query: string;
  start: number;
}

/** Finds the `/command` or `@file` being typed at the cursor. */
export function findCompletionTarget(value: string, cursor: number): CompletionTarget | null {
  const before = value.slice(0, cursor);
  const command = before.match(/^\s*(\/\S*)$/);
  if (command) {
    return { kind: 'command', query: command[1]!, start: cursor - command[1]!.length };
  }
  const file = before.match(/(?:^|\s)@(\S*)$/);
  if (file) return { kind: 'file', query: file[1]!, start: cursor - file[1]!.length - 1 };
  return null;
}

function isSubsequence(query: string, text: string): boolean {
  let i = 0;
  for (const char of text) if (char === query[i]) i += 1;
  return i === query.length;
}

/** Ranks file names above folders, and exact pieces above loose matches. */
export function searchFiles(files: string[], query: string, limit: number): string[] {
  const q = query.toLowerCase().replace(/\\/g, '/');
  const scored: Array<{ file: string; score: number }> = [];
  for (const file of files) {
    const lower = file.toLowerCase();
    const name = lower.slice(lower.lastIndexOf('/') + 1);
    const score = name.startsWith(q)
      ? 0
      : name.includes(q)
        ? 1
        : lower.includes(q)
          ? 2
          : isSubsequence(q, lower)
            ? 3
            : -1;
    if (score >= 0) scored.push({ file, score });
  }
  return scored
    .sort(
      (a, b) => a.score - b.score || a.file.length - b.file.length || a.file.localeCompare(b.file),
    )
    .slice(0, limit)
    .map((s) => s.file);
}

export function getSuggestions(target: CompletionTarget | null, files: string[]): Suggestion[] {
  if (!target) return [];
  if (target.kind === 'command') {
    const query = target.query.toLowerCase();
    return SLASH_COMMANDS.filter((c) => c.name.startsWith(query)).map((c) => ({
      label: c.usage,
      description: c.description,
      insert: `${c.name} `,
      runs: !c.needsArgs,
    }));
  }
  // Nothing is left to complete, so Enter should send the prompt.
  if (files.includes(target.query)) return [];
  return searchFiles(files, target.query, 50).map((file) => ({
    label: file,
    insert: `@${file} `,
  }));
}

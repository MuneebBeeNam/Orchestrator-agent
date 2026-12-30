import { describe, expect, it } from 'vitest';
import { findCompletionTarget, getSuggestions, searchFiles } from '../../src/tui/completion.js';
import { renderDiff } from '../../src/tui/diff.js';
import { getNotification } from '../../src/tui/hooks/useNotifications.js';
import { renderMarkdown } from '../../src/tui/markdown.js';
import { getStages } from '../../src/tui/pipeline.js';
import {
  layoutInput,
  moveCursorByRow,
  lineWidth,
  sanitize,
  wrapLine,
  type Line,
} from '../../src/tui/text.js';
import { THEMES } from '../../src/tui/theme.js';

const theme = THEMES.dark;
const plain = (lines: Line[]): string[] => lines.map((l) => l.map((s) => s.text).join(''));
const markdown = (text: string, width = 60): string[] => plain(renderMarkdown(text, width, theme));

describe('text', () => {
  it('wraps at spaces, breaks long words, and counts wide characters', () => {
    expect(plain(wrapLine([{ text: 'one two three' }], 8))).toEqual(['one two ', 'three']);
    expect(plain(wrapLine([{ text: 'abcdefghij' }], 4))).toEqual(['abcd', 'efgh', 'ij']);
    expect(plain(wrapLine([{ text: '日本語日本' }], 4))).toEqual(['日本', '語日', '本']);
    expect(plain(wrapLine([], 10))).toEqual(['']);
  });

  it('removes escape sequences that could take over the terminal', () => {
    expect(sanitize('\x1b[31mred\x1b[0m \x1b]0;title\x07ok\r\n\tx\x00')).toBe('red ok\n  x');
  });

  it('lays out input rows and finds the cursor', () => {
    expect(layoutInput('ab\ncd', 5, 10)).toEqual({
      rows: [
        { text: 'ab', start: 0 },
        { text: 'cd', start: 3 },
      ],
      cursorRow: 1,
    });
    expect(layoutInput('abcdef', 4, 4)).toMatchObject({ rows: [{}, { start: 4 }], cursorRow: 1 });
    expect(layoutInput('', 0, 10)).toEqual({ rows: [{ text: '', start: 0 }], cursorRow: 0 });
  });
});

describe('moveCursorByRow', () => {
  it('moves through wrapped rows and line breaks, and stops at the edges', () => {
    // Rows of width 5: "abcde", "fghij", "kl", "xyz"
    const value = 'abcdefghijkl\nxyz';
    const move = (cursor: number, delta: 1 | -1) => moveCursorByRow(value, cursor, 5, delta);
    expect(move(2, 1)).toBe(7);
    expect(move(7, -1)).toBe(2);
    expect(move(9, 1)).toBe(12);
    expect(move(12, 1)).toBe(15);
    expect(move(2, -1)).toBeNull();
    expect(move(14, 1)).toBeNull();
  });

  it('never skips a row at a wrap, and keeps the column with wide characters', () => {
    // The end of "abc" plus one would already be the next row.
    expect(moveCursorByRow('abcd\nwxyz', 9, 4, -1)).toBe(4);
    expect(moveCursorByRow('abcdefgh', 8, 4, -1)).toBe(3);
    expect(moveCursorByRow('日本\nabcd', 5, 8, -1)).toBe(1);
    // Never lands inside an emoji, which takes two code units.
    expect(moveCursorByRow('😀😀\nabcd', 6, 8, -1)).toBe(0);
    expect(moveCursorByRow('😀😀\nabcd', 7, 8, -1)).toBe(2);
  });
});

describe('renderMarkdown', () => {
  it('formats headings, lists, checkboxes, links and inline styles', () => {
    expect(
      markdown(
        '# Title\n\n\n- **bold** and `code`\n  1. nested\n- [x] done\n- [ ] open\n[docs](https://a.b)',
      ),
    ).toEqual([
      'Title',
      '',
      '• bold and code',
      '  1. nested',
      '☑ done',
      '☐ open',
      'docs (https://a.b)',
    ]);
  });

  it('leaves identifiers, globs and arithmetic alone', () => {
    const text = 'Use snake_case_name, __dirname, *.ts and 2 * 3 * 4';
    expect(markdown(text)).toEqual([text]);
  });

  it('shows code as written, including Markdown inside it', () => {
    expect(markdown('```js\nconst a = "**x**"; // hi\n# no heading\n```\nafter')).toEqual([
      '  const a = "**x**"; // hi',
      '  # no heading',
      'after',
    ]);
    // A fence that is still streaming has no end yet.
    expect(markdown('```\n- item')).toEqual(['  - item']);
  });

  it('fits tables and every other row into the width', () => {
    const table = [
      '| Name | Meaning |',
      '| --- | :-: |',
      '| `a|b` | short |',
      '| second | a much longer explanation that has to wrap somewhere |',
      '| missing |',
    ].join('\n');
    const lines = renderMarkdown(table, 40, theme);
    expect(plain(lines)[0]).toContain('│');
    expect(Math.max(...lines.map(lineWidth))).toBeLessThanOrEqual(40);

    const mixed = `${'word '.repeat(40)}\n> ${'quote '.repeat(20)}\n\`\`\`\n${'x'.repeat(99)}\n\`\`\``;
    for (const width of [20, 33, 80]) {
      for (const line of renderMarkdown(mixed, width, theme)) {
        expect(lineWidth(line)).toBeLessThanOrEqual(width);
      }
    }
  });
});

describe('renderDiff', () => {
  const diff = [
    ' a.sql | 3 +-',
    'diff --git a/a.sql b/a.sql',
    'index 1..2 100644',
    '--- a/a.sql',
    '+++ b/a.sql',
    '@@ -1,3 +1,3 @@ section',
    ' keep',
    '--- old comment',
    '+++ plus',
    ' end',
    'diff --git a/new file.txt b/new file.txt',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/new file.txt',
    '@@ -0,0 +1 @@',
    '+hello',
    '\\ No newline at end of file',
    'diff --git a/x.png b/x.png',
    'Binary files a/x.png and b/x.png differ',
  ].join('\n');

  it('counts changes per file, even when content looks like a header', () => {
    const { files, lines } = renderDiff(diff, 60, theme);
    expect(files.map((f) => [f.name, f.added, f.removed])).toEqual([
      ['a.sql', 1, 1],
      ['new file.txt', 1, 0],
      ['x.png', 0, 0],
    ]);
    const text = plain(lines);
    expect(text).toContain('   2 - -- old comment');
    expect(text).toContain('   2 + ++ plus');
    expect(text).toContain('   3   end');
    for (const file of files) expect(text[file.row]).toContain(file.name);
  });

  it('handles an empty diff', () => {
    expect(renderDiff('', 60, theme)).toEqual({ lines: [], files: [] });
  });
});

describe('completion', () => {
  it('finds the token at the cursor', () => {
    expect(findCompletionTarget('/mo', 3)).toMatchObject({ kind: 'command', query: '/mo' });
    expect(findCompletionTarget('/mode auto', 10)).toBeNull();
    expect(findCompletionTarget('fix @src/a now', 10)).toEqual({
      kind: 'file',
      query: 'src/a',
      start: 4,
    });
    expect(findCompletionTarget('mail me@example.com', 19)).toBeNull();
  });

  it('ranks file names above folders', () => {
    const files = ['app/index.ts', 'src/App.tsx', 'docs/map.md', 'src/a/p/p.ts'];
    expect(searchFiles(files, 'app', 9)).toEqual(['src/App.tsx', 'app/index.ts', 'src/a/p/p.ts']);
    expect(searchFiles(files, 'src\\app', 9)[0]).toBe('src/App.tsx');
  });

  it('runs a command on Enter only when it needs no arguments', () => {
    const [plan] = getSuggestions({ kind: 'command', query: '/plan', start: 0 }, []);
    const [usage] = getSuggestions({ kind: 'command', query: '/us', start: 0 }, []);
    expect(plan).toMatchObject({ insert: '/plan ', runs: false });
    expect(usage).toMatchObject({ insert: '/usage ', runs: true });
    expect(getSuggestions({ kind: 'file', query: 'a.ts', start: 0 }, ['a.ts', 'a.tsx'])).toEqual(
      [],
    );
  });
});

describe('getStages', () => {
  type Input = Parameters<typeof getStages>[0];
  const stages = (input: Partial<Input>): string =>
    getStages({
      phase: 'idle',
      step: null,
      activeRouting: { route: 'orchestrate', complexity: 'low', reason: '', forced: false },
      activePlan: null,
      config: { mode: 'gated', reviewPass: true },
      ...input,
    })
      .map((s) => `${s.label}:${s.state}`)
      .join(' ');
  const plan = { status: 'implemented' } as Input['activePlan'];

  it.each<[Partial<Input>, string]>([
    [{ activeRouting: null }, 'Plan:idle Approve:idle Build:idle Review:idle'],
    [{ phase: 'planning', step: 'planning' }, 'Plan:active Approve:idle Build:idle Review:idle'],
    [{ phase: 'awaiting_approval' }, 'Plan:done Approve:active Build:idle Review:idle'],
    [
      { phase: 'rate_limited', step: 'implementing' },
      'Plan:done Approve:done Build:stopped Review:idle',
    ],
    [{ phase: 'implementing', step: 'fixing' }, 'Plan:done Approve:done Build:active Review:idle'],
    [{ phase: 'needs_attention' }, 'Plan:done Approve:done Build:done Review:stopped'],
    [
      { phase: 'completed', activePlan: plan, config: { mode: 'auto', reviewPass: false } },
      'Plan:done Build:done',
    ],
    [{ phase: 'completed', config: { mode: 'plan-only', reviewPass: true } }, 'Plan:done'],
  ])('%j', (input, expected) => {
    expect(stages(input)).toBe(expected);
  });
});

describe('getNotification', () => {
  it('only notifies about longer runs that ended or need input', () => {
    expect(getNotification('completed', 60_000)).toBe('Task finished');
    expect(getNotification('awaiting_approval', 60_000)).toContain('plan');
    expect(getNotification('completed', 2_000)).toBeNull();
    expect(getNotification('cancelled', 60_000)).toBeNull();
  });
});

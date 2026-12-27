import { lineWidth, sanitize, wrapLine, type Line, type Segment } from './text.js';
import type { Theme } from './theme.js';

const INLINE_RE =
  /(`+)(.+?)\1|\*\*(.+?)\*\*|(?<!\w)__(.+?)__(?!\w)|\*(\S(?:.*?\S)?)\*|(?<!\w)_(\S(?:.*?\S)?)_(?!\w)|\[([^\]]+)\]\(([^)\s]+)\)/g;

export function parseInline(text: string, theme: Theme, style: Omit<Segment, 'text'> = {}): Line {
  const line: Line = [];
  let end = 0;
  for (const match of text.matchAll(INLINE_RE)) {
    if (match.index > end) line.push({ ...style, text: text.slice(end, match.index) });
    end = match.index + match[0].length;
    const [, , code, bold, boldAlt, italic, italicAlt, label, url] = match;
    if (code !== undefined) {
      line.push({ ...style, color: theme.accent, text: code.trim() || code });
    } else if (bold !== undefined || boldAlt !== undefined) {
      line.push(...parseInline(bold ?? boldAlt!, theme, { ...style, bold: true }));
    } else if (italic !== undefined || italicAlt !== undefined) {
      line.push(...parseInline(italic ?? italicAlt!, theme, { ...style, italic: true }));
    } else if (label !== undefined && url !== undefined) {
      line.push({ ...style, underline: true, text: label.replace(/`/g, '') });
      if (/^https?:/.test(url) && url !== label) line.push({ dim: true, text: ` (${url})` });
    }
  }
  if (end < text.length) line.push({ ...style, text: text.slice(end) });
  return line;
}

const CODE_RE =
  /(\/\/.*$|(?:^|(?<=\s))#(?![0-9a-fA-F]{3,8}\b).*$|\/\*.*?\*\/)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|\b(abstract|as|async|await|break|case|catch|class|const|continue|def|default|do|elif|else|enum|except|export|extends|false|finally|fn|for|from|func|function|if|impl|implements|import|in|interface|is|let|match|new|nil|None|not|null|of|or|and|package|private|protected|public|pub|raise|return|self|static|struct|super|switch|this|throw|true|True|False|try|type|undefined|use|var|void|while|with|yield)\b/g;

export function highlightCode(code: string, language: string, theme: Theme): Line {
  if (language === 'diff') {
    const color = code.startsWith('+')
      ? theme.success
      : code.startsWith('-')
        ? theme.danger
        : undefined;
    return [{ text: code, color }];
  }
  if (['', 'text', 'txt', 'md', 'markdown'].includes(language)) return [{ text: code }];

  const line: Line = [];
  let end = 0;
  for (const match of code.matchAll(CODE_RE)) {
    if (match.index > end) line.push({ text: code.slice(end, match.index) });
    end = match.index + match[0].length;
    const [text, comment, string] = match;
    if (comment !== undefined) line.push({ text, dim: true });
    else line.push({ text, color: string !== undefined ? theme.success : theme.planner });
  }
  if (end < code.length) line.push({ text: code.slice(end) });
  return line;
}

const splitRow = (row: string): string[] =>
  row
    .trim()
    .replace(/^\||\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replace(/\\\|/g, '|'));

function renderTable(rows: string[], width: number, theme: Theme): Line[] {
  const header = splitRow(rows[0]!);
  const count = header.length;
  const cells = [header, ...rows.slice(2).map(splitRow)].map((row, rowIndex) =>
    Array.from({ length: count }, (_, i) =>
      parseInline(row[i] ?? '', theme, rowIndex === 0 ? { bold: true } : {}),
    ),
  );

  const gap = 3;
  const widths = header.map((_, i) => Math.max(1, ...cells.map((row) => lineWidth(row[i]!))));
  const available = Math.max(count * 4, width - gap * (count - 1));
  // Take columns from the widest one until the table fits; its cells then wrap.
  while (widths.reduce((a, b) => a + b, 0) > available) {
    widths[widths.indexOf(Math.max(...widths))]! -= 1;
  }

  const lines: Line[] = [];
  cells.forEach((row, rowIndex) => {
    const wrapped = row.map((cell, i) => wrapLine(cell, widths[i]!));
    const height = Math.max(...wrapped.map((cell) => cell.length));
    for (let y = 0; y < height; y++) {
      lines.push(
        wrapped.flatMap((cell, i) => {
          const part = cell[y] ?? [];
          if (i === count - 1) return part;
          const padding = ' '.repeat(Math.max(0, widths[i]! - lineWidth(part)) + 1);
          return [...part, { text: padding }, { text: '│', dim: true }, { text: ' ' }];
        }),
      );
    }
    if (rowIndex === 0) {
      lines.push([{ text: widths.map((w) => '─'.repeat(w)).join('─┼─'), dim: true }]);
    }
  });
  return lines;
}

/** Renders Markdown into styled rows that each fit within `width` columns. */
export function renderMarkdown(source: string, width: number, theme: Theme): Line[] {
  const input = sanitize(source).split('\n');
  const output: Line[] = [];
  let fence: { marker: string; language: string } | null = null;

  for (let i = 0; i < input.length; i++) {
    const raw = input[i]!;

    const fenceMatch = raw.match(/^\s*(`{3,}|~{3,})\s*([\w+#-]*)/);
    if (fence) {
      if (fenceMatch && !fenceMatch[2] && fenceMatch[1]!.startsWith(fence.marker)) {
        fence = null;
      } else {
        const code = [{ text: '  ' }, ...highlightCode(raw, fence.language, theme)];
        output.push(...wrapLine(code, width, { hard: true, hang: [{ text: '    ' }] }));
      }
      continue;
    }
    if (fenceMatch) {
      fence = { marker: fenceMatch[1]!, language: fenceMatch[2]!.toLowerCase() };
      continue;
    }

    if (!raw.trim()) {
      if (output.length > 0 && output[output.length - 1]!.length > 0) output.push([]);
      continue;
    }

    if (/^\s*\|/.test(raw) && /^\s*\|?[\s:|-]*-[\s:|-]*$/.test(input[i + 1] ?? '')) {
      let last = i + 1;
      while (/^\s*\|/.test(input[last + 1] ?? '')) last += 1;
      output.push(...renderTable(input.slice(i, last + 1), width, theme));
      i = last;
      continue;
    }

    const heading = raw.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*$/);
    if (heading) {
      const style = { bold: true, color: theme.accent, underline: heading[1]!.length === 1 };
      output.push(...wrapLine(parseInline(heading[2]!, theme, style), width));
      continue;
    }

    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(raw)) {
      output.push([{ text: '─'.repeat(Math.min(40, width)), dim: true }]);
      continue;
    }

    const quote = raw.match(/^\s*>\s?(.*)$/);
    if (quote) {
      const bar: Line = [{ text: '▎ ', dim: true }];
      output.push(
        ...wrapLine([...bar, ...parseInline(quote[1]!, theme, { italic: true })], width, {
          hang: bar,
        }),
      );
      continue;
    }

    const item = raw.match(/^(\s*)([-*+]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/);
    if (item) {
      const [, indent, marker, check, content] = item;
      const bullet = check ? (check === ' ' ? '☐' : '☑') : /\d/.test(marker!) ? marker! : '•';
      const prefix = `${indent}${bullet} `;
      output.push(
        ...wrapLine(
          [{ text: prefix, color: theme.accent }, ...parseInline(content!, theme)],
          width,
          { hang: [{ text: ' '.repeat(prefix.length) }] },
        ),
      );
      continue;
    }

    const indent = raw.match(/^\s*/)![0];
    output.push(
      ...wrapLine([{ text: indent }, ...parseInline(raw.trim(), theme)], width, {
        hang: [{ text: indent }],
      }),
    );
  }

  while (output.length > 0 && output[output.length - 1]!.length === 0) output.pop();
  return output;
}

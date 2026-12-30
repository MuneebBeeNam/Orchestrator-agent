import stringWidth from 'string-width';

export interface Segment {
  text: string;
  color?: string;
  bold?: boolean;
  italic?: boolean;
  dim?: boolean;
  underline?: boolean;
}

/** One terminal row, or a logical line before wrapping. */
export type Line = Segment[];

export function textWidth(text: string): number {
  return /^[\x20-\x7e]*$/.test(text) ? text.length : stringWidth(text);
}

export function lineWidth(line: Line): number {
  return line.reduce((sum, segment) => sum + textWidth(segment.text), 0);
}

/** Removes escape sequences and control characters that would corrupt the screen. */
export function sanitize(text: string): string {
  return (
    text
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?|[@-_])/g, '')
      .replace(/\r\n?/g, '\n')
      .replace(/\t/g, '  ')
      // eslint-disable-next-line no-control-regex
      .replace(/[\x00-\x09\x0b-\x1f\x7f]/g, '')
  );
}

export interface WrapOptions {
  /** Prefix for continuation rows, such as the indent below a list bullet. */
  hang?: Line;
  /** Break anywhere, as for code, instead of at spaces. */
  hard?: boolean;
}

/** Wraps a line into rows of at most `width` columns, keeping the styles. */
export function wrapLine(line: Line, width: number, options: WrapOptions = {}): Line[] {
  const hang = options.hang ?? [];
  const hangWidth = lineWidth(hang);
  const max = Math.max(width, hangWidth + 2);
  const rows: Line[] = [];
  let row: Line = [];
  let used = 0;

  const nextRow = (): void => {
    rows.push(row);
    row = [...hang];
    used = hangWidth;
  };
  const push = (style: Segment, text: string, size: number): void => {
    const last = row[row.length - 1];
    if (last && isSameStyle(last, style)) row[row.length - 1] = { ...last, text: last.text + text };
    else row.push({ ...style, text });
    used += size;
  };

  for (const segment of line) {
    const words = options.hard ? [segment.text] : segment.text.split(/(?<=\s)(?=\S)|(?<=\S)(?=\s)/);
    for (const word of words) {
      const size = textWidth(word);
      if (used + size <= max) {
        push(segment, word, size);
      } else if (!options.hard && /^\s+$/.test(word)) {
        nextRow();
      } else if (!options.hard && size <= max - hangWidth) {
        nextRow();
        push(segment, word, size);
      } else {
        for (const char of word) {
          const charSize = textWidth(char);
          if (used + charSize > max) nextRow();
          push(segment, char, charSize);
        }
      }
    }
  }
  rows.push(row);
  return rows;
}

function isSameStyle(a: Segment, b: Segment): boolean {
  return (
    a.color === b.color &&
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.dim === b.dim &&
    a.underline === b.underline
  );
}

export interface InputLayout {
  /** Text of each visual row and its offset in the value. */
  rows: Array<{ text: string; start: number }>;
  cursorRow: number;
}

/** Lays out editable text in rows of `width` columns; the cursor may sit after the last char. */
export function layoutInput(value: string, cursor: number, width: number): InputLayout {
  const max = Math.max(4, width);
  const rows: InputLayout['rows'] = [];
  let start = 0;
  for (const line of value.split('\n')) {
    let text = '';
    let used = 0;
    let rowStart = start;
    for (const char of line) {
      const size = textWidth(char);
      if (used + size > max) {
        rows.push({ text, start: rowStart });
        rowStart += text.length;
        text = '';
        used = 0;
      }
      text += char;
      used += size;
    }
    rows.push({ text, start: rowStart });
    start += line.length + 1;
  }

  let cursorRow = 0;
  rows.forEach((row, index) => {
    if (row.start <= cursor) cursorRow = index;
  });
  return { rows, cursorRow };
}

/**
 * The cursor position one visual row up or down, in about the same column. Returns null when there
 * is no such row.
 */
export function moveCursorByRow(
  value: string,
  cursor: number,
  width: number,
  delta: 1 | -1,
): number | null {
  const { rows, cursorRow } = layoutInput(value, cursor, width);
  const current = rows[cursorRow]!;
  const target = rows[cursorRow + delta];
  if (!target) return null;

  const column = textWidth(value.slice(current.start, cursor));
  const chars = [...target.text];
  // The end of a wrapped row is the start of the next one, so stop at its last character.
  const isWrapped = rows[cursorRow + delta + 1]?.start === target.start + target.text.length;
  if (isWrapped) chars.pop();

  let offset = 0;
  let used = 0;
  for (const char of chars) {
    used += textWidth(char);
    if (used > column) break;
    offset += char.length;
  }
  return target.start + offset;
}

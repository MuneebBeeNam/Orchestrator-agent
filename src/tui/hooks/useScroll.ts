import { useState } from 'react';
import type { Key } from 'ink';

export interface Scroll {
  offset: number;
  scrollTo: (row: number) => void;
  /** Handles a scrolling key and reports whether it was one. */
  handleKey: (input: string, key: Key) => boolean;
}

export function useScroll(total: number, height: number): Scroll {
  const [position, setPosition] = useState(0);
  const max = Math.max(0, total - height);
  const offset = Math.min(position, max);
  const scrollTo = (row: number): void => setPosition(Math.max(0, Math.min(max, row)));

  return {
    offset,
    scrollTo,
    handleKey(input, key) {
      if (key.upArrow || input === 'k') scrollTo(offset - 1);
      else if (key.downArrow || input === 'j') scrollTo(offset + 1);
      else if (key.pageUp) scrollTo(offset - height + 1);
      else if (key.pageDown || input === ' ') scrollTo(offset + height - 1);
      else if (input === 'g') scrollTo(0);
      else if (input === 'G') scrollTo(max);
      else return false;
      return true;
    },
  };
}

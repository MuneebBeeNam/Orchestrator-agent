import { useCallback, useLayoutEffect, useRef } from 'react';
import { useInput, type Key } from 'ink';

type KeyHandler = (input: string, key: Key) => void;

/**
 * `useInput` without its gap between keys. Ink swaps handlers in a delayed effect, so a key that
 * arrives right after another one would reach the old handler, with the old state, and be lost.
 *
 * The swap waits for a microtask because every active handler receives the same key: the others
 * must not see what the first one changed, or Esc could close a panel and also stop the run.
 */
export function useKeys(handler: KeyHandler, { isActive = true } = {}): void {
  const latest = useRef<KeyHandler | null>(null);

  useLayoutEffect(() => {
    queueMicrotask(() => {
      latest.current = isActive ? handler : null;
    });
  });
  useLayoutEffect(
    () => () => {
      queueMicrotask(() => {
        latest.current = null;
      });
    },
    [],
  );

  const stableHandler = useCallback<KeyHandler>((input, key) => latest.current?.(input, key), []);
  useInput(stableHandler, { isActive });
}

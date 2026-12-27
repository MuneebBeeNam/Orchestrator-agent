import { useEffect, useRef } from 'react';
import { useStdout } from 'ink';
import type { OrchestrationPhase } from '../../types.js';

/** Shorter runs finish while the user is still watching. */
const MIN_RUN_MS = 10_000;

const MESSAGES: Partial<Record<OrchestrationPhase, string>> = {
  awaiting_approval: 'Your plan is ready to review',
  completed: 'Task finished',
  needs_attention: 'The review needs your attention',
  failed: 'Task failed',
  rate_limited: 'A provider reached its limit',
};

export function getNotification(phase: OrchestrationPhase, elapsedMs: number): string | null {
  return elapsedMs >= MIN_RUN_MS ? (MESSAGES[phase] ?? null) : null;
}

/** Rings the bell, and shows a desktop notification in terminals that support OSC 9. */
export function useNotifications(
  phase: OrchestrationPhase,
  isRunning: boolean,
  enabled: boolean,
): void {
  const { stdout } = useStdout();
  const startedAt = useRef<number | null>(null);

  useEffect(() => {
    if (isRunning) {
      startedAt.current ??= Date.now();
      return;
    }
    // Between two agent turns nothing runs for a moment, but the task has not ended.
    if (startedAt.current === null || ['planning', 'implementing', 'reviewing'].includes(phase)) {
      return;
    }
    const message = getNotification(phase, Date.now() - startedAt.current);
    startedAt.current = null;
    if (message && enabled) stdout.write(`\x1b]9;orch: ${message}\x07\x07`);
  }, [enabled, isRunning, phase, stdout]);
}

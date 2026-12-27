import fs from 'node:fs/promises';
import spawn from 'cross-spawn';
import type { NormalizedEvent, ProviderRunRequest, ProviderRunResult } from '../types.js';
import { detectRateLimit } from './rateLimit.js';
import { createInitialParserState, type ProviderAdapter } from './types.js';

export interface ExecCaptureOptions {
  cwd?: string;
  timeoutMs?: number;
  stdin?: string;
  /** Extra environment variables for this child process only. */
  env?: Record<string, string>;
}

export interface ExecCaptureResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface JsonRpcRequestStep {
  id: number;
  method: string;
  params?: Record<string, unknown>;
  precedingNotification?: { method: string; params?: Record<string, unknown> };
}

export interface JsonRpcExchangeOptions {
  cwd?: string;
  timeoutMs?: number;
  requests: JsonRpcRequestStep[];
}

export interface JsonRpcExchangeResult {
  responses: Map<number, Record<string, unknown>>;
  stderr: string;
  timedOut: boolean;
}

export function killProcessTree(pid: number): void {
  if (pid <= 0) return;

  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    killer.unref();
    return;
  }

  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    // Process may already have exited.
  }

  setTimeout(() => {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Ignore if already dead.
    }
  }, 1500).unref();
}

export async function execCapture(
  command: string,
  args: string[],
  options: ExecCaptureOptions = {},
): Promise<ExecCaptureResult> {
  const timeoutMs = options.timeoutMs ?? 8000;

  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ? { ...process.env, ...options.env } : process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const finish = (exitCode: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ exitCode, stdout, stderr, timedOut });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid) {
        killProcessTree(child.pid);
      }
      finish(null);
    }, timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err: Error) => {
      stderr += err.message;
      finish(null);
    });

    child.on('close', (code: number | null) => {
      finish(code);
    });

    if (options.stdin !== undefined) {
      child.stdin?.write(options.stdin, 'utf8');
    }
    child.stdin?.end();
  });
}

/** Runs a command attached to the user's terminal (installers, official login flows, editors). */
export async function runInteractive(command: string, args: string[]): Promise<number | null> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: 'inherit' });
    child.on('close', (code: number | null) => resolve(code));
    child.on('error', () => resolve(null));
  });
}

export async function execJsonRpc(
  command: string,
  args: string[],
  options: JsonRpcExchangeOptions,
): Promise<JsonRpcExchangeResult> {
  const timeoutMs = options.timeoutMs ?? 6000;
  const responses = new Map<number, Record<string, unknown>>();
  if (options.requests.length === 0) {
    return { responses, stderr: '', timedOut: false };
  }

  return new Promise((resolve) => {
    let stdoutBuffer = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let stepIdx = 0;

    const child = spawn(command, args, {
      cwd: options.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const sendJsonLine = (payload: Record<string, unknown>): void => {
      try {
        if (!child.stdin?.destroyed) {
          child.stdin?.write(`${JSON.stringify(payload)}\n`, 'utf8');
        }
      } catch {
        // Ignore write errors if subprocess exited early.
      }
    };

    const sendStep = (step: JsonRpcRequestStep): void => {
      if (step.precedingNotification) {
        sendJsonLine({
          jsonrpc: '2.0',
          method: step.precedingNotification.method,
          ...(step.precedingNotification.params
            ? { params: step.precedingNotification.params }
            : {}),
        });
      }
      sendJsonLine({
        jsonrpc: '2.0',
        id: step.id,
        method: step.method,
        params: step.params ?? {},
      });
    };

    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.stdin?.end();
      } catch {
        // Ignore close errors.
      }
      if (child.pid) {
        killProcessTree(child.pid);
      }
      resolve({ responses, stderr, timedOut });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      finish();
    }, timeoutMs);

    child.stdin?.on('error', () => {
      // Prevent unhandled EPIPE if CLI closes stdin before reading all messages.
    });

    const handleLine = (rawLine: string): void => {
      const clean = rawLine.replace(/\r$/, '').trim();
      if (!clean) return;
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(clean) as Record<string, unknown>;
      } catch {
        return;
      }

      const currentStep = options.requests[stepIdx];
      if (!currentStep || typeof parsed.id !== 'number' || parsed.id !== currentStep.id) {
        return;
      }

      responses.set(currentStep.id, parsed);
      if (parsed.error !== undefined) {
        finish();
        return;
      }

      stepIdx += 1;
      const nextStep = options.requests[stepIdx];
      if (nextStep) {
        sendStep(nextStep);
      } else {
        finish();
      }
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBuffer += chunk.toString('utf8');
      let newlineIdx = stdoutBuffer.indexOf('\n');
      while (newlineIdx !== -1 && !settled) {
        const line = stdoutBuffer.slice(0, newlineIdx);
        stdoutBuffer = stdoutBuffer.slice(newlineIdx + 1);
        handleLine(line);
        newlineIdx = stdoutBuffer.indexOf('\n');
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err: Error) => {
      stderr += err.message;
      finish();
    });

    child.on('close', () => {
      if (!settled && stdoutBuffer.trim().length > 0) {
        handleLine(stdoutBuffer);
        stdoutBuffer = '';
      }
      finish();
    });

    sendStep(options.requests[0]!);
  });
}

export async function findBinary(binaryName: string): Promise<string | null> {
  const locator = process.platform === 'win32' ? 'where' : 'which';
  const result = await execCapture(locator, [binaryName], { timeoutMs: 4000 });
  if (result.exitCode !== 0) {
    return null;
  }
  const firstLine = result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return firstLine ?? null;
}

export async function runStreamingCommand(
  adapter: ProviderAdapter,
  req: ProviderRunRequest,
  onEvent: (event: NormalizedEvent) => void,
  signal?: AbortSignal,
): Promise<ProviderRunResult> {
  const startedAt = Date.now();
  const built = adapter.buildCommand(req);
  const state = createInitialParserState();

  let stdoutBuffer = '';
  let stderr = '';
  let exitCode: number | null = null;
  let spawnError: string | undefined;

  const processLine = (rawLine: string): void => {
    const cleanLine = rawLine.replace(/\r$/, '');
    if (!cleanLine.trim()) return;
    const events = adapter.parseEventLine(cleanLine, state);
    for (const event of events) {
      onEvent(event);
    }
  };

  try {
    await new Promise<void>((resolve) => {
      const child = spawn(built.command, built.args, {
        cwd: req.cwd,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });

      const onAbort = (): void => {
        if (child.pid) {
          killProcessTree(child.pid);
        }
      };

      if (signal) {
        if (signal.aborted) {
          onAbort();
        } else {
          signal.addEventListener('abort', onAbort, { once: true });
        }
      }

      child.stdout?.on('data', (chunk: Buffer) => {
        stdoutBuffer += chunk.toString('utf8');
        let newlineIdx = stdoutBuffer.indexOf('\n');
        while (newlineIdx !== -1) {
          const line = stdoutBuffer.slice(0, newlineIdx);
          stdoutBuffer = stdoutBuffer.slice(newlineIdx + 1);
          processLine(line);
          newlineIdx = stdoutBuffer.indexOf('\n');
        }
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });

      child.on('error', (err: Error) => {
        spawnError = err.message;
        signal?.removeEventListener('abort', onAbort);
        resolve();
      });

      child.on('close', (code: number | null) => {
        exitCode = code;
        signal?.removeEventListener('abort', onAbort);
        if (stdoutBuffer.trim().length > 0) {
          processLine(stdoutBuffer);
          stdoutBuffer = '';
        }
        resolve();
      });

      if (built.stdin !== undefined) {
        child.stdin?.write(built.stdin, 'utf8');
      }
      child.stdin?.end();
    });

    if (built.outputFile && state.accumulatedText.trim().length === 0) {
      try {
        const fromFile = await fs.readFile(built.outputFile, 'utf8');
        if (fromFile.trim().length > 0) {
          state.accumulatedText = fromFile.trim();
        }
      } catch {
        // Ignore if CLI exited before writing outputFile.
      }
    }
  } finally {
    if (built.outputFile) {
      await fs.rm(built.outputFile, { force: true }).catch(() => undefined);
    }
  }

  const combinedDiagnostics = [state.lastError, stderr, spawnError].filter(Boolean).join('\n');
  if (!state.rateLimited && combinedDiagnostics) {
    const rl = detectRateLimit(combinedDiagnostics);
    if (rl.isRateLimited) {
      state.rateLimited = true;
      state.retryAfterText = rl.retryAfterText;
      onEvent({
        type: 'rate_limited',
        provider: adapter.id,
        message: combinedDiagnostics.trim(),
        retryAfterText: rl.retryAfterText,
      });
    }
  }

  const errorMessage =
    spawnError ??
    state.lastError ??
    (exitCode !== null && exitCode !== 0 && !signal?.aborted
      ? stderr.trim() || `${adapter.binaryName} exited with code ${exitCode}`
      : undefined);

  if (errorMessage && !state.rateLimited && !signal?.aborted) {
    onEvent({ type: 'error', provider: adapter.id, message: errorMessage });
  }

  return {
    provider: adapter.id,
    model: req.model,
    effort: req.effort,
    role: req.role,
    text: state.accumulatedText.trim(),
    sessionId: state.sessionId,
    usage:
      state.usage.inputTokens !== undefined ||
      state.usage.outputTokens !== undefined ||
      state.usage.costUsd !== undefined
        ? state.usage
        : undefined,
    durationMs: Date.now() - startedAt,
    rateLimited: state.rateLimited,
    retryAfterText: state.retryAfterText,
    exitCode,
    error: signal?.aborted ? 'Cancelled by user' : errorMessage,
  };
}

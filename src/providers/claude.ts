import type {
  CustomModelEntry,
  EffortLevel,
  ModelDescriptor,
  NormalizedEvent,
  ProviderRunRequest,
  ProviderRunResult,
  ProviderStatus,
  QuotaInfo,
} from '../types.js';
import { getBuiltinModelsForProvider, mergeCustomModels } from './catalog.js';
import { execCapture, findBinary, runStreamingCommand } from './process.js';
import { detectRateLimit } from './rateLimit.js';
import type { BuiltCommand, ProviderAdapter, StreamParserState } from './types.js';

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function epochToIso(raw: unknown): string | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return undefined;
  const ms = raw > 1e12 ? raw : raw * 1000;
  return new Date(ms).toISOString();
}

export function parseClaudeUsageJson(stdout: string, nowMs = Date.now()): QuotaInfo | null {
  const jsonStart = stdout.indexOf('{');
  if (jsonStart === -1) return null;

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(stdout.slice(jsonStart)) as Record<string, unknown>;
  } catch {
    return null;
  }

  if (parsed.is_error === true || typeof parsed.result !== 'string') {
    return null;
  }

  const text = parsed.result;
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const sessionLine = lines.find((l) => /^current\s+session\s*:/i.test(l));
  if (!sessionLine) return null;

  let fiveHourUsedPercent: number | undefined;
  let fiveHourRemainingPercent: number | undefined;
  const usedMatch = sessionLine.match(/(\d+(?:\.\d+)?)%\s*used/i);
  const leftMatch = sessionLine.match(/(\d+(?:\.\d+)?)%\s*(?:left|remaining)/i);
  if (usedMatch?.[1]) {
    fiveHourUsedPercent = clampPercent(Number(usedMatch[1]));
    fiveHourRemainingPercent = 100 - fiveHourUsedPercent;
  } else if (leftMatch?.[1]) {
    fiveHourRemainingPercent = clampPercent(Number(leftMatch[1]));
    fiveHourUsedPercent = 100 - fiveHourRemainingPercent;
  }

  if (fiveHourRemainingPercent === undefined) return null;

  let fiveHourResetsAt: string | undefined;
  const elapsedMatch = sessionLine.match(/((?:(\d+)\s*h)?\s*(?:(\d+)\s*m)?|<\s*1\s*m)\s+of\s+5h/i);
  if (elapsedMatch) {
    let elapsedMins = 0;
    if (/<\s*1\s*m/i.test(elapsedMatch[1]!)) {
      elapsedMins = 0;
    } else {
      const hrs = elapsedMatch[2] ? Number(elapsedMatch[2]) : 0;
      const mins = elapsedMatch[3] ? Number(elapsedMatch[3]) : 0;
      elapsedMins = hrs * 60 + mins;
    }
    const remainingMins = Math.max(0, 300 - elapsedMins);
    fiveHourResetsAt = new Date(nowMs + remainingMins * 60_000).toISOString();
  } else {
    const resetsInMatch = sessionLine.match(/resets\s+in\s+(?:(\d+)\s*h)?\s*(?:(\d+)\s*m)?/i);
    if (resetsInMatch && (resetsInMatch[1] || resetsInMatch[2])) {
      const hrs = resetsInMatch[1] ? Number(resetsInMatch[1]) : 0;
      const mins = resetsInMatch[2] ? Number(resetsInMatch[2]) : 0;
      fiveHourResetsAt = new Date(nowMs + (hrs * 60 + mins) * 60_000).toISOString();
    }
  }

  const labelMatch = sessionLine.match(/resets\s+([^(\n]+?)(?:\s*\([^)]+\))?$/i);
  const fiveHourResetLabel = labelMatch?.[1]?.trim() || undefined;

  let weeklyRemainingPercent: number | undefined;
  const weekLine = lines.find((l) => /^current\s+week/i.test(l));
  if (weekLine) {
    const wUsed = weekLine.match(/(\d+(?:\.\d+)?)%\s*used/i);
    const wLeft = weekLine.match(/(\d+(?:\.\d+)?)%\s*(?:left|remaining)/i);
    if (wUsed?.[1]) {
      weeklyRemainingPercent = 100 - clampPercent(Number(wUsed[1]));
    } else if (wLeft?.[1]) {
      weeklyRemainingPercent = clampPercent(Number(wLeft[1]));
    }
  }

  const fiveHourRemaining = `5h: ${fiveHourRemainingPercent}% left`;
  const weeklyRemaining =
    weeklyRemainingPercent !== undefined ? `Weekly: ${weeklyRemainingPercent}% left` : undefined;
  const summary = [fiveHourRemaining, weeklyRemaining].filter(Boolean).join(' | ');

  return {
    provider: 'claude',
    summary,
    fiveHourRemainingPercent,
    fiveHourUsedPercent,
    fiveHourResetsAt,
    fiveHourResetLabel,
    weeklyRemainingPercent,
    fiveHourRemaining,
    weeklyRemaining,
    raw: text.trim(),
    fetchedAt: new Date(nowMs).toISOString(),
  };
}

export function parseClaudeRateLimitEvent(parsed: Record<string, unknown>): QuotaInfo | null {
  if (parsed.type !== 'rate_limit_event') return null;
  const info =
    parsed.rate_limit_info && typeof parsed.rate_limit_info === 'object'
      ? (parsed.rate_limit_info as Record<string, unknown>)
      : undefined;
  if (!info) return null;

  const unified =
    info.unifiedWindows && typeof info.unifiedWindows === 'object'
      ? (info.unifiedWindows as Record<string, unknown>)
      : undefined;
  const fiveHourWin =
    unified?.five_hour && typeof unified.five_hour === 'object'
      ? (unified.five_hour as Record<string, unknown>)
      : info.rateLimitType === 'five_hour' || info.rate_limit_type === 'five_hour'
        ? info
        : undefined;
  const sevenDayWin =
    unified?.seven_day && typeof unified.seven_day === 'object'
      ? (unified.seven_day as Record<string, unknown>)
      : undefined;

  const readUsed = (win?: Record<string, unknown>): number | undefined => {
    if (!win) return undefined;
    if (typeof win.utilization === 'number' && Number.isFinite(win.utilization)) {
      const pct = win.utilization <= 1 ? win.utilization * 100 : win.utilization;
      return clampPercent(pct);
    }
    if (typeof win.used_percentage === 'number' && Number.isFinite(win.used_percentage)) {
      return clampPercent(win.used_percentage);
    }
    return undefined;
  };

  const fiveHourUsedPercent = readUsed(fiveHourWin);
  const fiveHourRemainingPercent =
    fiveHourUsedPercent !== undefined ? 100 - fiveHourUsedPercent : undefined;
  const fiveHourResetsAt = fiveHourWin
    ? epochToIso(fiveHourWin.resetsAt ?? fiveHourWin.resets_at)
    : undefined;

  const weeklyUsed = readUsed(sevenDayWin);
  const weeklyRemainingPercent = weeklyUsed !== undefined ? 100 - weeklyUsed : undefined;
  const weeklyResetsAt = sevenDayWin
    ? epochToIso(sevenDayWin.resetsAt ?? sevenDayWin.resets_at)
    : undefined;

  if (fiveHourRemainingPercent === undefined && weeklyRemainingPercent === undefined) {
    return null;
  }

  const fiveHourRemaining =
    fiveHourRemainingPercent !== undefined ? `5h: ${fiveHourRemainingPercent}% left` : undefined;
  const weeklyRemaining =
    weeklyRemainingPercent !== undefined ? `Weekly: ${weeklyRemainingPercent}% left` : undefined;

  return {
    provider: 'claude',
    summary: [fiveHourRemaining, weeklyRemaining].filter(Boolean).join(' | '),
    fiveHourRemainingPercent,
    fiveHourUsedPercent,
    fiveHourResetsAt,
    weeklyRemainingPercent,
    weeklyResetsAt,
    fiveHourRemaining,
    weeklyRemaining,
    fetchedAt: new Date().toISOString(),
  };
}

function mapClaudeEffort(effort: EffortLevel): string {
  return effort === 'none' ? 'low' : effort;
}

function summarizeToolInput(input: unknown): string {
  if (!input || typeof input !== 'object') return '';
  const obj = input as Record<string, unknown>;
  for (const key of ['file_path', 'path', 'command', 'pattern', 'query', 'description']) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim().slice(0, 80);
    }
  }
  return '';
}

export class ClaudeAdapter implements ProviderAdapter {
  readonly id = 'claude' as const;
  readonly displayName = 'Claude Pro';
  readonly binaryName = 'claude';
  readonly loginCommand = 'claude auth login';
  readonly installHint = 'npm install -g @anthropic-ai/claude-code';

  async detect(): Promise<ProviderStatus> {
    const binaryPath = await findBinary(this.binaryName);
    if (!binaryPath) {
      return {
        id: this.id,
        displayName: this.displayName,
        binaryName: this.binaryName,
        installed: false,
        authenticated: false,
        loginCommand: this.loginCommand,
        installHint: this.installHint,
      };
    }

    const [versionRes, authRes, quotaRes] = await Promise.all([
      execCapture(this.binaryName, ['--version'], { timeoutMs: 5000 }),
      execCapture(this.binaryName, ['auth', 'status'], { timeoutMs: 6000 }),
      this.getUsage().catch(() => null),
    ]);

    const version = versionRes.stdout.trim().split(/\r?\n/)[0] || undefined;
    const authText = `${authRes.stdout}\n${authRes.stderr}`.trim();
    const lower = authText.toLowerCase();

    let authenticated = false;
    let authDetail: string | undefined;

    if (authRes.exitCode === 0) {
      if (lower.includes('"loggedin":true') || lower.includes('"logged_in":true')) {
        authenticated = true;
      } else if (lower.includes('"loggedin":false') || lower.includes('not logged in')) {
        authenticated = false;
      } else if (
        lower.includes('logged in') ||
        lower.includes('authenticated') ||
        authText.length > 0
      ) {
        authenticated = !lower.includes('unauthenticated') && !lower.includes('not authenticated');
      }

      try {
        const parsed = JSON.parse(authRes.stdout) as Record<string, unknown>;
        if (typeof parsed.loggedIn === 'boolean') {
          authenticated = parsed.loggedIn;
        }
        const plan =
          typeof parsed.subscriptionType === 'string'
            ? parsed.subscriptionType
            : typeof parsed.authMethod === 'string'
              ? parsed.authMethod
              : undefined;
        authDetail = plan ? `Signed in (${plan})` : authenticated ? 'Signed in' : 'Not signed in';
      } catch {
        authDetail = authenticated ? 'Signed in' : 'Not signed in';
      }
    } else {
      authDetail = lower.includes('access is denied')
        ? 'Auth check blocked in current sandbox'
        : 'Not signed in';
    }

    return {
      id: this.id,
      displayName: this.displayName,
      binaryName: this.binaryName,
      installed: true,
      binaryPath,
      version,
      authenticated,
      authDetail,
      quota: authenticated ? quotaRes : null,
      loginCommand: this.loginCommand,
      installHint: this.installHint,
    };
  }

  async listModels(customModels?: CustomModelEntry[]): Promise<ModelDescriptor[]> {
    return mergeCustomModels(getBuiltinModelsForProvider(this.id), this.id, customModels);
  }

  async getUsage(): Promise<QuotaInfo | null> {
    const res = await execCapture(
      this.binaryName,
      ['-p', '--output-format', 'json', '--no-session-persistence', '--permission-mode', 'plan'],
      { stdin: '/usage\n', timeoutMs: 8000 },
    );
    if (res.exitCode !== 0) return null;
    return parseClaudeUsageJson(res.stdout);
  }

  buildCommand(req: ProviderRunRequest): BuiltCommand {
    const args: string[] = [
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--model',
      req.model,
      '--effort',
      mapClaudeEffort(req.effort),
    ];

    if (req.role === 'planner' || req.role === 'reviewer') {
      args.push('--permission-mode', 'plan');
    } else {
      // Claude's auto mode keeps its own safety checks, so it serves both other policies.
      args.push(
        '--permission-mode',
        req.permissionPolicy === 'edits-only' ? 'acceptEdits' : 'auto',
      );
    }

    if (req.sessionId) {
      args.push('--resume', req.sessionId);
    }

    if (req.systemPrompt && req.systemPrompt.trim().length > 0) {
      args.push('--append-system-prompt', req.systemPrompt.trim());
    }

    return {
      command: this.binaryName,
      args,
      stdin: req.prompt,
    };
  }

  parseEventLine(line: string, state: StreamParserState): NormalizedEvent[] {
    const events: NormalizedEvent[] = [];
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return events;
    }

    const type = parsed.type;
    if (typeof parsed.session_id === 'string' && parsed.session_id !== state.sessionId) {
      state.sessionId = parsed.session_id;
      events.push({ type: 'session_init', provider: this.id, sessionId: parsed.session_id });
    }

    if (type === 'rate_limit_event') {
      const quota = parseClaudeRateLimitEvent(parsed);
      if (quota) {
        events.push({ type: 'quota_update', provider: this.id, quota });
      }
      return events;
    }

    if (type === 'stream_event' && parsed.event && typeof parsed.event === 'object') {
      const inner = parsed.event as Record<string, unknown>;
      if (inner.type === 'content_block_delta' && inner.delta && typeof inner.delta === 'object') {
        const delta = inner.delta as Record<string, unknown>;
        if (
          delta.type === 'text_delta' &&
          typeof delta.text === 'string' &&
          delta.text.length > 0
        ) {
          let emitText = delta.text;
          if (state.needsParagraphBreak) {
            state.needsParagraphBreak = false;
            if (
              state.accumulatedText.length > 0 &&
              !state.accumulatedText.endsWith('\n') &&
              !/^\s/.test(emitText)
            ) {
              emitText = `\n\n${emitText}`;
            }
          }
          state.accumulatedText += emitText;
          events.push({ type: 'text_delta', provider: this.id, text: emitText });
        } else if (
          delta.type === 'thinking_delta' &&
          typeof delta.thinking === 'string' &&
          delta.thinking.length > 0
        ) {
          events.push({ type: 'thinking', provider: this.id, text: delta.thinking });
        }
      }
      return events;
    }

    if (type === 'assistant' && parsed.message && typeof parsed.message === 'object') {
      const msg = parsed.message as Record<string, unknown>;
      const content = Array.isArray(msg.content) ? msg.content : [];
      for (const block of content) {
        if (!block || typeof block !== 'object') continue;
        const b = block as Record<string, unknown>;
        if (b.type === 'tool_use' && typeof b.name === 'string') {
          if (state.accumulatedText.length > 0) {
            state.needsParagraphBreak = true;
          }
          events.push({
            type: 'tool_use',
            provider: this.id,
            tool: b.name,
            summary: summarizeToolInput(b.input),
          });
        } else if (
          b.type === 'text' &&
          typeof b.text === 'string' &&
          b.text.length > 0 &&
          state.accumulatedText.length === 0
        ) {
          state.accumulatedText += b.text;
          events.push({ type: 'text_delta', provider: this.id, text: b.text });
        }
      }
      return events;
    }

    if (type === 'user' && parsed.message && typeof parsed.message === 'object') {
      const msg = parsed.message as Record<string, unknown>;
      const content = Array.isArray(msg.content) ? msg.content : [];
      for (const block of content) {
        if (!block || typeof block !== 'object') continue;
        const b = block as Record<string, unknown>;
        if (b.type === 'tool_result') {
          events.push({
            type: 'tool_result',
            provider: this.id,
            tool: typeof b.tool_use_id === 'string' ? b.tool_use_id : 'tool',
            ok: b.is_error !== true,
            summary: typeof b.content === 'string' ? b.content.slice(0, 80) : '',
          });
        }
      }
      return events;
    }

    if (type === 'result') {
      if (parsed.usage && typeof parsed.usage === 'object') {
        const u = parsed.usage as Record<string, unknown>;
        if (typeof u.input_tokens === 'number') state.usage.inputTokens = u.input_tokens;
        if (typeof u.output_tokens === 'number') state.usage.outputTokens = u.output_tokens;
      }
      if (typeof parsed.total_cost_usd === 'number') {
        state.usage.costUsd = parsed.total_cost_usd;
      }
      if (
        state.usage.inputTokens !== undefined ||
        state.usage.outputTokens !== undefined ||
        state.usage.costUsd !== undefined
      ) {
        events.push({ type: 'usage', provider: this.id, usage: { ...state.usage } });
      }

      const resultText = typeof parsed.result === 'string' ? parsed.result : '';
      const isError = parsed.is_error === true || parsed.subtype === 'error_during_execution';
      if (isError) {
        const msg = resultText || 'Claude CLI reported an execution error';
        state.lastError = msg;
        const rl = detectRateLimit(msg);
        if (rl.isRateLimited) {
          state.rateLimited = true;
          state.retryAfterText = rl.retryAfterText;
          events.push({
            type: 'rate_limited',
            provider: this.id,
            message: msg,
            retryAfterText: rl.retryAfterText,
          });
        } else {
          events.push({ type: 'error', provider: this.id, message: msg });
        }
      } else {
        if (resultText && state.accumulatedText.length === 0) {
          state.accumulatedText = resultText;
          events.push({ type: 'text_delta', provider: this.id, text: resultText });
        }
        events.push({ type: 'done', provider: this.id, finalText: state.accumulatedText });
      }
    }

    return events;
  }

  run(
    req: ProviderRunRequest,
    onEvent: (event: NormalizedEvent) => void,
    signal?: AbortSignal,
  ): Promise<ProviderRunResult> {
    return runStreamingCommand(this, req, onEvent, signal);
  }
}

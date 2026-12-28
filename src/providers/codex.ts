import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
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
import { execCapture, execJsonRpc, findBinary, runStreamingCommand } from './process.js';
import { detectRateLimit } from './rateLimit.js';
import type { BuiltCommand, ProviderAdapter, StreamParserState } from './types.js';

const SUPPORTED_CODEX_EFFORTS = new Set<EffortLevel>([
  'none',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]);

export function parseCodexModelsJson(stdout: string): ModelDescriptor[] {
  const jsonStart = stdout.indexOf('{');
  if (jsonStart === -1) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.slice(jsonStart)) as unknown;
  } catch {
    return [];
  }

  if (!parsed || typeof parsed !== 'object') return [];
  const rawModels = (parsed as Record<string, unknown>).models;
  if (!Array.isArray(rawModels)) return [];

  interface RawCodexModel {
    slug?: unknown;
    display_name?: unknown;
    description?: unknown;
    visibility?: unknown;
    priority?: unknown;
    default_reasoning_level?: unknown;
    supported_reasoning_levels?: unknown;
  }

  const typed = rawModels.filter((m): m is RawCodexModel => Boolean(m && typeof m === 'object'));
  const hasVisibleList = typed.some((m) => m.visibility === 'list');
  const filtered = hasVisibleList ? typed.filter((m) => m.visibility === 'list') : typed;

  filtered.sort((a, b) => {
    const pa = typeof a.priority === 'number' ? a.priority : 999;
    const pb = typeof b.priority === 'number' ? b.priority : 999;
    return pa - pb;
  });

  const results: ModelDescriptor[] = [];
  const seen = new Set<string>();

  for (const m of filtered) {
    const slug = typeof m.slug === 'string' ? m.slug.trim() : '';
    if (!slug || seen.has(slug.toLowerCase())) continue;
    seen.add(slug.toLowerCase());

    const label =
      typeof m.display_name === 'string' && m.display_name.trim().length > 0
        ? m.display_name.trim()
        : slug;
    const description =
      typeof m.description === 'string' && m.description.trim().length > 0
        ? m.description.trim()
        : 'Discovered from local codex CLI';

    const rawLevels = Array.isArray(m.supported_reasoning_levels)
      ? m.supported_reasoning_levels
      : [];
    const efforts: EffortLevel[] = [];
    for (const lvl of rawLevels) {
      const eff =
        lvl && typeof lvl === 'object'
          ? (lvl as Record<string, unknown>).effort
          : typeof lvl === 'string'
            ? lvl
            : undefined;
      if (
        typeof eff === 'string' &&
        SUPPORTED_CODEX_EFFORTS.has(eff as EffortLevel) &&
        !efforts.includes(eff as EffortLevel)
      ) {
        efforts.push(eff as EffortLevel);
      }
    }
    const supportedEfforts: EffortLevel[] =
      efforts.length > 0 ? efforts : ['low', 'medium', 'high', 'xhigh'];

    const defRaw =
      typeof m.default_reasoning_level === 'string' ? m.default_reasoning_level : undefined;
    const defaultEffort: EffortLevel =
      defRaw && supportedEfforts.includes(defRaw as EffortLevel)
        ? (defRaw as EffortLevel)
        : (supportedEfforts[Math.min(1, supportedEfforts.length - 1)] ?? 'medium');

    const lower = slug.toLowerCase();
    const prio = typeof m.priority === 'number' ? m.priority : 99;
    const tier: ModelDescriptor['tier'] =
      prio <= 2 || lower.includes('astra') || lower === 'o3'
        ? 'flagship'
        : lower.includes('luna') || /\bmini\b/.test(lower)
          ? 'fast'
          : 'balanced';

    results.push({
      provider: 'codex',
      id: slug,
      label,
      description,
      tier,
      supportedEfforts,
      defaultEffort,
      source: 'discovered',
    });
  }

  return results;
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function epochToIso(raw: unknown): string | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return undefined;
  const ms = raw > 1e12 ? raw : raw * 1000;
  return new Date(ms).toISOString();
}

const WEEK_MINS = 7 * 24 * 60;

export function parseCodexRateLimitsResult(result: unknown, nowMs = Date.now()): QuotaInfo | null {
  if (!result || typeof result !== 'object') return null;
  const obj = result as Record<string, unknown>;

  const byLimitId =
    obj.rateLimitsByLimitId && typeof obj.rateLimitsByLimitId === 'object'
      ? (obj.rateLimitsByLimitId as Record<string, unknown>)
      : undefined;

  const container =
    (obj.rateLimits && typeof obj.rateLimits === 'object'
      ? (obj.rateLimits as Record<string, unknown>)
      : undefined) ??
    (byLimitId?.codex && typeof byLimitId.codex === 'object'
      ? (byLimitId.codex as Record<string, unknown>)
      : undefined) ??
    obj;

  interface CodexWindow {
    usedPercent?: unknown;
    used_percent?: unknown;
    windowDurationMins?: unknown;
    window_minutes?: unknown;
    resetsAt?: unknown;
    resets_at?: unknown;
  }

  const primary =
    container.primary && typeof container.primary === 'object'
      ? (container.primary as CodexWindow)
      : undefined;
  const secondary =
    container.secondary && typeof container.secondary === 'object'
      ? (container.secondary as CodexWindow)
      : undefined;

  const windows = [primary, secondary].filter((w): w is CodexWindow => Boolean(w));
  if (windows.length === 0) return null;

  const getWindowMins = (w: CodexWindow): number | undefined => {
    const val = w.windowDurationMins ?? w.window_minutes;
    return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
  };
  const getUsedPct = (w: CodexWindow): number | undefined => {
    const val = w.usedPercent ?? w.used_percent;
    return typeof val === 'number' && Number.isFinite(val) ? clampPercent(val) : undefined;
  };

  const fiveHourWindow =
    windows.find((w) => {
      const mins = getWindowMins(w);
      return mins !== undefined && mins >= 240 && mins <= 360;
    }) ??
    (primary && (getWindowMins(primary) === undefined || getWindowMins(primary)! <= 360)
      ? primary
      : undefined);

  const weeklyWindow =
    windows.find((w) => {
      const mins = getWindowMins(w);
      return mins !== undefined && mins >= 6000;
    }) ?? (secondary && secondary !== fiveHourWindow ? secondary : undefined);

  const fiveHourUsedPercent = fiveHourWindow ? getUsedPct(fiveHourWindow) : undefined;
  const fiveHourRemainingPercent =
    fiveHourUsedPercent !== undefined ? 100 - fiveHourUsedPercent : undefined;
  const fiveHourResetsAt = fiveHourWindow
    ? epochToIso(fiveHourWindow.resetsAt ?? fiveHourWindow.resets_at)
    : undefined;

  const weeklyUsedPercent = weeklyWindow ? getUsedPct(weeklyWindow) : undefined;
  const weeklyRemainingPercent =
    weeklyUsedPercent !== undefined ? 100 - weeklyUsedPercent : undefined;
  const weeklyResetsAt = weeklyWindow
    ? epochToIso(weeklyWindow.resetsAt ?? weeklyWindow.resets_at)
    : undefined;

  // Some plans have a 30-day limit instead of a weekly one.
  const isMonthly =
    weeklyWindow !== undefined &&
    ((getWindowMins(weeklyWindow) ?? 0) > 2 * WEEK_MINS ||
      (weeklyResetsAt !== undefined &&
        Date.parse(weeklyResetsAt) - nowMs > 1.1 * WEEK_MINS * 60_000));

  if (fiveHourRemainingPercent === undefined && weeklyRemainingPercent === undefined) {
    return null;
  }

  const fiveHourRemaining =
    fiveHourRemainingPercent !== undefined ? `5h: ${fiveHourRemainingPercent}% left` : undefined;
  const weeklyRemaining =
    weeklyRemainingPercent !== undefined
      ? `${isMonthly ? 'Monthly' : 'Weekly'}: ${weeklyRemainingPercent}% left`
      : undefined;
  const summary = [fiveHourRemaining, weeklyRemaining].filter(Boolean).join(' | ');

  return {
    provider: 'codex',
    summary,
    fiveHourRemainingPercent,
    fiveHourUsedPercent,
    fiveHourResetsAt,
    weeklyRemainingPercent,
    weeklyResetsAt,
    ...(isMonthly ? { longWindow: 'month' as const } : {}),
    fiveHourRemaining,
    weeklyRemaining,
    fetchedAt: new Date().toISOString(),
  };
}

function mapCodexEffort(effort: EffortLevel): string {
  if (effort === 'none') return 'low';
  if (effort === 'max') return 'xhigh';
  return effort;
}

function buildCombinedPrompt(req: ProviderRunRequest): string {
  if (req.systemPrompt && req.systemPrompt.trim().length > 0) {
    return `<instructions>\n${req.systemPrompt.trim()}\n</instructions>\n\n${req.prompt}`;
  }
  return req.prompt;
}

/**
 * Codex remembers a session's sandbox, so these flags are passed on every turn, including resumed
 * ones. `--approve-for-me` already implies the workspace-write sandbox and rejects `-s`.
 */
function buildSandboxArgs(req: ProviderRunRequest): string[] {
  if (req.role === 'planner' || req.role === 'reviewer') return ['-s', 'read-only'];
  if (req.permissionPolicy === 'full-access') return ['--dangerously-bypass-approvals-and-sandbox'];
  if (req.permissionPolicy === 'edits-only') return ['-s', 'workspace-write'];
  return ['--approve-for-me'];
}

export class CodexAdapter implements ProviderAdapter {
  readonly id = 'codex' as const;
  readonly displayName = 'OpenAI Codex';
  readonly binaryName = 'codex';
  readonly loginCommand = 'codex login';
  readonly installHint = 'npm install -g @openai/codex';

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
      execCapture(this.binaryName, ['login', 'status'], { timeoutMs: 6000 }),
      this.getUsage().catch(() => null),
    ]);

    const versionLine = versionRes.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0 && !l.startsWith('WARNING:'));

    const authCombined = `${authRes.stdout}\n${authRes.stderr}`
      .split(/\r?\n/)
      .filter((l) => !l.trim().startsWith('WARNING:'))
      .join('\n')
      .trim();
    const lower = authCombined.toLowerCase();

    const authenticated =
      authRes.exitCode === 0 &&
      !lower.includes('not logged in') &&
      !lower.includes('logged out') &&
      (lower.includes('logged in') || lower.includes('chatgpt') || lower.includes('api key'));

    const authDetail = authenticated
      ? authCombined.split(/\r?\n/)[0] || 'Signed in'
      : lower.includes('access is denied')
        ? 'Auth check blocked in current sandbox'
        : 'Not signed in';

    return {
      id: this.id,
      displayName: this.displayName,
      binaryName: this.binaryName,
      installed: true,
      binaryPath,
      version: versionLine,
      authenticated,
      authDetail,
      quota: authenticated ? quotaRes : null,
      loginCommand: this.loginCommand,
      installHint: this.installHint,
    };
  }

  async listModels(customModels?: CustomModelEntry[]): Promise<ModelDescriptor[]> {
    const res = await execCapture(this.binaryName, ['debug', 'models'], { timeoutMs: 6000 });
    const discovered = res.exitCode === 0 ? parseCodexModelsJson(res.stdout) : [];
    const base = discovered.length > 0 ? discovered : getBuiltinModelsForProvider(this.id);
    return mergeCustomModels(base, this.id, customModels);
  }

  async getUsage(): Promise<QuotaInfo | null> {
    const exchange = await execJsonRpc(this.binaryName, ['app-server', '--stdio'], {
      timeoutMs: 6000,
      requests: [
        {
          id: 1,
          method: 'initialize',
          params: { clientInfo: { name: 'orchestrator-agent', version: '0.1.0' } },
        },
        {
          id: 2,
          method: 'account/rateLimits/read',
          params: {},
          precedingNotification: { method: 'initialized' },
        },
      ],
    });
    const resp = exchange.responses.get(2);
    if (!resp || resp.error !== undefined) return null;
    return parseCodexRateLimitsResult(resp.result);
  }

  buildCommand(req: ProviderRunRequest): BuiltCommand {
    const outputFile = path.join(os.tmpdir(), `orch-codex-${crypto.randomUUID()}.txt`);
    const effort = mapCodexEffort(req.effort);
    const stdin = buildCombinedPrompt(req);

    if (req.sessionId) {
      const args: string[] = [
        'exec',
        // `resume` itself has no sandbox option; these must come before it.
        ...buildSandboxArgs(req),
        'resume',
        req.sessionId,
        '--json',
        '-m',
        req.model,
        '--effort',
        effort,
        '--skip-git-repo-check',
        '-o',
        outputFile,
        '-',
      ];
      return { command: this.binaryName, args, stdin, outputFile };
    }

    const args: string[] = [
      'exec',
      '--json',
      '-C',
      req.cwd,
      '-m',
      req.model,
      '--effort',
      effort,
      '--skip-git-repo-check',
      '-o',
      outputFile,
      ...buildSandboxArgs(req),
      '-',
    ];

    return {
      command: this.binaryName,
      args,
      stdin,
      outputFile,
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

    if (type === 'thread.started' && typeof parsed.thread_id === 'string') {
      state.sessionId = parsed.thread_id;
      events.push({ type: 'session_init', provider: this.id, sessionId: parsed.thread_id });
      return events;
    }

    if (
      (type === 'item.delta' || type === 'agent_message_delta') &&
      typeof parsed.delta === 'string' &&
      parsed.delta.length > 0
    ) {
      state.accumulatedText += parsed.delta;
      events.push({ type: 'text_delta', provider: this.id, text: parsed.delta });
      return events;
    }

    if (
      (type === 'item.started' || type === 'item.updated' || type === 'item.completed') &&
      parsed.item &&
      typeof parsed.item === 'object'
    ) {
      const item = parsed.item as Record<string, unknown>;
      const itemType = item.type;

      if (itemType === 'reasoning' && typeof item.text === 'string' && item.text.trim()) {
        events.push({ type: 'thinking', provider: this.id, text: item.text.trim() });
      } else if (itemType === 'agent_message' && type === 'item.completed') {
        const text = typeof item.text === 'string' ? item.text : '';
        if (text.length > 0) {
          if (state.accumulatedText.length === 0) {
            state.accumulatedText = text;
            events.push({ type: 'text_delta', provider: this.id, text });
          } else if (!state.accumulatedText.includes(text)) {
            state.accumulatedText += `\n${text}`;
            events.push({ type: 'text_delta', provider: this.id, text: `\n${text}` });
          }
        }
      } else if (itemType === 'command_execution') {
        const cmd = typeof item.command === 'string' ? item.command.slice(0, 80) : 'shell';
        if (type === 'item.started') {
          events.push({ type: 'tool_use', provider: this.id, tool: 'shell', summary: cmd });
        } else if (type === 'item.completed') {
          const ok = item.exit_code === 0 || item.status === 'completed';
          events.push({ type: 'tool_result', provider: this.id, tool: 'shell', ok, summary: cmd });
        }
      } else if (itemType === 'file_change' && type === 'item.completed') {
        const changes = Array.isArray(item.changes) ? item.changes : [];
        const firstPath =
          changes[0] && typeof changes[0] === 'object'
            ? String((changes[0] as Record<string, unknown>).path ?? 'files')
            : 'workspace files';
        events.push({
          type: 'tool_use',
          provider: this.id,
          tool: 'edit',
          summary: `${firstPath}${changes.length > 1 ? ` (+${changes.length - 1} more)` : ''}`,
        });
      }
      return events;
    }

    if (type === 'turn.completed') {
      if (parsed.usage && typeof parsed.usage === 'object') {
        const u = parsed.usage as Record<string, unknown>;
        if (typeof u.input_tokens === 'number') state.usage.inputTokens = u.input_tokens;
        if (typeof u.output_tokens === 'number') state.usage.outputTokens = u.output_tokens;
        events.push({ type: 'usage', provider: this.id, usage: { ...state.usage } });
      }
      events.push({ type: 'done', provider: this.id, finalText: state.accumulatedText });
      return events;
    }

    if (type === 'turn.failed' || type === 'error') {
      const errObj =
        parsed.error && typeof parsed.error === 'object'
          ? (parsed.error as Record<string, unknown>)
          : undefined;
      const msg =
        (typeof parsed.message === 'string' && parsed.message) ||
        (typeof errObj?.message === 'string' && errObj.message) ||
        'Codex CLI reported an error';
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

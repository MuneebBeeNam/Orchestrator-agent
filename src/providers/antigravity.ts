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

const EMBEDDED_EFFORT_RE = /-(none|low|medium|high|xhigh|max)$/i;

/**
 * Antigravity CLI model IDs such as `gemini-4-hydrogen-high` or `claude-opus-5-5-medium`
 * embed their reasoning level in the model ID itself; passing a conflicting `--effort`
 * flag causes `agy` to reject the invocation.
 */
export function extractEmbeddedEffort(modelId: string): EffortLevel | null {
  const match = EMBEDDED_EFFORT_RE.exec(modelId.trim());
  return match ? (match[1]!.toLowerCase() as EffortLevel) : null;
}

function summarizeAgyToolParams(toolInfo?: Record<string, unknown>): string {
  if (!toolInfo) return '';
  const params =
    toolInfo.parameters && typeof toolInfo.parameters === 'object'
      ? (toolInfo.parameters as Record<string, unknown>)
      : undefined;
  if (!params) return '';
  for (const key of [
    'CommandLine',
    'command',
    'toolSummary',
    'Path',
    'TargetFile',
    'AbsolutePath',
    'DirectoryPath',
    'SearchPath',
    'Query',
    'Url',
    'file_path',
    'path',
  ]) {
    const val = params[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim().slice(0, 80);
    }
  }
  return '';
}

function extractAgyToolError(
  stepUpdateObj: Record<string, unknown>,
  toolInfo?: Record<string, unknown>,
): string {
  const candidates = [
    stepUpdateObj.error,
    stepUpdateObj.error_message,
    stepUpdateObj.reason,
    toolInfo?.error,
    toolInfo?.error_message,
    toolInfo?.output,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate.trim().replace(/\s+/g, ' ').slice(0, 140);
    }
  }
  return '';
}

function stripAnsi(input: string): string {
  // eslint-disable-next-line no-control-regex
  return input.replace(/\u001b\[[0-9;]*m/g, '');
}

export function parseAgyModelsOutput(stdout: string): ModelDescriptor[] {
  const clean = stripAnsi(stdout);
  const lines = clean
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const models: ModelDescriptor[] = [];
  const seen = new Set<string>();

  for (const line of lines) {
    if (
      line.startsWith('Available') ||
      line.startsWith('---') ||
      line.startsWith('===') ||
      line.startsWith('Model') ||
      line.startsWith('ERROR:') ||
      line.startsWith('Failed to start') ||
      /^[IWE]\d{4}\s/.test(line)
    ) {
      continue;
    }

    // Strip leading bullets or active markers (*, -, •, >)
    const stripped = line.replace(/^[*•>-]\s+/, '').trim();
    if (!stripped) continue;

    // agy models outputs TSV (`<model-id>\t<Display Name>`) or 2+ space columns
    const parts = stripped.includes('\t')
      ? stripped
          .split(/\t+/)
          .map((p) => p.trim())
          .filter(Boolean)
      : stripped
          .split(/\s{2,}|\s+-\s+/)
          .map((p) => p.trim())
          .filter(Boolean);
    const id = parts[0]?.replace(/\s+\(default\)|\s+\(current\)/i, '').trim();
    if (!id || id.length < 2 || seen.has(id.toLowerCase())) continue;
    seen.add(id.toLowerCase());

    const label = parts[1] && parts[1].length > 0 ? parts[1] : id;
    const description =
      parts.slice(2).join(' — ').trim() ||
      (label !== id ? `${label} (discovered from agy CLI)` : 'Discovered from local agy CLI');
    const lower = id.toLowerCase();
    const tier: ModelDescriptor['tier'] =
      lower.includes('neon') || lower.includes('opus') || lower.includes('orchestrator')
        ? 'flagship'
        : lower.includes('hydrogen') || lower.includes('flash') || /\bmini\b/.test(lower)
          ? 'fast'
          : 'balanced';

    const embeddedEffort = extractEmbeddedEffort(id);

    models.push({
      provider: 'antigravity',
      id,
      label,
      description,
      tier,
      supportedEfforts: embeddedEffort
        ? [embeddedEffort]
        : ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort:
        embeddedEffort ?? (tier === 'flagship' ? 'high' : tier === 'fast' ? 'low' : 'medium'),
      source: 'discovered',
    });
  }

  return models;
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function validIsoTimestamp(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const ms = Date.parse(raw.trim());
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
}

export function parseAgyUsageJson(stdout: string): QuotaInfo | null {
  const clean = stripAnsi(stdout).trim();
  const jsonStart = clean.indexOf('{');
  if (jsonStart === -1) return null;

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(clean.slice(jsonStart)) as Record<string, unknown>;
  } catch {
    return null;
  }

  const commandObj =
    parsed.command && typeof parsed.command === 'object'
      ? (parsed.command as Record<string, unknown>)
      : undefined;
  const dataObj =
    commandObj?.data && typeof commandObj.data === 'object'
      ? (commandObj.data as Record<string, unknown>)
      : undefined;
  const rawGroups = Array.isArray(dataObj?.groups) ? dataObj.groups : [];
  if (rawGroups.length === 0) return null;

  interface AgyBucket {
    id?: unknown;
    name?: unknown;
    window?: unknown;
    remaining_fraction?: unknown;
    reset_time?: unknown;
  }
  interface AgyGroup {
    name?: unknown;
    buckets?: unknown;
  }

  const typedGroups = rawGroups.filter((g): g is AgyGroup => Boolean(g && typeof g === 'object'));
  const getBuckets = (g: AgyGroup): AgyBucket[] =>
    Array.isArray(g.buckets)
      ? g.buckets.filter((b): b is AgyBucket => Boolean(b && typeof b === 'object'))
      : [];

  const isFiveHourBucket = (b: AgyBucket): boolean =>
    b.window === '5h' ||
    (typeof b.name === 'string' && /5[\s-]?h|five[\s-]?hour/i.test(b.name)) ||
    (typeof b.id === 'string' && b.id.includes('5h'));

  const isWeeklyBucket = (b: AgyBucket): boolean =>
    b.window === 'weekly' ||
    (typeof b.name === 'string' && /week/i.test(b.name)) ||
    (typeof b.id === 'string' && b.id.includes('weekly'));

  const targetGroup =
    typedGroups.find(
      (g) =>
        (typeof g.name === 'string' && /gemini/i.test(g.name)) ||
        getBuckets(g).some((b) => b.id === 'gemini-5h'),
    ) ?? typedGroups.find((g) => getBuckets(g).some(isFiveHourBucket));

  if (!targetGroup) return null;

  const buckets = getBuckets(targetGroup);
  const fiveHourBucket = buckets.find(isFiveHourBucket);
  const weeklyBucket = buckets.find(isWeeklyBucket);

  const fiveHourRemainingPercent =
    fiveHourBucket && typeof fiveHourBucket.remaining_fraction === 'number'
      ? clampPercent(fiveHourBucket.remaining_fraction * 100)
      : undefined;
  const fiveHourUsedPercent =
    fiveHourRemainingPercent !== undefined ? 100 - fiveHourRemainingPercent : undefined;
  const fiveHourResetsAt = fiveHourBucket
    ? validIsoTimestamp(fiveHourBucket.reset_time)
    : undefined;

  const weeklyRemainingPercent =
    weeklyBucket && typeof weeklyBucket.remaining_fraction === 'number'
      ? clampPercent(weeklyBucket.remaining_fraction * 100)
      : undefined;
  const weeklyResetsAt = weeklyBucket ? validIsoTimestamp(weeklyBucket.reset_time) : undefined;

  if (fiveHourRemainingPercent === undefined && weeklyRemainingPercent === undefined) {
    return null;
  }

  const groupLabel =
    typeof targetGroup.name === 'string' && targetGroup.name.trim().length > 0
      ? targetGroup.name.trim()
      : 'Gemini Models';

  const fiveHourRemaining =
    fiveHourRemainingPercent !== undefined
      ? `${groupLabel} · 5h: ${fiveHourRemainingPercent}% left`
      : undefined;
  const weeklyRemaining =
    weeklyRemainingPercent !== undefined ? `Weekly: ${weeklyRemainingPercent}% left` : undefined;
  const summary = [fiveHourRemaining, weeklyRemaining].filter(Boolean).join(' | ');

  return {
    provider: 'antigravity',
    summary,
    fiveHourRemainingPercent,
    fiveHourUsedPercent,
    fiveHourResetsAt,
    weeklyRemainingPercent,
    weeklyResetsAt,
    fiveHourRemaining,
    weeklyRemaining,
    raw: typeof parsed.response === 'string' ? parsed.response.trim() : undefined,
    fetchedAt: new Date().toISOString(),
  };
}

export function parseAgyUsageOutput(stdout: string): QuotaInfo | null {
  if (stdout.includes('{')) {
    const fromJson = parseAgyUsageJson(stdout);
    if (fromJson) return fromJson;
  }

  const clean = stripAnsi(stdout).trim();
  if (!clean || clean.includes('Failed to start')) {
    return null;
  }

  const lines = clean
    .split(/\r?\n/)
    .map((l) => l.replace(/\t+/g, ' · ').trim())
    .filter((l) => l.length > 0 && !/^[IWE]\d{4}\s/.test(l) && !l.startsWith('ERROR:'));

  if (lines.length === 0) return null;

  const fiveHourLine = lines.find((l) => /5[\s-]?h|5[\s-]?hour|five[\s-]?hour/i.test(l));
  const weeklyLine = lines.find((l) => /week/i.test(l));
  const summary = [fiveHourLine, weeklyLine].filter(Boolean).join(' | ') || lines[0]!;

  const extractPct = (line?: string): number | undefined => {
    if (!line) return undefined;
    const match = line.match(/(\d+(?:\.\d+)?)%/);
    return match?.[1] ? clampPercent(Number(match[1])) : undefined;
  };
  const extractIso = (line?: string): string | undefined => {
    if (!line) return undefined;
    const match = line.match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/);
    return match ? validIsoTimestamp(match[0]) : undefined;
  };

  const fiveHourRemainingPercent = extractPct(fiveHourLine);
  const fiveHourUsedPercent =
    fiveHourRemainingPercent !== undefined ? 100 - fiveHourRemainingPercent : undefined;
  const fiveHourResetsAt = extractIso(fiveHourLine);
  const weeklyRemainingPercent = extractPct(weeklyLine);
  const weeklyResetsAt = extractIso(weeklyLine);

  return {
    provider: 'antigravity',
    summary,
    fiveHourRemainingPercent,
    fiveHourUsedPercent,
    fiveHourResetsAt,
    weeklyRemainingPercent,
    weeklyResetsAt,
    fiveHourRemaining: fiveHourLine,
    weeklyRemaining: weeklyLine,
    raw: lines.join('\n'),
    fetchedAt: new Date().toISOString(),
  };
}

function buildCombinedPrompt(req: ProviderRunRequest): string {
  if (req.systemPrompt && req.systemPrompt.trim().length > 0) {
    return `<instructions>\n${req.systemPrompt.trim()}\n</instructions>\n\n${req.prompt}`;
  }
  return req.prompt;
}

export class AntigravityAdapter implements ProviderAdapter {
  readonly id = 'antigravity' as const;
  readonly displayName = 'Google Antigravity';
  readonly binaryName = 'agy';
  readonly loginCommand = 'agy login';
  readonly installHint = 'https://antigravity.google/docs/getting-started';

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

    const [versionRes, jsonUsageRes] = await Promise.all([
      execCapture(this.binaryName, ['--version'], { timeoutMs: 5000 }),
      execCapture(this.binaryName, ['usage', '--json'], { timeoutMs: 7000 }),
    ]);

    let usageRes = jsonUsageRes;
    let quota = usageRes.exitCode === 0 ? parseAgyUsageOutput(usageRes.stdout) : null;
    if (usageRes.exitCode !== 0 || !quota) {
      const textUsageRes = await execCapture(this.binaryName, ['usage'], { timeoutMs: 6000 });
      if (textUsageRes.exitCode === 0) {
        usageRes = textUsageRes;
        quota = parseAgyUsageOutput(textUsageRes.stdout);
      }
    }

    const version = versionRes.stdout.trim().split(/\r?\n/)[0] || undefined;
    const combined = `${usageRes.stdout}\n${usageRes.stderr}`.trim();
    const lower = combined.toLowerCase();

    const authenticated =
      usageRes.exitCode === 0 &&
      !lower.includes('not logged in') &&
      !lower.includes('sign in') &&
      !lower.includes('unauthenticated');

    const authDetail = authenticated
      ? (quota?.summary ?? 'Signed in')
      : lower.includes('access is denied')
        ? 'Auth check blocked in current sandbox'
        : 'Not signed in';

    return {
      id: this.id,
      displayName: this.displayName,
      binaryName: this.binaryName,
      installed: true,
      binaryPath,
      version,
      authenticated,
      authDetail,
      quota,
      loginCommand: this.loginCommand,
      installHint: this.installHint,
    };
  }

  async listModels(customModels?: CustomModelEntry[]): Promise<ModelDescriptor[]> {
    const res = await execCapture(this.binaryName, ['models'], { timeoutMs: 6000 });
    const discovered = res.exitCode === 0 ? parseAgyModelsOutput(res.stdout) : [];
    const base = discovered.length > 0 ? discovered : getBuiltinModelsForProvider(this.id);
    return mergeCustomModels(base, this.id, customModels);
  }

  async getUsage(): Promise<QuotaInfo | null> {
    const jsonRes = await execCapture(this.binaryName, ['usage', '--json'], { timeoutMs: 7000 });
    if (jsonRes.exitCode === 0) {
      const parsedJson = parseAgyUsageOutput(jsonRes.stdout);
      if (parsedJson) return parsedJson;
    }
    const textRes = await execCapture(this.binaryName, ['usage'], { timeoutMs: 6000 });
    if (textRes.exitCode !== 0) return null;
    return parseAgyUsageOutput(textRes.stdout);
  }

  buildCommand(req: ProviderRunRequest): BuiltCommand {
    const isReadOnly = req.role === 'planner' || req.role === 'reviewer';
    const isRestrictedImpl = req.permissionPolicy === 'edits-only';
    const mode = isReadOnly ? 'plan' : isRestrictedImpl ? 'accept-edits' : 'auto';

    const args: string[] = [
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--model',
      req.model,
    ];

    // Only pass --effort when the model ID does not already embed an effort suffix
    // (e.g. gemini-4-hydrogen-high conflicts with --effort=medium in agy CLI).
    if (!extractEmbeddedEffort(req.model)) {
      args.push('--effort', req.effort);
    }

    args.push('--mode', mode);

    // In non-interactive print mode (-p=) there are no approval prompts, so agy denies shell
    // commands unless they run in its sandbox or every permission check is skipped (opt-in).
    // Planner & Reviewer roles ALWAYS remain strictly read-only (--mode plan).
    if (!isReadOnly && !isRestrictedImpl) {
      args.push(
        req.permissionPolicy === 'full-access' ? '--dangerously-skip-permissions' : '--sandbox',
      );
    }

    if (req.sessionId) {
      args.push('--resume', req.sessionId);
    }

    // In agy CLI, -p/--print expects a value; attaching an empty value (-p=)
    // enables non-interactive print mode while reading the full prompt from
    // NDJSON stream-json stdin without hitting Windows CLI length limits.
    args.push('-p=');

    const stdinPayload = JSON.stringify({
      event: 'user',
      message: {
        role: 'user',
        content: buildCombinedPrompt(req),
      },
    });

    return {
      command: this.binaryName,
      args,
      stdin: `${stdinPayload}\n`,
    };
  }

  parseEventLine(line: string, state: StreamParserState): NormalizedEvent[] {
    const events: NormalizedEvent[] = [];
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(line) as Record<string, unknown>;
    } catch {
      // Ignore Go-style log lines if any leak onto stdout
      if (/^[IWEF]\d{4}\s/.test(line) || line.startsWith('ERROR:')) {
        return events;
      }
      return events;
    }

    const stepUpdateObj =
      parsed.step_update && typeof parsed.step_update === 'object'
        ? (parsed.step_update as Record<string, unknown>)
        : undefined;
    const resultObj =
      parsed.result && typeof parsed.result === 'object'
        ? (parsed.result as Record<string, unknown>)
        : undefined;

    const convId =
      (typeof parsed.conversation_id === 'string' && parsed.conversation_id) ||
      (typeof parsed.session_id === 'string' && parsed.session_id) ||
      (typeof stepUpdateObj?.conversation_id === 'string' && stepUpdateObj.conversation_id) ||
      (typeof resultObj?.conversation_id === 'string' && resultObj.conversation_id) ||
      undefined;
    if (convId && convId !== state.sessionId) {
      state.sessionId = convId;
      events.push({ type: 'session_init', provider: this.id, sessionId: convId });
    }

    // Native agy CLI NDJSON format uses `"event": "init" | "step_update" | "result"`
    const agyEvent = typeof parsed.event === 'string' ? parsed.event : undefined;
    if (agyEvent === 'init') {
      return events;
    }

    if (agyEvent === 'step_update' && stepUpdateObj) {
      const textDelta =
        typeof stepUpdateObj.text_delta === 'string' ? stepUpdateObj.text_delta : '';
      if (textDelta.length > 0) {
        let emitText = textDelta;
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
      }

      const thinkingDelta =
        typeof stepUpdateObj.thinking_delta === 'string'
          ? stepUpdateObj.thinking_delta
          : typeof stepUpdateObj.thought === 'string'
            ? stepUpdateObj.thought
            : '';
      if (thinkingDelta.length > 0) {
        events.push({ type: 'thinking', provider: this.id, text: thinkingDelta });
      }

      if (stepUpdateObj.usage && typeof stepUpdateObj.usage === 'object') {
        const u = stepUpdateObj.usage as Record<string, unknown>;
        if (typeof u.input_tokens === 'number') state.usage.inputTokens = u.input_tokens;
        if (typeof u.output_tokens === 'number') state.usage.outputTokens = u.output_tokens;
      }

      const stepType = typeof stepUpdateObj.step_type === 'string' ? stepUpdateObj.step_type : '';
      const stepState = typeof stepUpdateObj.state === 'string' ? stepUpdateObj.state : '';
      const stepStateUpper = stepState.trim().toUpperCase();
      if (
        stepType &&
        stepType !== 'user_input' &&
        stepType !== 'agent_response' &&
        stepType !== 'thinking' &&
        stepType !== 'thought'
      ) {
        const toolInfo =
          stepUpdateObj.tool_info && typeof stepUpdateObj.tool_info === 'object'
            ? (stepUpdateObj.tool_info as Record<string, unknown>)
            : undefined;
        const toolName =
          (typeof stepUpdateObj.tool_name === 'string' && stepUpdateObj.tool_name) ||
          (typeof toolInfo?.name === 'string' && toolInfo.name) ||
          (typeof stepUpdateObj.name === 'string' && stepUpdateObj.name) ||
          stepType;
        const summary =
          summarizeAgyToolParams(toolInfo) ||
          (typeof stepUpdateObj.summary === 'string' && stepUpdateObj.summary) ||
          (typeof stepUpdateObj.command === 'string' && stepUpdateObj.command.slice(0, 80)) ||
          (typeof stepUpdateObj.file_path === 'string' && stepUpdateObj.file_path) ||
          '';

        const isErrorState =
          stepStateUpper === 'ERROR' ||
          stepStateUpper === 'FAILED' ||
          stepStateUpper === 'CANCELLED' ||
          stepStateUpper === 'CANCELED' ||
          stepStateUpper === 'DENIED';

        if (stepStateUpper === 'ACTIVE' || stepStateUpper === 'RUNNING') {
          if (state.accumulatedText.length > 0) {
            state.needsParagraphBreak = true;
          }
          events.push({ type: 'tool_use', provider: this.id, tool: toolName, summary });
        } else if (stepStateUpper === 'DONE' || isErrorState) {
          const errDetail = isErrorState ? extractAgyToolError(stepUpdateObj, toolInfo) : '';
          const ok = !isErrorState && !stepUpdateObj.error && !toolInfo?.error;
          if (!ok) {
            state.lastFailedTool = errDetail
              ? `${toolName}: ${errDetail}`
              : summary
                ? `${toolName} (${summary})`
                : toolName;
          }
          events.push({
            type: 'tool_result',
            provider: this.id,
            tool: toolName,
            ok,
            summary: !ok && errDetail ? errDetail : summary,
          });
        }
      }
      return events;
    }

    if (agyEvent === 'result' && resultObj) {
      if (resultObj.usage && typeof resultObj.usage === 'object') {
        const u = resultObj.usage as Record<string, unknown>;
        if (typeof u.input_tokens === 'number') state.usage.inputTokens = u.input_tokens;
        if (typeof u.output_tokens === 'number') state.usage.outputTokens = u.output_tokens;
        events.push({ type: 'usage', provider: this.id, usage: { ...state.usage } });
      }

      const statusStr = typeof resultObj.status === 'string' ? resultObj.status.trim() : '';
      const statusUpper = statusStr.toUpperCase();
      const errorStr =
        (typeof resultObj.error === 'string' && resultObj.error.trim()) ||
        (typeof resultObj.message === 'string' && resultObj.message.trim()) ||
        (typeof resultObj.reason === 'string' && resultObj.reason.trim()) ||
        '';
      const responseStr = typeof resultObj.response === 'string' ? resultObj.response : '';
      const isNonSuccessStatus =
        statusUpper.length > 0 &&
        statusUpper !== 'SUCCESS' &&
        statusUpper !== 'OK' &&
        statusUpper !== 'COMPLETED';
      const isEmptyWithFailedTool =
        responseStr.trim().length === 0 &&
        state.accumulatedText.trim().length === 0 &&
        Boolean(state.lastFailedTool);

      if (
        isNonSuccessStatus ||
        errorStr.length > 0 ||
        resultObj.is_error === true ||
        isEmptyWithFailedTool
      ) {
        const isCancelledOrDenied =
          statusUpper === 'CANCELLED' || statusUpper === 'CANCELED' || statusUpper === 'DENIED';
        const fallbackMsg = isCancelledOrDenied
          ? `Antigravity turn ${statusUpper.toLowerCase()}${state.lastFailedTool ? ` during ${state.lastFailedTool}` : ''} (tool permission denied in non-interactive mode; run /permissions auto to allow shell/git commands).`
          : state.lastFailedTool
            ? `Antigravity turn failed during ${state.lastFailedTool}`
            : statusUpper
              ? `Antigravity CLI finished with status ${statusUpper}`
              : 'Antigravity CLI reported an error';
        const msg = errorStr || (responseStr.trim().length > 0 ? responseStr.trim() : fallbackMsg);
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
        if (responseStr.length > 0 && state.accumulatedText.length === 0) {
          state.accumulatedText = responseStr;
          events.push({ type: 'text_delta', provider: this.id, text: responseStr });
        }
        events.push({ type: 'done', provider: this.id, finalText: state.accumulatedText });
      }
      return events;
    }

    const type = parsed.type;

    if (type === 'thinking' || type === 'thought') {
      const thoughtText =
        typeof parsed.text === 'string'
          ? parsed.text
          : typeof parsed.delta === 'string'
            ? parsed.delta
            : '';
      if (thoughtText) {
        events.push({ type: 'thinking', provider: this.id, text: thoughtText });
      }
      return events;
    }

    if (type === 'text_delta' || type === 'content_delta' || type === 'delta') {
      const delta =
        typeof parsed.text === 'string'
          ? parsed.text
          : typeof parsed.delta === 'string'
            ? parsed.delta
            : '';
      if (delta) {
        state.accumulatedText += delta;
        events.push({ type: 'text_delta', provider: this.id, text: delta });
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
          events.push({
            type: 'tool_use',
            provider: this.id,
            tool: b.name,
            summary: typeof b.summary === 'string' ? b.summary : '',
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

    if (type === 'tool_use' || type === 'tool_call') {
      const tool =
        typeof parsed.tool === 'string'
          ? parsed.tool
          : typeof parsed.name === 'string'
            ? parsed.name
            : 'tool';
      const summary = typeof parsed.summary === 'string' ? parsed.summary : '';
      events.push({ type: 'tool_use', provider: this.id, tool, summary });
      return events;
    }

    if (type === 'tool_result') {
      const tool =
        typeof parsed.tool === 'string'
          ? parsed.tool
          : typeof parsed.name === 'string'
            ? parsed.name
            : 'tool';
      events.push({
        type: 'tool_result',
        provider: this.id,
        tool,
        ok: parsed.is_error !== true && parsed.ok !== false,
        summary: typeof parsed.summary === 'string' ? parsed.summary : '',
      });
      return events;
    }

    if (type === 'result' || type === 'done') {
      if (parsed.usage && typeof parsed.usage === 'object') {
        const u = parsed.usage as Record<string, unknown>;
        if (typeof u.input_tokens === 'number') state.usage.inputTokens = u.input_tokens;
        if (typeof u.output_tokens === 'number') state.usage.outputTokens = u.output_tokens;
        events.push({ type: 'usage', provider: this.id, usage: { ...state.usage } });
      }
      const resultText =
        typeof parsed.result === 'string'
          ? parsed.result
          : typeof parsed.text === 'string'
            ? parsed.text
            : '';
      if (parsed.is_error === true) {
        const msg = resultText || 'Antigravity CLI reported an error';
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
      return events;
    }

    if (type === 'error') {
      const msg =
        typeof parsed.message === 'string'
          ? parsed.message
          : typeof parsed.error === 'string'
            ? parsed.error
            : 'Antigravity CLI error';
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

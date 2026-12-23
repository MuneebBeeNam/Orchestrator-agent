import type {
  CustomModelEntry,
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

    models.push({
      provider: 'antigravity',
      id,
      label,
      description,
      tier,
      supportedEfforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort: tier === 'flagship' ? 'high' : tier === 'fast' ? 'low' : 'medium',
      source: 'discovered',
    });
  }

  return models;
}

export function parseAgyUsageOutput(stdout: string): QuotaInfo | null {
  const clean = stripAnsi(stdout).trim();
  if (!clean || clean.includes('Failed to start')) {
    return null;
  }

  const lines = clean
    .split(/\r?\n/)
    .map((l) => l.replace(/\t+/g, ' · ').trim())
    .filter((l) => l.length > 0 && !/^[IWE]\d{4}\s/.test(l) && !l.startsWith('ERROR:'));

  if (lines.length === 0) return null;

  const fiveHourLine = lines.find((l) => /5[\s-]?h|5[\s-]?hour/i.test(l));
  const weeklyLine = lines.find((l) => /week/i.test(l));
  const summary = [fiveHourLine, weeklyLine].filter(Boolean).join(' | ') || lines[0]!;

  return {
    provider: 'antigravity',
    summary,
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

    const [versionRes, usageRes] = await Promise.all([
      execCapture(this.binaryName, ['--version'], { timeoutMs: 5000 }),
      execCapture(this.binaryName, ['usage'], { timeoutMs: 7000 }),
    ]);

    const version = versionRes.stdout.trim().split(/\r?\n/)[0] || undefined;
    const combined = `${usageRes.stdout}\n${usageRes.stderr}`.trim();
    const lower = combined.toLowerCase();

    const quota = usageRes.exitCode === 0 ? parseAgyUsageOutput(usageRes.stdout) : null;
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
    const res = await execCapture(this.binaryName, ['usage'], { timeoutMs: 6000 });
    if (res.exitCode !== 0) return null;
    return parseAgyUsageOutput(res.stdout);
  }

  buildCommand(req: ProviderRunRequest): BuiltCommand {
    const mode =
      req.role === 'planner' || req.role === 'reviewer'
        ? 'plan'
        : req.permissionPolicy === 'auto'
          ? 'auto'
          : 'accept-edits';

    const args: string[] = [
      '-p',
      '--output-format',
      'stream-json',
      '--model',
      req.model,
      '--effort',
      req.effort,
      '--mode',
      mode,
    ];

    if (req.sessionId) {
      args.push('--resume', req.sessionId);
    }

    return {
      command: this.binaryName,
      args,
      stdin: buildCombinedPrompt(req),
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

    const convId =
      typeof parsed.conversation_id === 'string'
        ? parsed.conversation_id
        : typeof parsed.session_id === 'string'
          ? parsed.session_id
          : undefined;
    if (convId && convId !== state.sessionId) {
      state.sessionId = convId;
      events.push({ type: 'session_init', provider: this.id, sessionId: convId });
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

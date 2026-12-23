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

    const [versionRes, authRes] = await Promise.all([
      execCapture(this.binaryName, ['--version'], { timeoutMs: 5000 }),
      execCapture(this.binaryName, ['auth', 'status'], { timeoutMs: 6000 }),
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
      loginCommand: this.loginCommand,
      installHint: this.installHint,
    };
  }

  async listModels(customModels?: CustomModelEntry[]): Promise<ModelDescriptor[]> {
    return mergeCustomModels(getBuiltinModelsForProvider(this.id), this.id, customModels);
  }

  async getUsage(): Promise<QuotaInfo | null> {
    return null;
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
      args.push('--permission-mode', req.permissionPolicy === 'auto' ? 'auto' : 'acceptEdits');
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

    if (type === 'stream_event' && parsed.event && typeof parsed.event === 'object') {
      const inner = parsed.event as Record<string, unknown>;
      if (inner.type === 'content_block_delta' && inner.delta && typeof inner.delta === 'object') {
        const delta = inner.delta as Record<string, unknown>;
        if (
          delta.type === 'text_delta' &&
          typeof delta.text === 'string' &&
          delta.text.length > 0
        ) {
          state.accumulatedText += delta.text;
          events.push({ type: 'text_delta', provider: this.id, text: delta.text });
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

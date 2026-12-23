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
import { execCapture, findBinary, runStreamingCommand } from './process.js';
import { detectRateLimit } from './rateLimit.js';
import type { BuiltCommand, ProviderAdapter, StreamParserState } from './types.js';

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

    const [versionRes, authRes] = await Promise.all([
      execCapture(this.binaryName, ['--version'], { timeoutMs: 5000 }),
      execCapture(this.binaryName, ['login', 'status'], { timeoutMs: 6000 }),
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
    const outputFile = path.join(os.tmpdir(), `orch-codex-${crypto.randomUUID()}.txt`);
    const effort = mapCodexEffort(req.effort);
    const stdin = buildCombinedPrompt(req);

    if (req.sessionId) {
      const args: string[] = [
        'exec',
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
    ];

    if (req.role === 'planner' || req.role === 'reviewer') {
      args.push('-s', 'read-only');
    } else {
      args.push('-s', 'workspace-write', '--approve-for-me');
    }

    args.push('-');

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

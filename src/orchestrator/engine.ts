import crypto from 'node:crypto';
import type { ProviderRegistry } from '../providers/registry.js';
import { execCapture } from '../providers/process.js';
import {
  attachProviderSessionId,
  reloadPlanArtifact,
  savePlanArtifact,
  saveWorkspaceSession,
  upsertRunRecord,
} from '../storage/sessions.js';
import type {
  AgentRole,
  NormalizedEvent,
  OrchestrationPhase,
  OrchestrationRunRecord,
  OrchestratorConfig,
  PlanArtifact,
  ProviderId,
  ProviderRunResult,
  ProviderTelemetry,
  SlotConfig,
  WorkspaceSession,
} from '../types.js';
import {
  IMPLEMENTER_SYSTEM_PROMPT,
  PLANNER_SYSTEM_PROMPT,
  REVIEWER_SYSTEM_PROMPT,
  buildImplementerPrompt,
  buildPlannerPrompt,
  buildReviewerPrompt,
  buildRevisionPrompt,
} from './prompts.js';
import { QuotaTracker } from './quota.js';

export interface FeedEntry {
  id: string;
  timestamp: string;
  kind: 'user' | 'planner' | 'implementer' | 'reviewer' | 'gate' | 'system' | 'error';
  title: string;
  subtitle?: string;
  text: string;
  thinking?: string;
  tools: Array<{ tool: string; summary: string; ok?: boolean }>;
  streaming?: boolean;
}

export interface RateLimitState {
  role: AgentRole;
  provider: ProviderId;
  message: string;
  retryAfterText?: string;
}

export interface OrchestrationSnapshot {
  phase: OrchestrationPhase;
  config: OrchestratorConfig;
  session: WorkspaceSession;
  activeTask: string | null;
  activePlan: PlanArtifact | null;
  activeRole: AgentRole | null;
  activeSlot: SlotConfig | null;
  rateLimitInfo: RateLimitState | null;
  sameProviderWarning: boolean;
  feed: FeedEntry[];
  telemetry: Record<ProviderId, ProviderTelemetry>;
  isRunning: boolean;
  lastError: string | null;
  lastImplementerSummary: string | null;
}

export type GitContextProvider = () => Promise<{
  branch?: string;
  status?: string;
  diff?: string;
}>;

type PendingStep = 'planning' | 'revising' | 'implementing' | 'reviewing' | 'direct';

async function defaultGitContext(cwd: string): Promise<{
  branch?: string;
  status?: string;
  diff?: string;
}> {
  const [branchRes, statusRes, diffRes] = await Promise.all([
    execCapture('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd, timeoutMs: 3000 }),
    execCapture('git', ['status', '--short'], { cwd, timeoutMs: 3000 }),
    execCapture('git', ['diff'], { cwd, timeoutMs: 4000 }),
  ]);

  return {
    branch: branchRes.exitCode === 0 ? branchRes.stdout.trim() || undefined : undefined,
    status: statusRes.exitCode === 0 ? statusRes.stdout.trim() : undefined,
    diff: diffRes.exitCode === 0 ? diffRes.stdout : undefined,
  };
}

export class OrchestrationEngine {
  private readonly cwd: string;
  private readonly registry: Pick<ProviderRegistry, 'getAdapter'>;
  private readonly quota: QuotaTracker;
  private readonly gitContext: GitContextProvider;
  private readonly listeners = new Set<(snapshot: OrchestrationSnapshot) => void>();

  private config: OrchestratorConfig;
  private session: WorkspaceSession;
  private phase: OrchestrationPhase = 'idle';
  private activeTask: string | null = null;
  private activePlan: PlanArtifact | null = null;
  private activeRole: AgentRole | null = null;
  private activeSlot: SlotConfig | null = null;
  private activeRunId: string | null = null;
  private pendingStep: PendingStep | null = null;
  private pendingRevisionFeedback: string | null = null;
  private rateLimitInfo: RateLimitState | null = null;
  private feed: FeedEntry[] = [];
  private isRunning = false;
  private lastError: string | null = null;
  private lastImplementerSummary: string | null = null;
  private abortController: AbortController | null = null;

  constructor(options: {
    cwd: string;
    registry: Pick<ProviderRegistry, 'getAdapter'>;
    config: OrchestratorConfig;
    session: WorkspaceSession;
    quota?: QuotaTracker;
    gitContext?: GitContextProvider;
  }) {
    this.cwd = options.cwd;
    this.registry = options.registry;
    this.config = structuredClone(options.config);
    this.session = structuredClone(options.session);
    this.quota = options.quota ?? new QuotaTracker();
    this.gitContext = options.gitContext ?? (() => defaultGitContext(this.cwd));
  }

  getSnapshot(): OrchestrationSnapshot {
    return {
      phase: this.phase,
      config: structuredClone(this.config),
      session: structuredClone(this.session),
      activeTask: this.activeTask,
      activePlan: this.activePlan ? { ...this.activePlan } : null,
      activeRole: this.activeRole,
      activeSlot: this.activeSlot ? { ...this.activeSlot } : null,
      rateLimitInfo: this.rateLimitInfo ? { ...this.rateLimitInfo } : null,
      sameProviderWarning: this.quota.isSameProvider(this.config.planner, this.config.implementer),
      feed: this.feed.map((f) => ({ ...f, tools: [...f.tools] })),
      telemetry: this.quota.getTelemetry(),
      isRunning: this.isRunning,
      lastError: this.lastError,
      lastImplementerSummary: this.lastImplementerSummary,
    };
  }

  subscribe(listener: (snapshot: OrchestrationSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  private appendFeed(entry: Omit<FeedEntry, 'id' | 'timestamp'>): FeedEntry {
    const created: FeedEntry = {
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      ...entry,
    };
    this.feed.push(created);
    if (this.feed.length > 60) {
      this.feed = this.feed.slice(-60);
    }
    this.emit();
    return created;
  }

  updateConfig(patch: Partial<OrchestratorConfig>): OrchestratorConfig {
    this.config = {
      ...this.config,
      ...patch,
      planner: patch.planner ? { ...patch.planner } : this.config.planner,
      implementer: patch.implementer ? { ...patch.implementer } : this.config.implementer,
    };
    this.emit();
    return structuredClone(this.config);
  }

  setSlot(role: 'planner' | 'implementer', slot: SlotConfig): void {
    if (role === 'planner') {
      this.config = { ...this.config, planner: { ...slot } };
    } else {
      this.config = { ...this.config, implementer: { ...slot } };
    }
    this.emit();
  }

  swapSlots(): void {
    const prevPlanner = { ...this.config.planner };
    const prevImpl = { ...this.config.implementer };
    this.config = {
      ...this.config,
      planner: prevImpl,
      implementer: prevPlanner,
    };
    this.pushSystemMessage(
      'Swapped Slots',
      `Planner: ${this.config.planner.provider}:${this.config.planner.model} (${this.config.planner.effort}) -> Implementer: ${this.config.implementer.provider}:${this.config.implementer.model} (${this.config.implementer.effort})`,
    );
  }

  setSession(session: WorkspaceSession): void {
    this.session = structuredClone(session);
    this.emit();
  }

  clearFeed(): void {
    this.feed = [];
    this.emit();
  }

  pushSystemMessage(title: string, body: string): void {
    this.appendFeed({
      kind: 'system',
      title,
      text: body,
      tools: [],
    });
  }

  abort(): void {
    if (!this.isRunning || !this.abortController) return;
    this.abortController.abort();
    this.isRunning = false;
    this.phase = 'cancelled';
    this.activeRole = null;
    this.activeSlot = null;
    this.pushSystemMessage('Cancelled', 'Active agent process was stopped.');
  }

  private async recordRunOutcome(
    outcome: OrchestrationRunRecord['outcome'],
    summary?: string,
  ): Promise<void> {
    if (!this.activeRunId || !this.activeTask) return;
    const record: OrchestrationRunRecord = {
      id: this.activeRunId,
      startedAt:
        this.session.runs.find((r) => r.id === this.activeRunId)?.startedAt ??
        new Date().toISOString(),
      finishedAt: outcome === 'in_progress' ? undefined : new Date().toISOString(),
      task: this.activeTask,
      mode: this.config.mode,
      planner: { ...this.config.planner },
      implementer: { ...this.config.implementer },
      planPath: this.activePlan?.filePath,
      outcome,
      summary,
    };
    this.session = upsertRunRecord(this.session, record);
    await saveWorkspaceSession(this.cwd, this.session).catch(() => undefined);
  }

  private async executeProviderTurn(params: {
    role: AgentRole;
    slot: SlotConfig;
    prompt: string;
    systemPrompt?: string;
    resumeSessionId?: string;
    feedKind: FeedEntry['kind'];
    title: string;
  }): Promise<ProviderRunResult> {
    const adapter = this.registry.getAdapter(params.slot.provider);
    this.isRunning = true;
    this.activeRole = params.role;
    this.activeSlot = { ...params.slot };
    this.lastError = null;
    this.rateLimitInfo = null;
    this.abortController = new AbortController();

    const feedEntry = this.appendFeed({
      kind: params.feedKind,
      title: params.title,
      subtitle: `${params.slot.provider}:${params.slot.model} (${params.slot.effort})`,
      text: '',
      tools: [],
      streaming: true,
    });

    const onEvent = (event: NormalizedEvent): void => {
      switch (event.type) {
        case 'session_init': {
          this.session = attachProviderSessionId(this.session, event.provider, event.sessionId);
          void saveWorkspaceSession(this.cwd, this.session).catch(() => undefined);
          break;
        }
        case 'thinking': {
          feedEntry.thinking = event.text.slice(-240);
          this.emit();
          break;
        }
        case 'text_delta': {
          feedEntry.text += event.text;
          this.emit();
          break;
        }
        case 'tool_use': {
          feedEntry.tools.push({ tool: event.tool, summary: event.summary });
          if (feedEntry.tools.length > 20) {
            feedEntry.tools = feedEntry.tools.slice(-20);
          }
          this.emit();
          break;
        }
        case 'tool_result': {
          const last = feedEntry.tools[feedEntry.tools.length - 1];
          if (last && last.ok === undefined) {
            last.ok = event.ok;
          }
          this.emit();
          break;
        }
        case 'error':
        case 'rate_limited':
        case 'usage':
        case 'done':
          break;
      }
    };

    const result = await adapter.run(
      {
        role: params.role,
        model: params.slot.model,
        effort: params.slot.effort,
        prompt: params.prompt,
        cwd: this.cwd,
        sessionId: params.resumeSessionId,
        systemPrompt: params.systemPrompt,
        permissionPolicy: this.config.implementerPermissionPolicy,
      },
      onEvent,
      this.abortController.signal,
    );

    feedEntry.streaming = false;
    feedEntry.thinking = undefined;
    if (!feedEntry.text && result.text) {
      feedEntry.text = result.text;
    }

    this.quota.recordRun(result);
    if (result.sessionId) {
      this.session = attachProviderSessionId(this.session, result.provider, result.sessionId);
      await saveWorkspaceSession(this.cwd, this.session).catch(() => undefined);
    }

    this.isRunning = false;
    this.abortController = null;
    this.emit();
    return result;
  }

  private async handleTurnFailure(
    result: ProviderRunResult,
    role: AgentRole,
    step: PendingStep,
  ): Promise<boolean> {
    if (result.rateLimited) {
      this.phase = 'rate_limited';
      this.pendingStep = step;
      this.rateLimitInfo = {
        role,
        provider: result.provider,
        message: result.error ?? `${result.provider} reached its usage limit.`,
        retryAfterText: result.retryAfterText,
      };
      await this.recordRunOutcome('rate_limited', this.rateLimitInfo.message);
      this.appendFeed({
        kind: 'error',
        title: `Rate Limit Hit (${result.provider})`,
        text: `${this.rateLimitInfo.message}${
          result.retryAfterText ? ` (Retry: ${result.retryAfterText})` : ''
        }\nYour task and plan are preserved. Pick another connected provider to continue.`,
        tools: [],
      });
      return true;
    }

    if (this.phase === 'cancelled' || result.error === 'Cancelled by user') {
      this.phase = 'cancelled';
      await this.recordRunOutcome('cancelled', 'Cancelled by user');
      return true;
    }

    if (result.error) {
      this.phase = 'failed';
      this.lastError = result.error;
      await this.recordRunOutcome('failed', result.error);
      this.appendFeed({
        kind: 'error',
        title: `${role} failed (${result.provider})`,
        text: result.error,
        tools: [],
      });
      return true;
    }

    return false;
  }

  async startTask(task: string): Promise<void> {
    const trimmed = task.trim();
    if (!trimmed || this.isRunning) return;

    this.activeTask = trimmed;
    this.activePlan = null;
    this.lastImplementerSummary = null;
    this.lastError = null;
    this.rateLimitInfo = null;
    this.activeRunId = `run-${crypto.randomBytes(4).toString('hex')}`;

    this.appendFeed({
      kind: 'user',
      title: 'Task',
      text: trimmed,
      tools: [],
    });

    await this.recordRunOutcome('in_progress');

    if (this.config.mode === 'direct') {
      await this.runDirectStep();
      return;
    }

    await this.runPlanningStep();
  }

  private async runDirectStep(): Promise<void> {
    if (!this.activeTask) return;
    this.phase = 'implementing';
    this.pendingStep = 'direct';
    this.emit();

    const slot = this.config.implementer;
    const result = await this.executeProviderTurn({
      role: 'implementer',
      slot,
      prompt: this.activeTask,
      resumeSessionId: this.session.providerSessions[slot.provider],
      feedKind: 'implementer',
      title: 'Direct Run',
    });

    if (await this.handleTurnFailure(result, 'implementer', 'direct')) {
      return;
    }

    this.lastImplementerSummary = result.text;
    this.phase = 'completed';
    this.activeRole = null;
    this.activeSlot = null;
    this.pendingStep = null;
    await this.recordRunOutcome('completed', result.text.slice(0, 240));
    this.emit();
  }

  private async runPlanningStep(): Promise<void> {
    if (!this.activeTask) return;
    this.phase = 'planning';
    this.pendingStep = 'planning';
    this.emit();

    const git = await this.gitContext().catch(() => ({}));
    const slot = this.config.planner;
    const prompt = buildPlannerPrompt(this.activeTask, git);

    const result = await this.executeProviderTurn({
      role: 'planner',
      slot,
      prompt,
      systemPrompt: PLANNER_SYSTEM_PROMPT,
      resumeSessionId: this.session.providerSessions[slot.provider],
      feedKind: 'planner',
      title: 'Planner',
    });

    if (await this.handleTurnFailure(result, 'planner', 'planning')) {
      return;
    }

    const planContent = result.text || '# Plan\n\n(Planner returned empty content)';
    this.activePlan = await savePlanArtifact(this.cwd, {
      task: this.activeTask,
      planner: slot,
      content: planContent,
      status: 'draft',
    });

    if (this.config.mode === 'plan-only') {
      this.phase = 'completed';
      this.activeRole = null;
      this.activeSlot = null;
      this.pendingStep = null;
      await this.recordRunOutcome('completed', `Plan saved to ${this.activePlan.filePath}`);
      this.pushSystemMessage('Plan Saved', `Saved to ${this.activePlan.filePath}`);
      return;
    }

    if (this.config.mode === 'auto') {
      this.pushSystemMessage(
        'Auto-Handoff',
        `Plan saved to ${this.activePlan.filePath}. Handing off directly to Implementer...`,
      );
      await this.approvePlan();
      return;
    }

    this.phase = 'awaiting_approval';
    this.activeRole = null;
    this.activeSlot = null;
    this.pendingStep = null;
    this.appendFeed({
      kind: 'gate',
      title: 'Plan Ready for Review',
      subtitle: this.activePlan.filePath,
      text: `Saved plan to ${this.activePlan.filePath}. Press [a] Approve, [r] Revise, [e] Edit, [m] Change Implementer, or [x] Cancel.`,
      tools: [],
    });
  }

  async revisePlan(feedback: string): Promise<void> {
    const trimmed = feedback.trim();
    if (!trimmed || !this.activePlan || !this.activeTask || this.isRunning) return;

    this.pendingRevisionFeedback = trimmed;
    await this.runRevisionStep();
  }

  private async runRevisionStep(): Promise<void> {
    if (!this.activePlan || !this.activeTask || !this.pendingRevisionFeedback) return;

    this.phase = 'planning';
    this.pendingStep = 'revising';
    this.emit();

    const slot = this.config.planner;
    const prompt = buildRevisionPrompt(this.pendingRevisionFeedback, this.activePlan.content);
    const result = await this.executeProviderTurn({
      role: 'planner',
      slot,
      prompt,
      systemPrompt: PLANNER_SYSTEM_PROMPT,
      resumeSessionId: this.session.providerSessions[slot.provider],
      feedKind: 'planner',
      title: 'Planner (Revision)',
    });

    if (await this.handleTurnFailure(result, 'planner', 'revising')) {
      return;
    }

    this.activePlan = await savePlanArtifact(this.cwd, {
      task: this.activeTask,
      planner: slot,
      content: result.text || this.activePlan.content,
      existing: this.activePlan,
      status: 'draft',
    });

    this.pendingRevisionFeedback = null;
    this.phase = 'awaiting_approval';
    this.activeRole = null;
    this.activeSlot = null;
    this.pendingStep = null;
    this.appendFeed({
      kind: 'gate',
      title: 'Revised Plan Ready for Review',
      subtitle: this.activePlan.filePath,
      text: `Updated ${this.activePlan.filePath}. Press [a] Approve, [r] Revise, [e] Edit, [m] Change Implementer, or [x] Cancel.`,
      tools: [],
    });
  }

  async reloadPlanFromDisk(): Promise<PlanArtifact | null> {
    if (!this.activePlan) return null;
    this.activePlan = await reloadPlanArtifact(this.activePlan);
    this.pushSystemMessage('Plan Reloaded', `Reloaded edits from ${this.activePlan.filePath}`);
    return this.activePlan;
  }

  async approvePlan(): Promise<void> {
    if (!this.activePlan || !this.activeTask || this.isRunning) return;

    this.activePlan = await savePlanArtifact(this.cwd, {
      task: this.activeTask,
      planner: this.activePlan.planner,
      content: this.activePlan.content,
      existing: this.activePlan,
      status: 'approved',
    });

    await this.runImplementingStep();
  }

  private async runImplementingStep(): Promise<void> {
    if (!this.activePlan || !this.activeTask) return;

    this.phase = 'implementing';
    this.pendingStep = 'implementing';
    this.emit();

    const slot = this.config.implementer;
    const prompt = buildImplementerPrompt(
      this.activeTask,
      this.activePlan.filePath,
      this.activePlan.content,
    );

    const result = await this.executeProviderTurn({
      role: 'implementer',
      slot,
      prompt,
      systemPrompt: IMPLEMENTER_SYSTEM_PROMPT,
      resumeSessionId: this.session.providerSessions[slot.provider],
      feedKind: 'implementer',
      title: 'Implementer',
    });

    if (await this.handleTurnFailure(result, 'implementer', 'implementing')) {
      return;
    }

    this.lastImplementerSummary = result.text;
    this.activePlan = await savePlanArtifact(this.cwd, {
      task: this.activeTask,
      planner: this.activePlan.planner,
      content: this.activePlan.content,
      existing: this.activePlan,
      status: 'implemented',
    });

    if (this.config.reviewPass) {
      await this.runReviewPass();
      return;
    }

    this.phase = 'completed';
    this.activeRole = null;
    this.activeSlot = null;
    this.pendingStep = null;
    await this.recordRunOutcome('completed', result.text.slice(0, 240));
    this.emit();
  }

  async runReviewPass(): Promise<void> {
    if (!this.activePlan || !this.activeTask || this.isRunning) return;

    this.phase = 'reviewing';
    this.pendingStep = 'reviewing';
    this.emit();

    const git = await this.gitContext().catch(() => ({ diff: '' }));
    const slot = this.config.planner;
    const prompt = buildReviewerPrompt(
      this.activeTask,
      this.activePlan.content,
      git.diff ?? '',
      this.lastImplementerSummary ?? '',
    );

    const result = await this.executeProviderTurn({
      role: 'reviewer',
      slot,
      prompt,
      systemPrompt: REVIEWER_SYSTEM_PROMPT,
      resumeSessionId: this.session.providerSessions[slot.provider],
      feedKind: 'reviewer',
      title: 'Planner Verification Review',
    });

    if (await this.handleTurnFailure(result, 'reviewer', 'reviewing')) {
      return;
    }

    this.phase = 'completed';
    this.activeRole = null;
    this.activeSlot = null;
    this.pendingStep = null;
    await this.recordRunOutcome('completed', result.text.slice(0, 240));
    this.emit();
  }

  async cancelPendingPlan(): Promise<void> {
    if (this.activePlan && this.activeTask) {
      this.activePlan = await savePlanArtifact(this.cwd, {
        task: this.activeTask,
        planner: this.activePlan.planner,
        content: this.activePlan.content,
        existing: this.activePlan,
        status: 'cancelled',
      });
    }
    this.phase = 'idle';
    this.activePlan = null;
    this.activeTask = null;
    this.pendingStep = null;
    this.rateLimitInfo = null;
    await this.recordRunOutcome('cancelled', 'Plan cancelled at approval gate');
    this.pushSystemMessage(
      'Plan Cancelled',
      'Returned to idle without spending Implementer quota.',
    );
  }

  async swapOnRateLimit(newSlot: SlotConfig): Promise<void> {
    if (this.phase !== 'rate_limited' || !this.rateLimitInfo || !this.pendingStep) return;

    const failedRole = this.rateLimitInfo.role;
    if (failedRole === 'implementer') {
      this.setSlot('implementer', newSlot);
    } else {
      this.setSlot('planner', newSlot);
    }

    this.rateLimitInfo = null;
    const stepToRetry = this.pendingStep;
    this.pushSystemMessage(
      'Switched Provider',
      `Resuming ${stepToRetry} with ${newSlot.provider}:${newSlot.model} (${newSlot.effort})`,
    );

    switch (stepToRetry) {
      case 'planning':
        await this.runPlanningStep();
        break;
      case 'revising':
        await this.runRevisionStep();
        break;
      case 'implementing':
        await this.runImplementingStep();
        break;
      case 'reviewing':
        await this.runReviewPass();
        break;
      case 'direct':
        await this.runDirectStep();
        break;
    }
  }
}

import crypto from 'node:crypto';
import { findModelDescriptor } from '../providers/catalog.js';
import type { ProviderRegistry } from '../providers/registry.js';
import {
  applySessionCompaction,
  attachProviderSessionId,
  listSessionProviders,
  markCompactionDelivered,
  providerSessionKey,
  reloadPlanArtifact,
  saveCompactionArtifact,
  savePlanArtifact,
  saveWorkspaceSession,
  upsertRunRecord,
} from '../storage/sessions.js';
import type {
  AgentRole,
  EffortLevel,
  ModelDescriptor,
  NormalizedEvent,
  OrchestrationPhase,
  OrchestrationRunRecord,
  OrchestratorConfig,
  PlanArtifact,
  ProviderId,
  ProviderRunResult,
  ProviderTelemetry,
  QuotaInfo,
  SlotConfig,
  TaskRoute,
  TaskRoutingDecision,
  WorkspaceSession,
} from '../types.js';
import {
  createWorkTreeTracker,
  listWorkspaceFiles,
  readGitContext,
  type GitContextProvider,
  type WorkTreeTracker,
} from './git.js';
import {
  COMPACT_SYSTEM_PROMPT,
  DIRECT_SYSTEM_PROMPT,
  IMPLEMENTER_SYSTEM_PROMPT,
  PLANNER_SYSTEM_PROMPT,
  QA_SYSTEM_PROMPT,
  REVIEWER_SYSTEM_PROMPT,
  buildAnswerPrompt,
  buildCompactionPrompt,
  buildDeterministicCompaction,
  buildDirectPrompt,
  buildFixPrompt,
  buildImplementerPrompt,
  buildPlannerPrompt,
  buildReviewerPrompt,
  buildRevisionPrompt,
  parseReviewVerdict,
  wrapPromptWithCompactedContext,
} from './prompts.js';
import { QuotaTracker } from './quota.js';
import { isGitOperation, resolveEffectiveEffort, resolveTaskRoute } from './router.js';
import { computeRunUsage, formatRunUsage, hasReportedQuota, type TurnQuota } from './runUsage.js';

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
  /** Set when the full text is shown elsewhere, so the feed needs only the beginning. */
  preview?: boolean;
}

export interface RateLimitState {
  role: AgentRole;
  provider: ProviderId;
  message: string;
  retryAfterText?: string;
}

export interface CompactionResult {
  summary: string;
  artifactPath: string;
  clearedProviders: ProviderId[];
  turnsCompacted: number;
  usedAi: boolean;
}

export interface OrchestrationSnapshot {
  phase: OrchestrationPhase;
  /** The agent step that is running, or that a stopped run was in. */
  step: PendingStep | null;
  config: OrchestratorConfig;
  session: WorkspaceSession;
  activeTask: string | null;
  activePlan: PlanArtifact | null;
  activeRole: AgentRole | null;
  activeSlot: SlotConfig | null;
  activeRouting: TaskRoutingDecision | null;
  activeResolvedEffort: { effort: EffortLevel; auto: boolean } | null;
  rateLimitInfo: RateLimitState | null;
  sameProviderWarning: boolean;
  feed: FeedEntry[];
  feedEpoch: number;
  telemetry: Record<ProviderId, ProviderTelemetry>;
  isRunning: boolean;
  lastError: string | null;
  lastImplementerSummary: string | null;
}

export type PendingStep =
  'answer' | 'planning' | 'revising' | 'implementing' | 'reviewing' | 'fixing' | 'direct';

const ROUTE_LABEL: Record<TaskRoute, string> = {
  answer: 'quick answer',
  direct: 'done without a plan',
  orchestrate: 'planned first',
};

/** How many times the Implementer may address review findings before the user takes over. */
const MAX_FIX_ROUNDS = 2;

export class OrchestrationEngine {
  private readonly cwd: string;
  private readonly registry: Pick<ProviderRegistry, 'getAdapter'>;
  private readonly quota: QuotaTracker;
  private readonly gitContext: GitContextProvider;
  private readonly workTree: WorkTreeTracker;
  private readonly listeners = new Set<(snapshot: OrchestrationSnapshot) => void>();

  private config: OrchestratorConfig;
  private session: WorkspaceSession;
  private models: ModelDescriptor[];
  private phase: OrchestrationPhase = 'idle';
  private activeTask: string | null = null;
  private activePlan: PlanArtifact | null = null;
  private activeRole: AgentRole | null = null;
  private activeSlot: SlotConfig | null = null;
  private activeRouting: TaskRoutingDecision | null = null;
  private activeResolvedEffort: { effort: EffortLevel; auto: boolean } | null = null;
  private activeRunId: string | null = null;
  /** Limits read before and after each turn of the active run. */
  private runTurns: Array<Promise<TurnQuota>> = [];
  private usageReport: Promise<void> = Promise.resolve();
  private pendingStep: PendingStep | null = null;
  private pendingRevisionFeedback: string | null = null;
  private workTreeBaseline: string | undefined;
  private reviewFindings: string | null = null;
  private fixRound = 0;
  private fixRequestedByUser = false;
  private rateLimitInfo: RateLimitState | null = null;
  private feed: FeedEntry[] = [];
  private feedEpoch = 0;
  private isRunning = false;
  private lastError: string | null = null;
  private lastImplementerSummary: string | null = null;
  private abortController: AbortController | null = null;
  private emitTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: {
    cwd: string;
    registry: Pick<ProviderRegistry, 'getAdapter'>;
    config: OrchestratorConfig;
    session: WorkspaceSession;
    models?: ModelDescriptor[];
    quota?: QuotaTracker;
    gitContext?: GitContextProvider;
    workTree?: WorkTreeTracker;
  }) {
    this.cwd = options.cwd;
    this.registry = options.registry;
    this.config = structuredClone(options.config);
    this.session = structuredClone(options.session);
    this.models = options.models ? [...options.models] : [];
    this.quota = options.quota ?? new QuotaTracker();
    this.gitContext = options.gitContext ?? (() => readGitContext(this.cwd));
    this.workTree = options.workTree ?? createWorkTreeTracker(this.cwd);
  }

  getSnapshot(): OrchestrationSnapshot {
    return {
      phase: this.phase,
      step: this.pendingStep,
      config: structuredClone(this.config),
      session: structuredClone(this.session),
      activeTask: this.activeTask,
      activePlan: this.activePlan ? { ...this.activePlan } : null,
      activeRole: this.activeRole,
      activeSlot: this.activeSlot ? { ...this.activeSlot } : null,
      activeRouting: this.activeRouting ? { ...this.activeRouting } : null,
      activeResolvedEffort: this.activeResolvedEffort ? { ...this.activeResolvedEffort } : null,
      rateLimitInfo: this.rateLimitInfo ? { ...this.rateLimitInfo } : null,
      sameProviderWarning: this.quota.isSameProvider(this.config.planner, this.config.implementer),
      feed: this.feed.map((f) => ({ ...f, tools: [...f.tools] })),
      feedEpoch: this.feedEpoch,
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
    if (this.emitTimer) {
      clearTimeout(this.emitTimer);
      this.emitTimer = null;
    }
    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  private scheduleEmit(): void {
    if (this.emitTimer) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      this.emit();
    }, 45);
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

  setModels(models: ModelDescriptor[]): void {
    this.models = [...models];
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
    this.feedEpoch += 1;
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
    this.activeResolvedEffort = null;
    this.pushSystemMessage('Cancelled', 'Active agent process was stopped.');
  }

  private resolveTurnEffort(
    slot: SlotConfig,
    role: AgentRole,
    overrideEffort?: EffortLevel,
  ): { effort: EffortLevel; auto: boolean } {
    const descriptor = findModelDescriptor(this.models, slot.provider, slot.model);
    if (overrideEffort) {
      return resolveEffectiveEffort({
        setting: overrideEffort,
        complexity: this.activeRouting?.complexity ?? 'low',
        role,
        route: this.activeRouting?.route ?? 'answer',
        supportedEfforts: descriptor?.supportedEfforts,
      });
    }
    return resolveEffectiveEffort({
      setting: slot.effort,
      complexity: this.activeRouting?.complexity ?? 'medium',
      role,
      route: this.activeRouting?.route ?? 'orchestrate',
      supportedEfforts: descriptor?.supportedEfforts,
    });
  }

  private async recordRunOutcome(
    outcome: OrchestrationRunRecord['outcome'],
    summary?: string,
  ): Promise<void> {
    if (!this.activeRunId || !this.activeTask) return;
    const previous = this.session.runs.find((r) => r.id === this.activeRunId);
    const record: OrchestrationRunRecord = {
      id: this.activeRunId,
      startedAt: previous?.startedAt ?? new Date().toISOString(),
      finishedAt: outcome === 'in_progress' ? undefined : new Date().toISOString(),
      task: this.activeTask,
      mode: this.config.mode,
      route: this.activeRouting?.route,
      resolvedEffort: this.activeResolvedEffort?.effort,
      planner: { ...this.config.planner },
      implementer: { ...this.config.implementer },
      planPath: this.activePlan?.filePath,
      outcome,
      summary,
      usage: previous?.usage,
    };
    this.session = upsertRunRecord(this.session, record);
    await saveWorkspaceSession(this.cwd, this.session).catch(() => undefined);
    // The CLIs need seconds to report their limits, so the result is not held back for them.
    if (outcome !== 'in_progress' && outcome !== 'rate_limited') {
      this.usageReport = this.reportRunUsage(record.id, [...this.runTurns]);
    }
  }

  /** Asks a provider for its current limits, which also updates the usage bars. */
  private async readQuota(provider: ProviderId): Promise<QuotaInfo | null> {
    try {
      const quota = await this.registry.getAdapter(provider).getUsage();
      if (quota) {
        this.quota.recordQuota(provider, quota);
        this.scheduleEmit();
      }
      return quota;
    } catch {
      return null;
    }
  }

  private async reportRunUsage(runId: string, turns: Array<Promise<TurnQuota>>): Promise<void> {
    const usage = computeRunUsage(await Promise.all(turns));
    const record = this.session.runs.find((r) => r.id === runId);
    if (usage.length === 0 || !record) return;
    this.session = upsertRunRecord(this.session, { ...record, usage });
    await saveWorkspaceSession(this.cwd, this.session).catch(() => undefined);
    // Do not interrupt a task that was started in the meantime.
    if (this.activeRunId !== runId || this.isRunning) return;
    this.appendFeed({
      kind: 'system',
      title: 'Usage for This Run',
      subtitle: 'approximate, includes other sessions on the same accounts',
      text: formatRunUsage(usage),
      tools: [],
    });
  }

  /** Resolves once the usage of the last finished run is reported, or known to be unavailable. */
  whenUsageReported(): Promise<void> {
    return this.usageReport;
  }

  private async executeProviderTurn(params: {
    role: AgentRole;
    slot: SlotConfig;
    prompt: string;
    systemPrompt?: string;
    resumeSessionId?: string;
    feedKind: FeedEntry['kind'];
    title: string;
    routeNote?: string;
    overrideEffort?: EffortLevel;
    skipCompactedContext?: boolean;
    preview?: boolean;
  }): Promise<ProviderRunResult> {
    const adapter = this.registry.getAdapter(params.slot.provider);
    const resolved = this.resolveTurnEffort(params.slot, params.role, params.overrideEffort);

    this.isRunning = true;
    this.activeRole = params.role;
    this.activeSlot = { ...params.slot };
    this.activeResolvedEffort = resolved;
    this.lastError = null;
    this.rateLimitInfo = null;
    this.abortController = new AbortController();

    const sessionKey = providerSessionKey(params.slot.provider, params.role);
    const needsCompactedCarryover =
      !params.skipCompactedContext &&
      Boolean(this.session.compactedContext) &&
      !(this.session.compactedDeliveredTo ?? []).includes(sessionKey);

    const effectivePrompt =
      needsCompactedCarryover && this.session.compactedContext
        ? wrapPromptWithCompactedContext(params.prompt, this.session.compactedContext)
        : params.prompt;

    const subtitleParts = [
      params.slot.model,
      `${resolved.effort} effort${resolved.auto ? ' (auto)' : ''}`,
      ...(params.routeNote ? [params.routeNote] : []),
    ];

    const feedEntry = this.appendFeed({
      kind: params.feedKind,
      title: params.title,
      subtitle: subtitleParts.join(' · '),
      text: '',
      tools: [],
      streaming: true,
      preview: params.preview,
    });

    const onEvent = (event: NormalizedEvent): void => {
      switch (event.type) {
        case 'session_init': {
          this.session = attachProviderSessionId(this.session, sessionKey, event.sessionId);
          void saveWorkspaceSession(this.cwd, this.session).catch(() => undefined);
          break;
        }
        case 'thinking': {
          feedEntry.thinking = event.text.slice(-240);
          this.scheduleEmit();
          break;
        }
        case 'text_delta': {
          feedEntry.text += event.text;
          this.scheduleEmit();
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
            if (event.summary && (!last.summary || !event.ok)) {
              last.summary =
                last.summary && !event.ok && !last.summary.includes(event.summary)
                  ? `${last.summary} — ${event.summary}`
                  : event.summary;
            }
          }
          this.emit();
          break;
        }
        case 'usage':
        case 'error':
        case 'rate_limited':
        case 'done':
          break;
        case 'quota_update':
          this.quota.recordQuota(event.provider, event.quota);
          this.scheduleEmit();
          break;
      }
    };

    // Compaction is not part of a task. The first reading runs next to the turn so it adds no delay.
    const runTurns = params.skipCompactedContext ? null : this.runTurns;
    const before =
      runTurns && hasReportedQuota(params.slot) ? this.readQuota(params.slot.provider) : null;

    const result = await adapter.run(
      {
        role: params.role,
        model: params.slot.model,
        effort: resolved.effort,
        prompt: effectivePrompt,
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
    const after = this.readQuota(params.slot.provider);
    if (runTurns && before) {
      const { provider } = params.slot;
      runTurns.push(
        Promise.all([before, after]).then(([b, a]) => ({ provider, before: b, after: a })),
      );
    }
    if (result.sessionId && !params.skipCompactedContext) {
      this.session = attachProviderSessionId(this.session, sessionKey, result.sessionId);
    }
    if (needsCompactedCarryover && !result.error && !result.rateLimited) {
      this.session = markCompactionDelivered(this.session, sessionKey);
    }
    if ((result.sessionId && !params.skipCompactedContext) || needsCompactedCarryover) {
      await saveWorkspaceSession(this.cwd, this.session).catch(() => undefined);
    }

    this.isRunning = false;
    this.abortController = null;
    this.emit();
    return result;
  }

  private resumableSession(slot: SlotConfig, role: AgentRole): string | undefined {
    return this.session.providerSessions[providerSessionKey(slot.provider, role)];
  }

  /**
   * Runs git work between agent turns as part of the task, so it can be aborted and no other task
   * can start meanwhile. Returns false if the user aborted.
   */
  private async runBetweenTurns(work: () => Promise<void>): Promise<boolean> {
    const controller = new AbortController();
    const runId = this.activeRunId;
    this.abortController = controller;
    this.isRunning = true;
    this.emit();
    // Snapshots only improve the review; a git failure must not stop the task.
    await work().catch(() => undefined);
    if (controller.signal.aborted) {
      // After an abort the user may already have started another task; leave its record alone.
      if (this.activeRunId === runId) {
        await this.recordRunOutcome('cancelled', 'Cancelled by user');
      }
      return false;
    }
    this.isRunning = false;
    this.abortController = null;
    return true;
  }

  private captureBaseline(): Promise<boolean> {
    return this.runBetweenTurns(async () => {
      this.workTreeBaseline = await this.workTree.capture();
    });
  }

  /** Everything the last task changed in the workspace, or undefined if that is unknown. */
  async getRunDiff(): Promise<string | undefined> {
    if (!this.workTreeBaseline) return undefined;
    return this.workTree.diffSince(this.workTreeBaseline).catch(() => undefined);
  }

  listFiles(): Promise<string[]> {
    return listWorkspaceFiles(this.cwd).catch(() => []);
  }

  canRequestChanges(): boolean {
    return (
      !this.isRunning &&
      this.activePlan?.status === 'implemented' &&
      (this.phase === 'completed' || this.phase === 'needs_attention')
    );
  }

  /** Sends the user's own feedback on a finished implementation back to the Implementer. */
  async requestChanges(feedback: string): Promise<void> {
    const trimmed = feedback.trim();
    if (!trimmed || !this.canRequestChanges()) return;
    this.appendFeed({ kind: 'user', title: 'Changes Requested', text: trimmed, tools: [] });
    this.reviewFindings = trimmed;
    this.fixRequestedByUser = true;
    this.fixRound = 0;
    await this.runFixStep();
  }

  private async finishRun(
    outcome: 'completed' | 'needs_attention',
    summary: string,
  ): Promise<void> {
    this.phase = outcome;
    this.activeRole = null;
    this.activeSlot = null;
    this.activeResolvedEffort = null;
    this.pendingStep = null;
    await this.recordRunOutcome(outcome, summary.slice(0, 240));
    this.emit();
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

  async startTask(task: string, options?: { forceRoute?: TaskRoute }): Promise<void> {
    const trimmed = task.trim();
    if (!trimmed || this.isRunning) return;

    const decision = resolveTaskRoute({
      task: trimmed,
      mode: this.config.mode,
      smartRouting: this.config.smartRouting,
      forceRoute: options?.forceRoute,
    });

    this.activeTask = trimmed;
    this.activePlan = null;
    this.activeRouting = decision;
    this.activeResolvedEffort = null;
    this.lastImplementerSummary = null;
    this.lastError = null;
    this.rateLimitInfo = null;
    this.workTreeBaseline = undefined;
    this.reviewFindings = null;
    this.fixRound = 0;
    this.fixRequestedByUser = false;
    this.runTurns = [];
    this.activeRunId = `run-${crypto.randomBytes(4).toString('hex')}`;

    this.appendFeed({
      kind: 'user',
      title: 'Task',
      subtitle: `${ROUTE_LABEL[decision.route]} (${decision.reason})`,
      text: trimmed,
      tools: [],
    });

    await this.recordRunOutcome('in_progress');

    if (decision.route === 'answer') {
      await this.runAnswerStep();
      return;
    }

    if (decision.route === 'direct') {
      await this.runDirectStep();
      return;
    }

    await this.runPlanningStep();
  }

  private getRecentActivityLines(maxItems = 6): string[] {
    // Exclude the just-appended user entry for the active prompt itself.
    const prior = this.feed.slice(0, -1).slice(-maxItems);
    return prior.map((entry) => {
      const toolSummary =
        entry.tools.length > 0
          ? ` | tools: ${entry.tools
              .slice(-6)
              .map(
                (t) =>
                  `${t.tool}${t.summary ? `(${t.summary.slice(0, 40)})` : ''}[${t.ok === false ? 'FAILED' : t.ok === true ? 'ok' : 'running'}]`,
              )
              .join(', ')}`
          : '';
      const textSnippet = entry.text.trim().replace(/\s+/g, ' ').slice(0, 220);
      const header = entry.subtitle ? `${entry.title} (${entry.subtitle})` : entry.title;
      return `- [${entry.kind}] ${header}${toolSummary}${textSnippet ? `: ${textSnippet}` : ''}`;
    });
  }

  private async runAnswerStep(): Promise<void> {
    if (!this.activeTask) return;
    this.phase = 'planning';
    this.pendingStep = 'answer';
    this.emit();

    const git = await this.gitContext().catch(() => ({}));
    const slot = this.config.planner;
    const prompt = buildAnswerPrompt(this.activeTask, git, this.getRecentActivityLines());

    const result = await this.executeProviderTurn({
      role: 'planner',
      slot,
      prompt,
      systemPrompt: QA_SYSTEM_PROMPT,
      resumeSessionId: this.resumableSession(slot, 'planner'),
      feedKind: 'planner',
      title: 'Quick Answer',
    });

    if (await this.handleTurnFailure(result, 'planner', 'answer')) {
      return;
    }

    this.lastImplementerSummary = result.text;
    this.phase = 'completed';
    this.activeRole = null;
    this.activeSlot = null;
    this.activeResolvedEffort = null;
    this.pendingStep = null;
    await this.recordRunOutcome('completed', result.text.slice(0, 240));
    this.emit();
  }

  private async runDirectStep(): Promise<void> {
    if (!this.activeTask) return;
    this.phase = 'implementing';
    this.pendingStep = 'direct';
    this.emit();

    const git = await this.gitContext().catch(() => ({}));
    const slot = this.config.implementer;
    if (
      isGitOperation(this.activeTask) &&
      slot.provider !== 'claude' &&
      this.config.implementerPermissionPolicy !== 'full-access'
    ) {
      this.pushSystemMessage(
        'Sandboxed Git',
        `The ${slot.provider} sandbox can block git commits and pushes. If that happens, use a Claude Implementer or opt in with /permissions full-access.`,
      );
    }
    if (!this.workTreeBaseline && !(await this.captureBaseline())) return;

    const prompt = buildDirectPrompt(this.activeTask, git, this.getRecentActivityLines(4));

    const result = await this.executeProviderTurn({
      role: 'implementer',
      slot,
      prompt,
      systemPrompt: DIRECT_SYSTEM_PROMPT,
      resumeSessionId: this.resumableSession(slot, 'implementer'),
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
    this.activeResolvedEffort = null;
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
      resumeSessionId: this.resumableSession(slot, 'planner'),
      feedKind: 'planner',
      title: 'Planner',
      preview: this.config.mode !== 'plan-only',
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
      this.activeResolvedEffort = null;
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
    this.activeResolvedEffort = null;
    this.pendingStep = null;
    this.appendFeed({
      kind: 'gate',
      title: 'Plan Ready for Review',
      text: `Saved to ${this.activePlan.filePath}`,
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
      resumeSessionId: this.resumableSession(slot, 'planner'),
      feedKind: 'planner',
      title: 'Planner (Revision)',
      preview: true,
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
    this.activeResolvedEffort = null;
    this.pendingStep = null;
    this.appendFeed({
      kind: 'gate',
      title: 'Revised Plan Ready for Review',
      text: `Saved to ${this.activePlan.filePath}`,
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

    if (!(await this.captureBaseline())) return;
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
      resumeSessionId: this.resumableSession(slot, 'implementer'),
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
    this.activeResolvedEffort = null;
    this.pendingStep = null;
    await this.recordRunOutcome('completed', result.text.slice(0, 240));
    this.emit();
  }

  async runReviewPass(): Promise<void> {
    if (!this.activePlan || !this.activeTask || this.isRunning) return;

    this.phase = 'reviewing';
    this.pendingStep = 'reviewing';
    this.emit();

    let diff: string | undefined;
    const ready = await this.runBetweenTurns(async () => {
      if (this.workTreeBaseline) diff = await this.workTree.diffSince(this.workTreeBaseline);
      diff ??= (await this.gitContext()).diff;
    });
    if (!ready) return;

    const slot = this.config.planner;
    const prompt = buildReviewerPrompt(
      this.activeTask,
      this.activePlan.content,
      diff ?? '',
      this.lastImplementerSummary ?? '',
    );

    const result = await this.executeProviderTurn({
      role: 'reviewer',
      slot,
      prompt,
      systemPrompt: REVIEWER_SYSTEM_PROMPT,
      resumeSessionId: this.resumableSession(slot, 'reviewer'),
      feedKind: 'reviewer',
      title: 'Planner Verification Review',
    });

    if (await this.handleTurnFailure(result, 'reviewer', 'reviewing')) {
      return;
    }

    const verdict = parseReviewVerdict(result.text);
    if (verdict === 'approved') {
      await this.finishRun('completed', result.text);
      return;
    }

    if (verdict === 'changes_required' && this.fixRound < MAX_FIX_ROUNDS) {
      this.reviewFindings = result.text;
      this.fixRequestedByUser = false;
      this.fixRound += 1;
      await this.runFixStep();
      return;
    }

    this.appendFeed({
      kind: 'error',
      title: 'Review Not Approved',
      text:
        verdict === 'unclear'
          ? 'The reviewer gave no clear APPROVED or CHANGES REQUIRED verdict. Read its report above before relying on these changes.'
          : `The reviewer still requires changes after ${MAX_FIX_ROUNDS} fix rounds. Its open findings are above.`,
      tools: [],
    });
    await this.finishRun('needs_attention', result.text);
  }

  private async runFixStep(): Promise<void> {
    if (!this.activePlan || !this.activeTask || !this.reviewFindings) return;

    this.phase = 'implementing';
    this.pendingStep = 'fixing';
    this.emit();

    const slot = this.config.implementer;
    const result = await this.executeProviderTurn({
      role: 'implementer',
      slot,
      prompt: buildFixPrompt(
        this.activeTask,
        this.activePlan.filePath,
        this.activePlan.content,
        this.reviewFindings,
        this.fixRequestedByUser ? 'user' : 'reviewer',
      ),
      systemPrompt: IMPLEMENTER_SYSTEM_PROMPT,
      resumeSessionId: this.resumableSession(slot, 'implementer'),
      feedKind: 'implementer',
      title: this.fixRequestedByUser ? 'Implementer (Your Changes)' : 'Implementer (Review Fixes)',
      routeNote: this.fixRequestedByUser
        ? undefined
        : `fix round ${this.fixRound}/${MAX_FIX_ROUNDS}`,
    });

    if (await this.handleTurnFailure(result, 'implementer', 'fixing')) {
      return;
    }

    this.lastImplementerSummary = result.text;
    if (this.fixRequestedByUser && !this.config.reviewPass) {
      await this.finishRun('completed', result.text);
      return;
    }
    await this.runReviewPass();
  }

  async compactSession(options?: {
    focus?: string;
    fast?: boolean;
  }): Promise<CompactionResult | null> {
    if (this.isRunning) return null;

    const clearedProviders = listSessionProviders(this.session);
    const turnsCompacted = this.feed.length;
    const git: { branch?: string; status?: string; diff?: string } = await this.gitContext().catch(
      () => ({}),
    );

    const transcriptParts: string[] = [];
    if (this.session.compactedContext) {
      transcriptParts.push(`## Prior Compacted Context\n${this.session.compactedContext}`);
    }
    if (git.branch || git.status) {
      transcriptParts.push(
        `## Git State\nBranch: ${git.branch ?? 'unknown'}\n${git.status ? `Status:\n${git.status}` : ''}`,
      );
    }
    if (this.activePlan) {
      transcriptParts.push(
        `## Active Plan (${this.activePlan.status})\nPath: ${this.activePlan.filePath}\nTask: ${this.activePlan.task}`,
      );
    }
    if (this.session.runs.length > 0) {
      transcriptParts.push(
        `## Runs\n${this.session.runs
          .slice(-12)
          .map(
            (r) =>
              `- [${r.outcome}] ${r.task}${r.planPath ? ` (plan: ${r.planPath})` : ''}${r.summary ? ` -> ${r.summary}` : ''}`,
          )
          .join('\n')}`,
      );
    }
    if (this.feed.length > 0) {
      transcriptParts.push(
        `## Recent Transcript\n${this.feed
          .slice(-16)
          .map(
            (e) =>
              `### ${e.title}${e.subtitle ? ` (${e.subtitle})` : ''}\n${e.text.slice(0, 1200)}`,
          )
          .join('\n\n')}`,
      );
    }

    let summary = '';
    let usedAi = false;

    const hasHistory =
      this.feed.length > 0 ||
      this.session.runs.length > 0 ||
      clearedProviders.length > 0 ||
      Boolean(this.session.compactedContext);

    if (!options?.fast && hasHistory) {
      const slot = this.config.planner;
      this.phase = 'planning';
      this.emit();
      const result = await this.executeProviderTurn({
        role: 'planner',
        slot,
        prompt: buildCompactionPrompt(transcriptParts.join('\n\n'), options?.focus),
        systemPrompt: COMPACT_SYSTEM_PROMPT,
        resumeSessionId: undefined,
        feedKind: 'system',
        title: 'Compacting Session',
        routeNote: 'low-effort summary',
        overrideEffort: 'low',
        skipCompactedContext: true,
      });

      if (!result.error && !result.rateLimited && result.text.trim().length > 0) {
        summary = result.text.trim();
        usedAi = true;
      }
    }

    if (!summary) {
      summary = buildDeterministicCompaction({
        sessionId: this.session.id,
        branch: git.branch,
        status: git.status,
        focus: options?.focus,
        activePlanPath: this.activePlan?.filePath,
        runs: this.session.runs,
        recentEntries: this.feed.map((e) => ({ kind: e.kind, title: e.title, text: e.text })),
      });
    }

    const artifactPath = await saveCompactionArtifact(this.cwd, this.session.id, summary);
    this.session = applySessionCompaction(this.session, summary);
    await saveWorkspaceSession(this.cwd, this.session).catch(() => undefined);

    this.phase = 'idle';
    this.activeRole = null;
    this.activeSlot = null;
    this.activeResolvedEffort = null;
    this.pendingStep = null;
    this.rateLimitInfo = null;
    this.feed = [];
    this.feedEpoch += 1;

    const resetList = clearedProviders.length > 0 ? clearedProviders.join(', ') : 'none linked yet';
    this.appendFeed({
      kind: 'system',
      title: 'Session Compacted',
      subtitle: `${usedAi ? 'AI summary' : 'fast local summary'} · reset: ${resetList}`,
      text: [
        `Compacted ${turnsCompacted} feed entries and reset native provider contexts (${resetList}).`,
        `Saved summary to ${artifactPath} (${summary.length} chars) — injected once on each provider's next turn.`,
        '',
        summary,
      ].join('\n'),
      tools: [],
    });

    return {
      summary,
      artifactPath,
      clearedProviders,
      turnsCompacted,
      usedAi,
    };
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
    // Must run before the active task is cleared, or there is nothing left to record.
    await this.recordRunOutcome('cancelled', 'Plan cancelled at approval gate');
    this.phase = 'idle';
    this.activePlan = null;
    this.activeTask = null;
    this.activeRouting = null;
    this.activeResolvedEffort = null;
    this.pendingStep = null;
    this.rateLimitInfo = null;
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
      case 'answer':
        await this.runAnswerStep();
        break;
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
      case 'fixing':
        await this.runFixStep();
        break;
      case 'direct':
        await this.runDirectStep();
        break;
    }
  }
}

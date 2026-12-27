export type ProviderId = 'claude' | 'codex' | 'antigravity';

export type EffortLevel = 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export type EffortSetting = 'auto' | EffortLevel;

export type AgentRole = 'planner' | 'implementer' | 'reviewer';

export type ExecutionMode = 'gated' | 'auto' | 'plan-only' | 'direct';

export type TaskRoute = 'answer' | 'direct' | 'orchestrate';

export type TaskComplexity = 'trivial' | 'low' | 'medium' | 'high' | 'max';

export interface TaskRoutingDecision {
  route: TaskRoute;
  complexity: TaskComplexity;
  reason: string;
  forced: boolean;
}

export type ImplementerPermissionPolicy = 'auto' | 'accept-edits' | 'edits-only';

export interface ModelDescriptor {
  provider: ProviderId;
  id: string;
  label: string;
  description: string;
  tier: 'flagship' | 'balanced' | 'fast';
  supportedEfforts: EffortLevel[];
  defaultEffort: EffortLevel;
  source: 'discovered' | 'builtin' | 'custom';
}

export interface SlotConfig {
  provider: ProviderId;
  model: string;
  effort: EffortSetting;
}

export interface QuotaInfo {
  provider: ProviderId;
  summary: string;
  fiveHourRemainingPercent?: number;
  fiveHourUsedPercent?: number;
  fiveHourResetsAt?: string;
  fiveHourResetLabel?: string;
  weeklyRemainingPercent?: number;
  weeklyResetsAt?: string;
  fiveHourRemaining?: string;
  weeklyRemaining?: string;
  raw?: string;
  fetchedAt: string;
}

export interface ProviderStatus {
  id: ProviderId;
  displayName: string;
  binaryName: string;
  installed: boolean;
  binaryPath?: string;
  version?: string;
  authenticated: boolean;
  authDetail?: string;
  loginCommand: string;
  installHint: string;
  quota?: QuotaInfo | null;
  rateLimitedUntil?: string;
  error?: string;
}

export interface UsageMetrics {
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
}

export type NormalizedEvent =
  | { type: 'session_init'; provider: ProviderId; sessionId: string }
  | { type: 'thinking'; provider: ProviderId; text: string }
  | { type: 'text_delta'; provider: ProviderId; text: string }
  | { type: 'tool_use'; provider: ProviderId; tool: string; summary: string }
  | { type: 'tool_result'; provider: ProviderId; tool: string; ok: boolean; summary: string }
  | { type: 'usage'; provider: ProviderId; usage: UsageMetrics }
  | { type: 'quota_update'; provider: ProviderId; quota: QuotaInfo }
  | { type: 'rate_limited'; provider: ProviderId; message: string; retryAfterText?: string }
  | { type: 'done'; provider: ProviderId; finalText?: string }
  | { type: 'error'; provider: ProviderId; message: string };

export interface ProviderRunRequest {
  role: AgentRole;
  model: string;
  effort: EffortLevel;
  prompt: string;
  cwd: string;
  sessionId?: string;
  systemPrompt?: string;
  permissionPolicy?: ImplementerPermissionPolicy;
}

export interface ProviderRunResult {
  provider: ProviderId;
  model: string;
  effort: EffortLevel;
  role: AgentRole;
  text: string;
  sessionId?: string;
  usage?: UsageMetrics;
  durationMs: number;
  rateLimited: boolean;
  retryAfterText?: string;
  exitCode: number | null;
  error?: string;
}

export type OrchestrationPhase =
  | 'idle'
  | 'planning'
  | 'awaiting_approval'
  | 'implementing'
  | 'reviewing'
  | 'rate_limited'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface PlanArtifact {
  id: string;
  slug: string;
  filePath: string;
  createdAt: string;
  updatedAt: string;
  task: string;
  planner: SlotConfig;
  status: 'draft' | 'approved' | 'implemented' | 'cancelled';
  content: string;
}

export interface OrchestrationRunRecord {
  id: string;
  startedAt: string;
  finishedAt?: string;
  task: string;
  mode: ExecutionMode;
  route?: TaskRoute;
  resolvedEffort?: EffortLevel;
  planner: SlotConfig;
  implementer: SlotConfig;
  planPath?: string;
  outcome: 'completed' | 'failed' | 'cancelled' | 'rate_limited' | 'in_progress';
  summary?: string;
}

export interface WorkspaceSession {
  id: string;
  cwd: string;
  createdAt: string;
  updatedAt: string;
  providerSessions: Partial<Record<ProviderId, string>>;
  runs: OrchestrationRunRecord[];
  compactedContext?: string;
  compactedAt?: string;
  compactedCount?: number;
  compactedDeliveredTo?: ProviderId[];
}

export interface ProviderTelemetry {
  provider: ProviderId;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  totalDurationMs: number;
  lastUsedAt?: string;
  quota?: QuotaInfo;
  rateLimitedAt?: string;
  retryAfterText?: string;
}

export interface CustomModelEntry {
  provider: ProviderId;
  id: string;
  label?: string;
  supportedEfforts?: EffortLevel[];
  defaultEffort?: EffortLevel;
}

export interface OrchestratorConfig {
  version: 1;
  planner: SlotConfig;
  implementer: SlotConfig;
  mode: ExecutionMode;
  smartRouting: boolean;
  reviewPass: boolean;
  implementerPermissionPolicy: ImplementerPermissionPolicy;
  customModels: CustomModelEntry[];
}

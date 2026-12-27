import type {
  CustomModelEntry,
  ModelDescriptor,
  NormalizedEvent,
  ProviderId,
  ProviderRunRequest,
  ProviderRunResult,
  ProviderStatus,
  QuotaInfo,
  UsageMetrics,
} from '../types.js';

export interface BuiltCommand {
  command: string;
  args: string[];
  stdin?: string;
  outputFile?: string;
}

export interface StreamParserState {
  sessionId?: string;
  accumulatedText: string;
  lastError?: string;
  lastFailedTool?: string;
  needsParagraphBreak?: boolean;
  rateLimited: boolean;
  retryAfterText?: string;
  usage: UsageMetrics;
}

export function createInitialParserState(): StreamParserState {
  return {
    accumulatedText: '',
    rateLimited: false,
    usage: {},
  };
}

export interface ProviderAdapter {
  readonly id: ProviderId;
  readonly displayName: string;
  readonly binaryName: string;
  readonly loginCommand: string;
  readonly installHint: string;

  detect(): Promise<ProviderStatus>;
  listModels(customModels?: CustomModelEntry[]): Promise<ModelDescriptor[]>;
  getUsage(): Promise<QuotaInfo | null>;
  buildCommand(req: ProviderRunRequest): BuiltCommand;
  parseEventLine(line: string, state: StreamParserState): NormalizedEvent[];
  run(
    req: ProviderRunRequest,
    onEvent: (event: NormalizedEvent) => void,
    signal?: AbortSignal,
  ): Promise<ProviderRunResult>;
}

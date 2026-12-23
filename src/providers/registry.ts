import type {
  CustomModelEntry,
  ModelDescriptor,
  ProviderId,
  ProviderStatus,
  QuotaInfo,
} from '../types.js';
import { AntigravityAdapter } from './antigravity.js';
import { ClaudeAdapter } from './claude.js';
import { CodexAdapter } from './codex.js';
import type { ProviderAdapter } from './types.js';

export class ProviderRegistry {
  private readonly adapters = new Map<ProviderId, ProviderAdapter>();

  constructor(adapters?: ProviderAdapter[]) {
    const list = adapters ?? [new ClaudeAdapter(), new CodexAdapter(), new AntigravityAdapter()];
    for (const adapter of list) {
      this.adapters.set(adapter.id, adapter);
    }
  }

  getAdapter(id: ProviderId): ProviderAdapter {
    const adapter = this.adapters.get(id);
    if (!adapter) {
      throw new Error(`Unknown provider adapter: ${id}`);
    }
    return adapter;
  }

  getAllAdapters(): ProviderAdapter[] {
    return Array.from(this.adapters.values());
  }

  async detectAll(): Promise<ProviderStatus[]> {
    return Promise.all(this.getAllAdapters().map((adapter) => adapter.detect()));
  }

  async listAllModels(customModels?: CustomModelEntry[]): Promise<ModelDescriptor[]> {
    const groups = await Promise.all(
      this.getAllAdapters().map((adapter) => adapter.listModels(customModels)),
    );
    return groups.flat();
  }

  async getAllUsage(): Promise<Partial<Record<ProviderId, QuotaInfo | null>>> {
    const entries = await Promise.all(
      this.getAllAdapters().map(async (adapter) => [adapter.id, await adapter.getUsage()] as const),
    );
    return Object.fromEntries(entries) as Partial<Record<ProviderId, QuotaInfo | null>>;
  }
}

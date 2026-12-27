import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import type { OrchestratorConfig, ProviderId, ProviderStatus, SlotConfig } from '../types.js';

const providerIdSchema = z.enum(['claude', 'codex', 'antigravity']);
const effortLevelSchema = z.enum(['none', 'low', 'medium', 'high', 'xhigh', 'max']);
const effortSettingSchema = z.enum(['auto', 'none', 'low', 'medium', 'high', 'xhigh', 'max']);
const executionModeSchema = z.enum(['gated', 'auto', 'plan-only', 'direct']);
// 'auto' and 'accept-edits' are pre-release names. 'auto' was the default rather than a choice, so
// neither one counts as opting in to full access.
const permissionPolicySchema = z
  .enum(['sandboxed', 'edits-only', 'full-access', 'auto', 'accept-edits'])
  .transform((policy) => (policy === 'auto' || policy === 'accept-edits' ? 'sandboxed' : policy));

const slotConfigSchema = z.object({
  provider: providerIdSchema,
  model: z.string().min(1),
  effort: effortSettingSchema,
});

const customModelSchema = z.object({
  provider: providerIdSchema,
  id: z.string().min(1),
  label: z.string().optional(),
  supportedEfforts: z.array(effortLevelSchema).optional(),
  defaultEffort: effortLevelSchema.optional(),
});

export const orchestratorConfigSchema = z.object({
  version: z.literal(1).default(1),
  planner: slotConfigSchema,
  implementer: slotConfigSchema,
  mode: executionModeSchema.default('gated'),
  smartRouting: z.boolean().default(true),
  reviewPass: z.boolean().default(false),
  implementerPermissionPolicy: permissionPolicySchema.default('sandboxed'),
  theme: z.enum(['dark', 'light', 'ocean', 'mono']).default('dark'),
  notifications: z.boolean().default(true),
  customModels: z.array(customModelSchema).default([]),
});

const LEGACY_CLAUDE_ALIASES: Record<string, string> = {
  fable: 'claude-fable-5-2',
  opus: 'claude-opus-5-6',
  sonnet: 'claude-sonnet-5-6',
  haiku: 'claude-haiku-5-5',
};

export function normalizeSlotConfig(slot: SlotConfig): SlotConfig {
  if (slot.provider === 'claude') {
    const mapped = LEGACY_CLAUDE_ALIASES[slot.model.toLowerCase()];
    if (mapped) {
      return { ...slot, model: mapped };
    }
  }
  return slot;
}

export const DEFAULT_SLOTS_BY_PROVIDER: Record<
  ProviderId,
  { planner: SlotConfig; implementer: SlotConfig }
> = {
  claude: {
    planner: { provider: 'claude', model: 'claude-opus-5-6', effort: 'auto' },
    implementer: { provider: 'claude', model: 'claude-sonnet-5-6', effort: 'auto' },
  },
  codex: {
    planner: { provider: 'codex', model: 'gpt-6.3-astra', effort: 'auto' },
    implementer: { provider: 'codex', model: 'gpt-6.2-sol', effort: 'auto' },
  },
  antigravity: {
    planner: { provider: 'antigravity', model: 'gemini-4-neon-high', effort: 'auto' },
    implementer: { provider: 'antigravity', model: 'gemini-4-carbon-medium', effort: 'auto' },
  },
};

export function getDefaultConfig(): OrchestratorConfig {
  return {
    version: 1,
    planner: { ...DEFAULT_SLOTS_BY_PROVIDER.claude.planner },
    implementer: { ...DEFAULT_SLOTS_BY_PROVIDER.codex.implementer },
    mode: 'gated',
    smartRouting: true,
    reviewPass: false,
    implementerPermissionPolicy: 'sandboxed',
    theme: 'dark',
    notifications: true,
    customModels: [],
  };
}

export function getConfigDir(homeDir: string = os.homedir()): string {
  return path.join(homeDir, '.orchestrator-agent');
}

export function getConfigPath(homeDir: string = os.homedir()): string {
  return path.join(getConfigDir(homeDir), 'config.json');
}

export interface LoadedConfig {
  config: OrchestratorConfig;
  existed: boolean;
  /** Why the saved file could not be used. `config` then holds defaults; the file is untouched. */
  issue?: string;
}

function describeConfigError(err: unknown): string {
  if (err instanceof z.ZodError) {
    return err.issues.map((i) => `${i.path.join('.') || 'config'}: ${i.message}`).join('; ');
  }
  return err instanceof Error ? err.message : String(err);
}

export async function loadConfig(configPath: string = getConfigPath()): Promise<LoadedConfig> {
  try {
    const raw = await fs.readFile(configPath, 'utf8');
    // Windows editors and PowerShell may add a byte order mark, which JSON.parse rejects.
    const parsed = orchestratorConfigSchema.parse(JSON.parse(raw.replace(/^\uFEFF/, '')));
    return {
      config: {
        ...parsed,
        planner: normalizeSlotConfig(parsed.planner),
        implementer: normalizeSlotConfig(parsed.implementer),
      },
      existed: true,
    };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { config: getDefaultConfig(), existed: false };
    }
    return { config: getDefaultConfig(), existed: true, issue: describeConfigError(err) };
  }
}

/** Saves the config. An existing file that cannot be read as valid config is backed up first. */
export async function saveConfig(
  config: OrchestratorConfig,
  configPath: string = getConfigPath(),
): Promise<{ backupPath?: string }> {
  const validated = orchestratorConfigSchema.parse(config);
  await fs.mkdir(path.dirname(configPath), { recursive: true });

  let backupPath: string | undefined;
  if ((await loadConfig(configPath)).issue) {
    const { dir, name, ext } = path.parse(configPath);
    backupPath = path.join(dir, `${name}.invalid-${Date.now()}${ext}`);
    // Let a failed backup abort the save: never replace settings that were not preserved.
    await fs.copyFile(configPath, backupPath);
  }

  await fs.writeFile(configPath, `${JSON.stringify(validated, null, 2)}\n`, 'utf8');
  return { backupPath };
}

/**
 * Picks smart default Planner & Implementer slots from the providers actually installed
 * and authenticated on the user's machine—always preferring two distinct providers when
 * >= 2 are connected so 5-hour limits stay separate out of the box.
 */
export function pickSmartDefaults(statuses: ProviderStatus[]): {
  planner: SlotConfig;
  implementer: SlotConfig;
} {
  const ready = statuses.filter((s) => s.installed && s.authenticated);
  const installed = statuses.filter((s) => s.installed);
  const pool = ready.length > 0 ? ready : installed;

  if (pool.length === 0) {
    return {
      planner: { ...DEFAULT_SLOTS_BY_PROVIDER.claude.planner },
      implementer: { ...DEFAULT_SLOTS_BY_PROVIDER.codex.implementer },
    };
  }

  const plannerPriority: ProviderId[] = ['claude', 'antigravity', 'codex'];
  const implPriority: ProviderId[] = ['codex', 'antigravity', 'claude'];

  const poolIds = new Set(pool.map((p) => p.id));
  const plannerId = plannerPriority.find((id) => poolIds.has(id)) ?? pool[0]!.id;
  const implementerId =
    implPriority.find((id) => poolIds.has(id) && id !== plannerId) ??
    implPriority.find((id) => poolIds.has(id)) ??
    plannerId;

  return {
    planner: { ...DEFAULT_SLOTS_BY_PROVIDER[plannerId].planner },
    implementer: { ...DEFAULT_SLOTS_BY_PROVIDER[implementerId].implementer },
  };
}

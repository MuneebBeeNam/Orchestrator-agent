import type { CustomModelEntry, EffortLevel, ModelDescriptor, ProviderId } from '../types.js';

export const BUILTIN_MODELS: ModelDescriptor[] = [
  // Claude Pro / Max
  {
    provider: 'claude',
    id: 'opus',
    label: 'Claude Opus (Latest)',
    description: 'Flagship Anthropic reasoning & architecture model (Opus 4.6 alias)',
    tier: 'flagship',
    supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'high',
    source: 'builtin',
  },
  {
    provider: 'claude',
    id: 'sonnet',
    label: 'Claude Sonnet (Latest)',
    description: 'Balanced high-speed coding & planning model (Sonnet 4.6 alias)',
    tier: 'balanced',
    supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'medium',
    source: 'builtin',
  },
  {
    provider: 'claude',
    id: 'haiku',
    label: 'Claude Haiku (Latest)',
    description: 'Fast lightweight Claude model for quick edits and checks',
    tier: 'fast',
    supportedEfforts: ['low', 'medium', 'high'],
    defaultEffort: 'low',
    source: 'builtin',
  },

  // OpenAI Codex (ChatGPT Plus / Pro)
  {
    provider: 'codex',
    id: 'gpt-5.4',
    label: 'GPT-5.4',
    description: 'Flagship OpenAI Codex coding & reasoning model',
    tier: 'flagship',
    supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'high',
    source: 'builtin',
  },
  {
    provider: 'codex',
    id: 'gpt-5.3-codex',
    label: 'GPT-5.3 Codex',
    description: 'Dedicated high-throughput code implementation model',
    tier: 'balanced',
    supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'medium',
    source: 'builtin',
  },
  {
    provider: 'codex',
    id: 'gpt-5.4-mini',
    label: 'GPT-5.4 Mini',
    description: 'Fast, quota-friendly Codex model for routine implementation',
    tier: 'fast',
    supportedEfforts: ['low', 'medium', 'high'],
    defaultEffort: 'low',
    source: 'builtin',
  },
  {
    provider: 'codex',
    id: 'o3',
    label: 'o3 Reasoning',
    description: 'Deep step-by-step OpenAI reasoning model',
    tier: 'flagship',
    supportedEfforts: ['low', 'medium', 'high'],
    defaultEffort: 'high',
    source: 'builtin',
  },

  // Google Antigravity (Google AI Pro / Ultra / Team)
  {
    provider: 'antigravity',
    id: 'gemini-4-neon-high',
    label: 'Gemini 4 Neon (High)',
    description: 'Flagship Google Antigravity reasoning & architecture model',
    tier: 'flagship',
    supportedEfforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'high',
    source: 'builtin',
  },
  {
    provider: 'antigravity',
    id: 'gemini-4-carbon-medium',
    label: 'Gemini 4 Carbon (Medium)',
    description: 'Frontier balanced Gemini coding & implementation model',
    tier: 'balanced',
    supportedEfforts: ['none', 'low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'medium',
    source: 'builtin',
  },
  {
    provider: 'antigravity',
    id: 'gemini-4-hydrogen-low',
    label: 'Gemini 4 Hydrogen (Low)',
    description: 'Fast high-quota Gemini executor model available on all plans',
    tier: 'fast',
    supportedEfforts: ['none', 'low', 'medium', 'high'],
    defaultEffort: 'low',
    source: 'builtin',
  },
];

const DEFAULT_CUSTOM_EFFORTS: EffortLevel[] = ['low', 'medium', 'high'];

export function getBuiltinModelsForProvider(provider: ProviderId): ModelDescriptor[] {
  return BUILTIN_MODELS.filter((m) => m.provider === provider).map((m) => ({
    ...m,
    supportedEfforts: [...m.supportedEfforts],
  }));
}

export function mergeCustomModels(
  base: ModelDescriptor[],
  provider: ProviderId,
  customModels?: CustomModelEntry[],
): ModelDescriptor[] {
  const byId = new Map<string, ModelDescriptor>();
  for (const model of base) {
    byId.set(model.id.toLowerCase(), model);
  }

  for (const entry of customModels ?? []) {
    if (entry.provider !== provider) continue;
    const key = entry.id.toLowerCase();
    if (byId.has(key)) continue;
    byId.set(key, {
      provider,
      id: entry.id,
      label: entry.label ?? entry.id,
      description: 'Custom user-configured model',
      tier: 'balanced',
      supportedEfforts: entry.supportedEfforts ?? [...DEFAULT_CUSTOM_EFFORTS],
      defaultEffort: entry.defaultEffort ?? 'medium',
      source: 'custom',
    });
  }

  return Array.from(byId.values());
}

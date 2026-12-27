import type { CustomModelEntry, EffortLevel, ModelDescriptor, ProviderId } from '../types.js';

export const BUILTIN_MODELS: ModelDescriptor[] = [
  // Claude Pro / Max
  {
    provider: 'claude',
    id: 'claude-fable-5-2',
    label: 'Claude Fable 5.2',
    description: 'Frontier Anthropic long-horizon reasoning & complex architecture model',
    tier: 'flagship',
    supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'high',
    source: 'builtin',
  },
  {
    provider: 'claude',
    id: 'claude-opus-5-6',
    label: 'Claude Opus 5.6',
    description: 'Flagship Anthropic architecture, planning & deep coding model',
    tier: 'flagship',
    supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'high',
    source: 'builtin',
  },
  {
    provider: 'claude',
    id: 'claude-sonnet-5-6',
    label: 'Claude Sonnet 5.6',
    description: 'Balanced high-speed coding, planning & implementation model',
    tier: 'balanced',
    supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'medium',
    source: 'builtin',
  },
  {
    provider: 'claude',
    id: 'claude-haiku-5-5',
    label: 'Claude Haiku 5.5',
    description: 'Fast lightweight Claude model for quick answers, edits & checks',
    tier: 'fast',
    supportedEfforts: ['low', 'medium', 'high'],
    defaultEffort: 'low',
    source: 'builtin',
  },

  // OpenAI Codex (ChatGPT Plus / Pro) — fallback when `codex debug models` is offline
  {
    provider: 'codex',
    id: 'gpt-6.3-astra',
    label: 'GPT-6.3-Astra',
    description: 'Flagship OpenAI Codex model for complex architecture & coding',
    tier: 'flagship',
    supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'high',
    source: 'builtin',
  },
  {
    provider: 'codex',
    id: 'gpt-6.2-astra',
    label: 'GPT-6.2-Astra',
    description: 'High-capability OpenAI Codex reasoning & coding model',
    tier: 'flagship',
    supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'high',
    source: 'builtin',
  },
  {
    provider: 'codex',
    id: 'gpt-6.2-sol',
    label: 'GPT-6.2-Sol',
    description: 'Fast, go-to OpenAI Codex model for everyday coding & implementation',
    tier: 'balanced',
    supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'medium',
    source: 'builtin',
  },
  {
    provider: 'codex',
    id: 'gpt-6.1-terra',
    label: 'GPT-6.1 Terra',
    description: 'Efficient OpenAI Codex model for visual understanding & computer use',
    tier: 'balanced',
    supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'medium',
    source: 'builtin',
  },
  {
    provider: 'codex',
    id: 'gpt-6-luna',
    label: 'GPT-6-Luna',
    description: 'Fast, quota-friendly Codex model for routine tasks',
    tier: 'fast',
    supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'low',
    source: 'builtin',
  },

  // Google Antigravity (Google AI Pro / Ultra / Team)
  {
    provider: 'antigravity',
    id: 'gemini-4-neon-high',
    label: 'Gemini 4 Neon (High)',
    description: 'Flagship Google Antigravity reasoning & architecture model',
    tier: 'flagship',
    supportedEfforts: ['high'],
    defaultEffort: 'high',
    source: 'builtin',
  },
  {
    provider: 'antigravity',
    id: 'gemini-4-carbon-medium',
    label: 'Gemini 4 Carbon (Medium)',
    description: 'Frontier balanced Gemini coding & implementation model',
    tier: 'balanced',
    supportedEfforts: ['medium'],
    defaultEffort: 'medium',
    source: 'builtin',
  },
  {
    provider: 'antigravity',
    id: 'gemini-4-hydrogen-low',
    label: 'Gemini 4 Hydrogen (Low)',
    description: 'Fast high-quota Gemini executor model available on all plans',
    tier: 'fast',
    supportedEfforts: ['low'],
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

const CLAUDE_ALIAS_TO_ID: Record<string, string> = {
  fable: 'claude-fable-5-2',
  opus: 'claude-opus-5-6',
  sonnet: 'claude-sonnet-5-6',
  haiku: 'claude-haiku-5-5',
};

export function findModelDescriptor(
  models: ModelDescriptor[],
  provider: ProviderId,
  modelId: string,
): ModelDescriptor | undefined {
  const lower = modelId.toLowerCase();
  const normalized = provider === 'claude' ? (CLAUDE_ALIAS_TO_ID[lower] ?? lower) : lower;
  const search = (list: ModelDescriptor[]): ModelDescriptor | undefined =>
    list.find(
      (m) =>
        m.provider === provider &&
        (m.id.toLowerCase() === lower || m.id.toLowerCase() === normalized),
    );
  return search(models) ?? search(BUILTIN_MODELS);
}

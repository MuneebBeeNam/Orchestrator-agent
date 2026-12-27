import React, { useMemo, useState } from 'react';
import { Box, Text } from 'ink';
import { useKeys } from '../hooks/useKeys.js';
import type {
  EffortSetting,
  ModelDescriptor,
  ProviderId,
  ProviderStatus,
  SlotConfig,
} from '../../types.js';
import { useTheme } from '../theme.js';
import { KeyHints } from './KeyHints.js';

interface ModelPickerProps {
  models: ModelDescriptor[];
  statuses: ProviderStatus[];
  planner: SlotConfig;
  implementer: SlotConfig;
  initialRole?: 'planner' | 'implementer';
  terminalRows: number;
  onApply: (role: 'planner' | 'implementer', slot: SlotConfig) => void;
  onClose: () => void;
}

type ProviderFilter = 'all' | ProviderId;

const PROVIDER_LABEL: Record<ProviderId, string> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity',
};

const FILTER_TABS: Array<{ key: string; id: ProviderFilter; label: string }> = [
  { key: '1', id: 'all', label: 'All' },
  { key: '2', id: 'claude', label: 'Claude' },
  { key: '3', id: 'codex', label: 'Codex' },
  { key: '4', id: 'antigravity', label: 'Antigravity' },
];

export function ModelPicker({
  models,
  statuses,
  planner,
  implementer,
  initialRole = 'planner',
  terminalRows,
  onApply,
  onClose,
}: ModelPickerProps): React.ReactElement {
  const theme = useTheme();
  const [targetRole, setTargetRole] = useState<'planner' | 'implementer'>(initialRole);
  const [filter, setFilter] = useState<ProviderFilter>('all');
  const currentSlot = targetRole === 'planner' ? planner : implementer;

  const countsByFilter = useMemo(() => {
    const counts: Record<ProviderFilter, number> = {
      all: models.length,
      claude: 0,
      codex: 0,
      antigravity: 0,
    };
    for (const m of models) {
      counts[m.provider] += 1;
    }
    return counts;
  }, [models]);

  const filteredModels = useMemo(
    () => (filter === 'all' ? models : models.filter((m) => m.provider === filter)),
    [filter, models],
  );

  const initialIdx = Math.max(
    0,
    filteredModels.findIndex(
      (m) => m.provider === currentSlot.provider && m.id === currentSlot.model,
    ),
  );
  const [selectedIdx, setSelectedIdx] = useState(initialIdx);
  const [effortOverride, setEffortOverride] = useState<EffortSetting>(currentSlot.effort);

  const safeIdx = filteredModels.length > 0 ? Math.min(selectedIdx, filteredModels.length - 1) : 0;
  const selectedModel = filteredModels[safeIdx] ?? filteredModels[0];

  const validEfforts = useMemo<EffortSetting[]>(
    () => ['auto', ...(selectedModel?.supportedEfforts ?? ['low', 'medium', 'high'])],
    [selectedModel],
  );
  const effectiveEffort: EffortSetting = validEfforts.includes(effortOverride)
    ? effortOverride
    : 'auto';

  const statusMap = useMemo(() => {
    const map = new Map<ProviderId, ProviderStatus>();
    for (const s of statuses) map.set(s.id, s);
    return map;
  }, [statuses]);

  const viewportSize = Math.max(5, Math.min(12, terminalRows - 16));
  const half = Math.floor(viewportSize / 2);
  const maxStart = Math.max(0, filteredModels.length - viewportSize);
  const windowStart = Math.max(0, Math.min(safeIdx - half, maxStart));
  const visibleSlice = filteredModels.slice(windowStart, windowStart + viewportSize);
  const hiddenAbove = windowStart;
  const hiddenBelow = Math.max(0, filteredModels.length - (windowStart + visibleSlice.length));

  useKeys((input, key) => {
    if (key.escape || input.toLowerCase() === 'q') {
      onClose();
      return;
    }

    const tabMatch = FILTER_TABS.find((t) => t.key === input);
    if (tabMatch) {
      setFilter(tabMatch.id);
      const nextList =
        tabMatch.id === 'all' ? models : models.filter((m) => m.provider === tabMatch.id);
      const nextSlot = targetRole === 'planner' ? planner : implementer;
      const idx = nextList.findIndex(
        (m) => m.provider === nextSlot.provider && m.id === nextSlot.model,
      );
      setSelectedIdx(idx >= 0 ? idx : 0);
      return;
    }

    if (key.tab) {
      const nextRole = targetRole === 'planner' ? 'implementer' : 'planner';
      setTargetRole(nextRole);
      const nextSlot = nextRole === 'planner' ? planner : implementer;
      const idx = filteredModels.findIndex(
        (m) => m.provider === nextSlot.provider && m.id === nextSlot.model,
      );
      if (idx >= 0) setSelectedIdx(idx);
      setEffortOverride(nextSlot.effort);
      return;
    }

    if (filteredModels.length === 0) return;

    if (key.upArrow || key.pageUp) {
      const step = key.pageUp ? Math.max(1, viewportSize - 1) : 1;
      const nextIdx = key.pageUp
        ? Math.max(0, safeIdx - step)
        : (safeIdx - 1 + filteredModels.length) % filteredModels.length;
      setSelectedIdx(nextIdx);
      const m = filteredModels[nextIdx];
      if (m && effectiveEffort !== 'auto' && !m.supportedEfforts.includes(effectiveEffort)) {
        setEffortOverride('auto');
      }
      return;
    }

    if (key.downArrow || key.pageDown) {
      const step = key.pageDown ? Math.max(1, viewportSize - 1) : 1;
      const nextIdx = key.pageDown
        ? Math.min(filteredModels.length - 1, safeIdx + step)
        : (safeIdx + 1) % filteredModels.length;
      setSelectedIdx(nextIdx);
      const m = filteredModels[nextIdx];
      if (m && effectiveEffort !== 'auto' && !m.supportedEfforts.includes(effectiveEffort)) {
        setEffortOverride('auto');
      }
      return;
    }

    if (key.leftArrow || key.rightArrow) {
      const idx = validEfforts.indexOf(effectiveEffort);
      const delta = key.rightArrow ? 1 : -1;
      const nextEffort =
        validEfforts[(idx + delta + validEfforts.length) % validEfforts.length] ?? 'auto';
      setEffortOverride(nextEffort);
      return;
    }

    if (key.return && selectedModel) {
      onApply(targetRole, {
        provider: selectedModel.provider,
        model: selectedModel.id,
        effort: effectiveEffort,
      });
      onClose();
    }
  });

  const roles = [
    { id: 'planner' as const, label: 'Planner', slot: planner, color: theme.planner },
    {
      id: 'implementer' as const,
      label: 'Implementer',
      slot: implementer,
      color: theme.implementer,
    },
  ];
  const labelWidth = Math.max(0, ...models.map((m) => m.label.length));
  const roleColor = targetRole === 'planner' ? theme.planner : theme.implementer;

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={roleColor} paddingX={1}>
      {roles.map((role) => {
        const active = role.id === targetRole;
        return (
          <Text key={role.id} wrap="truncate-end">
            <Text color={role.color}>{active ? '❯ ' : '  '}</Text>
            <Text bold={active} dimColor={!active} color={active ? role.color : undefined}>
              {role.label.padEnd(11)}
            </Text>{' '}
            <Text dimColor={!active}>
              {role.slot.model} ({role.slot.effort})
            </Text>
          </Text>
        );
      })}

      <Box marginTop={1}>
        <Text wrap="truncate-end">
          {FILTER_TABS.map((tab) => (
            <Text key={tab.id}>
              <Text
                bold={filter === tab.id}
                inverse={filter === tab.id}
                dimColor={filter !== tab.id}
              >
                {` ${tab.key} ${tab.label} `}
              </Text>{' '}
              <Text dimColor>{countsByFilter[tab.id]}</Text>{' '}
            </Text>
          ))}
        </Text>
      </Box>

      <Box flexDirection="column" marginTop={1}>
        <Text dimColor>{hiddenAbove > 0 ? `  ▲ ${hiddenAbove} more` : ' '}</Text>
        {visibleSlice.map((m, offset) => {
          const isSelected = windowStart + offset === safeIdx;
          const st = statusMap.get(m.provider);
          const connected = Boolean(st?.installed && st.authenticated);
          const usedBy = roles.filter(
            (r) => r.slot.provider === m.provider && r.slot.model === m.id,
          );
          return (
            <Text key={`${m.provider}:${m.id}`} wrap="truncate-end">
              <Text color={roleColor}>{isSelected ? '❯ ' : '  '}</Text>
              <Text dimColor>{PROVIDER_LABEL[m.provider].padEnd(11)}</Text>{' '}
              <Text
                bold={isSelected}
                color={isSelected ? roleColor : undefined}
                dimColor={!connected}
              >
                {m.label.padEnd(labelWidth)}
              </Text>{' '}
              <Text dimColor>{m.tier.padEnd(9)}</Text>{' '}
              {!connected && (
                <Text color={theme.warning}>
                  {st?.installed ? 'not signed in ' : 'not installed '}
                </Text>
              )}
              {usedBy.map((r) => (
                <Text key={r.id} color={r.color}>
                  ✓ {r.label}{' '}
                </Text>
              ))}
            </Text>
          );
        })}
        <Text dimColor>{hiddenBelow > 0 ? `  ▼ ${hiddenBelow} more` : ' '}</Text>
      </Box>

      {selectedModel && (
        <Box flexDirection="column">
          <Text dimColor wrap="truncate-end">
            {selectedModel.description}
          </Text>
          <Text wrap="truncate-end">
            <Text bold>Effort</Text>{' '}
            {validEfforts.map((level) => (
              <Text
                key={level}
                bold={level === effectiveEffort}
                inverse={level === effectiveEffort}
                dimColor={level !== effectiveEffort}
              >
                {` ${level} `}
              </Text>
            ))}
          </Text>
        </Box>
      )}

      <Box marginTop={1}>
        <KeyHints
          hints={[
            ['↑↓', 'Model'],
            ['←→', 'Effort'],
            ['Tab', 'Role'],
            ['1–4', 'Provider'],
            ['Enter', 'Save'],
            ['Esc', 'Close'],
          ]}
        />
      </Box>
    </Box>
  );
}

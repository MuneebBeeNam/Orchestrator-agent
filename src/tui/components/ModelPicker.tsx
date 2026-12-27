import React, { useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type {
  EffortSetting,
  ModelDescriptor,
  ProviderId,
  ProviderStatus,
  SlotConfig,
} from '../../types.js';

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

const PROVIDER_BADGE: Record<ProviderId, { label: string; color: string }> = {
  claude: { label: 'Claude', color: 'magenta' },
  codex: { label: 'Codex', color: 'green' },
  antigravity: { label: 'Agy', color: 'blue' },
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

  const viewportSize = Math.max(5, Math.min(12, terminalRows - 14));
  const half = Math.floor(viewportSize / 2);
  const maxStart = Math.max(0, filteredModels.length - viewportSize);
  const windowStart = Math.max(0, Math.min(safeIdx - half, maxStart));
  const visibleSlice = filteredModels.slice(windowStart, windowStart + viewportSize);
  const hiddenAbove = windowStart;
  const hiddenBelow = Math.max(0, filteredModels.length - (windowStart + visibleSlice.length));

  useInput((input, key) => {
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

  const rangeEnd = windowStart + visibleSlice.length;

  return (
    <Box
      flexDirection="column"
      width="100%"
      borderStyle="round"
      borderColor="magenta"
      paddingX={1}
      marginBottom={0}
    >
      <Box justifyContent="space-between">
        <Text bold color="magenta">
          Model &amp; Effort Picker{' '}
          <Text dimColor>
            (
            {filteredModels.length > 0
              ? `${windowStart + 1}–${rangeEnd} of ${filteredModels.length}`
              : '0'}
            )
          </Text>
        </Text>
        <Text dimColor>Tab: role · 1–4: provider · ↑/↓: select · ←/→: effort · Enter · Esc</Text>
      </Box>

      <Box gap={2}>
        <Text bold={targetRole === 'planner'} color={targetRole === 'planner' ? 'magenta' : 'gray'}>
          {targetRole === 'planner' ? '▸ ' : '  '}PLANNER ({planner.provider}:{planner.model} [
          {planner.effort}])
        </Text>
        <Text
          bold={targetRole === 'implementer'}
          color={targetRole === 'implementer' ? 'green' : 'gray'}
        >
          {targetRole === 'implementer' ? '▸ ' : '  '}IMPL ({implementer.provider}:
          {implementer.model} [{implementer.effort}])
        </Text>
      </Box>

      <Box gap={1} marginTop={0}>
        {FILTER_TABS.map((tab) => {
          const active = filter === tab.id;
          return (
            <Text
              key={tab.id}
              bold={active}
              color={active ? 'black' : 'gray'}
              backgroundColor={active ? 'cyan' : undefined}
            >
              {` [${tab.key}] ${tab.label} (${countsByFilter[tab.id]}) `}
            </Text>
          );
        })}
      </Box>

      <Box flexDirection="column" marginTop={1}>
        {hiddenAbove > 0 && <Text dimColor> ▲ {hiddenAbove} more above (press ↑ or 1–4)</Text>}
        {visibleSlice.map((m, offset) => {
          const idx = windowStart + offset;
          const isSelected = idx === safeIdx;
          const st = statusMap.get(m.provider);
          const connected = Boolean(st?.installed && st?.authenticated);
          const isPlanner = planner.provider === m.provider && planner.model === m.id;
          const isImpl = implementer.provider === m.provider && implementer.model === m.id;
          const badges = [isPlanner ? '[PLANNER]' : '', isImpl ? '[IMPL]' : '']
            .filter(Boolean)
            .join(' ');
          const pill = PROVIDER_BADGE[m.provider];

          return (
            <Box key={`${m.provider}:${m.id}`} justifyContent="space-between">
              <Text color={isSelected ? 'cyan' : connected ? 'white' : 'gray'} bold={isSelected}>
                {isSelected ? '❯ ' : '  '}
                <Text color={pill.color}>[{pill.label}]</Text> {m.label}{' '}
                <Text dimColor>({m.id})</Text>{' '}
                {badges ? <Text color="yellow">{badges}</Text> : null}
              </Text>
              <Text color={connected ? 'green' : 'gray'}>
                {connected ? '● ready' : st?.installed ? '○ login' : '○ missing'}
              </Text>
            </Box>
          );
        })}
        {hiddenBelow > 0 && <Text dimColor> ▼ {hiddenBelow} more below (press ↓ or 1–4)</Text>}
      </Box>

      {selectedModel && (
        <Box marginTop={1} flexDirection="column">
          <Text dimColor>{selectedModel.description}</Text>
          <Box gap={1}>
            <Text bold color="cyan">
              Effort:
            </Text>
            {validEfforts.map((lvl) => (
              <Text
                key={lvl}
                bold={lvl === effectiveEffort}
                color={lvl === effectiveEffort ? 'black' : 'white'}
                backgroundColor={lvl === effectiveEffort ? 'cyan' : undefined}
              >
                {` ${lvl} `}
              </Text>
            ))}
          </Box>
        </Box>
      )}
    </Box>
  );
}

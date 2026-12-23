import React, { useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type {
  EffortLevel,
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
  onApply: (role: 'planner' | 'implementer', slot: SlotConfig) => void;
  onClose: () => void;
}

const PROVIDER_LABELS: Record<ProviderId, string> = {
  claude: 'Claude Pro',
  codex: 'OpenAI Codex',
  antigravity: 'Google Antigravity',
};

export function ModelPicker({
  models,
  statuses,
  planner,
  implementer,
  initialRole = 'planner',
  onApply,
  onClose,
}: ModelPickerProps): React.ReactElement {
  const [targetRole, setTargetRole] = useState<'planner' | 'implementer'>(initialRole);
  const currentSlot = targetRole === 'planner' ? planner : implementer;

  const initialIdx = Math.max(
    0,
    models.findIndex((m) => m.provider === currentSlot.provider && m.id === currentSlot.model),
  );
  const [selectedIdx, setSelectedIdx] = useState(initialIdx);
  const [effortOverride, setEffortOverride] = useState<EffortLevel>(currentSlot.effort);

  const selectedModel = models[selectedIdx] ?? models[0];
  const validEfforts = useMemo<EffortLevel[]>(
    () => selectedModel?.supportedEfforts ?? ['low', 'medium', 'high'],
    [selectedModel],
  );
  const effectiveEffort: EffortLevel = validEfforts.includes(effortOverride)
    ? effortOverride
    : (selectedModel?.defaultEffort ?? 'medium');

  const statusMap = useMemo(() => {
    const map = new Map<ProviderId, ProviderStatus>();
    for (const s of statuses) map.set(s.id, s);
    return map;
  }, [statuses]);

  useInput((input, key) => {
    if (key.escape || input.toLowerCase() === 'q') {
      onClose();
      return;
    }

    if (key.tab) {
      const nextRole = targetRole === 'planner' ? 'implementer' : 'planner';
      setTargetRole(nextRole);
      const nextSlot = nextRole === 'planner' ? planner : implementer;
      const idx = models.findIndex(
        (m) => m.provider === nextSlot.provider && m.id === nextSlot.model,
      );
      if (idx >= 0) setSelectedIdx(idx);
      setEffortOverride(nextSlot.effort);
      return;
    }

    if (models.length === 0) return;

    if (key.upArrow) {
      const nextIdx = (selectedIdx - 1 + models.length) % models.length;
      setSelectedIdx(nextIdx);
      const m = models[nextIdx];
      if (m && !m.supportedEfforts.includes(effectiveEffort)) {
        setEffortOverride(m.defaultEffort);
      }
      return;
    }

    if (key.downArrow) {
      const nextIdx = (selectedIdx + 1) % models.length;
      setSelectedIdx(nextIdx);
      const m = models[nextIdx];
      if (m && !m.supportedEfforts.includes(effectiveEffort)) {
        setEffortOverride(m.defaultEffort);
      }
      return;
    }

    if (key.leftArrow || key.rightArrow) {
      const idx = validEfforts.indexOf(effectiveEffort);
      const delta = key.rightArrow ? 1 : -1;
      const nextEffort =
        validEfforts[(idx + delta + validEfforts.length) % validEfforts.length] ?? 'medium';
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

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor="magenta"
      paddingX={1}
      marginBottom={1}
    >
      <Box justifyContent="space-between">
        <Text bold color="magenta">
          Unified Model & Effort Picker
        </Text>
        <Text dimColor>
          Tab: switch role · ↑/↓: model · ←/→: effort · Enter: apply · Esc: close
        </Text>
      </Box>

      <Box marginY={0} gap={2}>
        <Text bold={targetRole === 'planner'} color={targetRole === 'planner' ? 'magenta' : 'gray'}>
          {targetRole === 'planner' ? '▸ ' : '  '}Assigning PLANNER ({planner.provider}:
          {planner.model} [{planner.effort}])
        </Text>
        <Text
          bold={targetRole === 'implementer'}
          color={targetRole === 'implementer' ? 'green' : 'gray'}
        >
          {targetRole === 'implementer' ? '▸ ' : '  '}Assigning IMPLEMENTER ({implementer.provider}:
          {implementer.model} [{implementer.effort}])
        </Text>
      </Box>

      <Box flexDirection="column" marginTop={1}>
        {models.map((m, idx) => {
          const isSelected = idx === selectedIdx;
          const st = statusMap.get(m.provider);
          const connected = Boolean(st?.installed && st?.authenticated);
          const isPlanner = planner.provider === m.provider && planner.model === m.id;
          const isImpl = implementer.provider === m.provider && implementer.model === m.id;
          const badges = [isPlanner ? '[PLANNER]' : '', isImpl ? '[IMPL]' : '']
            .filter(Boolean)
            .join(' ');

          return (
            <Box key={`${m.provider}:${m.id}`} justifyContent="space-between">
              <Text color={isSelected ? 'cyan' : connected ? 'white' : 'gray'} bold={isSelected}>
                {isSelected ? '❯ ' : '  '}
                {PROVIDER_LABELS[m.provider]} · {m.label} <Text dimColor>({m.id})</Text>{' '}
                {badges ? <Text color="yellow">{badges}</Text> : null}
              </Text>
              <Text color={connected ? 'green' : 'gray'}>
                {connected ? '● ready' : st?.installed ? '○ login needed' : '○ not installed'}
              </Text>
            </Box>
          );
        })}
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

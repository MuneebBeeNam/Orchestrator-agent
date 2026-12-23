import React, { useCallback, useEffect, useState } from 'react';
import { Box, Text, useApp, useInput } from 'ink';
import type { OrchestrationEngine, OrchestrationSnapshot } from '../orchestrator/engine.js';
import type { ProviderRegistry } from '../providers/registry.js';
import { saveConfig } from '../storage/config.js';
import { listPlanFiles, listWorkspaceSessions } from '../storage/sessions.js';
import type {
  EffortLevel,
  ExecutionMode,
  ModelDescriptor,
  ProviderStatus,
  SlotConfig,
} from '../types.js';
import { SLASH_COMMANDS, parseSlashCommand } from './commands.js';
import { ApprovalGate } from './components/ApprovalGate.js';
import { Feed } from './components/Feed.js';
import { Header } from './components/Header.js';
import { ModelPicker } from './components/ModelPicker.js';
import { PromptInput } from './components/PromptInput.js';
import { RateLimitBanner } from './components/RateLimitBanner.js';
import { StatusModal } from './components/StatusModal.js';

type ActiveOverlay = 'none' | 'models' | 'status';

export interface AppProps {
  cwd: string;
  engine: OrchestrationEngine;
  registry: ProviderRegistry;
  initialStatuses: ProviderStatus[];
  initialModels: ModelDescriptor[];
  onOpenExternalEditor?: (filePath: string) => Promise<void>;
}

const VALID_EFFORTS: EffortLevel[] = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];
const VALID_MODES: ExecutionMode[] = ['gated', 'auto', 'plan-only', 'direct'];

export function App({
  cwd,
  engine,
  registry,
  initialStatuses,
  initialModels,
  onOpenExternalEditor,
}: AppProps): React.ReactElement {
  const { exit } = useApp();
  const [snapshot, setSnapshot] = useState<OrchestrationSnapshot>(() => engine.getSnapshot());
  const [statuses, setStatuses] = useState<ProviderStatus[]>(initialStatuses);
  const [models, setModels] = useState<ModelDescriptor[]>(initialModels);
  const [overlay, setOverlay] = useState<ActiveOverlay>('none');
  const [pickerRole, setPickerRole] = useState<'planner' | 'implementer'>('planner');
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => engine.subscribe(setSnapshot), [engine]);

  useInput((input, key) => {
    if (key.ctrl && input === 'c') {
      if (snapshot.isRunning) {
        engine.abort();
      } else {
        exit();
      }
    }
  });

  const refreshProviders = useCallback(async () => {
    setRefreshing(true);
    try {
      const [nextStatuses, nextModels] = await Promise.all([
        registry.detectAll(),
        registry.listAllModels(snapshot.config.customModels),
      ]);
      setStatuses(nextStatuses);
      setModels(nextModels);
    } finally {
      setRefreshing(false);
    }
  }, [registry, snapshot.config.customModels]);

  const persistCurrentConfig = useCallback(
    async (nextConfig = engine.getSnapshot().config) => {
      await saveConfig(nextConfig).catch(() => undefined);
    },
    [engine],
  );

  const handleApplySlot = useCallback(
    (role: 'planner' | 'implementer', slot: SlotConfig) => {
      engine.setSlot(role, slot);
      engine.pushSystemMessage(
        `Updated ${role}`,
        `${role} is now ${slot.provider}:${slot.model} (${slot.effort})`,
      );
      void persistCurrentConfig();
    },
    [engine, persistCurrentConfig],
  );

  const handleSlashCommand = useCallback(
    async (raw: string) => {
      const parsed = parseSlashCommand(raw);
      if (!parsed) return;

      switch (parsed.command) {
        case '/models':
          setPickerRole(parsed.args[0]?.startsWith('imp') ? 'implementer' : 'planner');
          setOverlay('models');
          return;

        case '/effort': {
          const arg0 = parsed.args[0]?.toLowerCase();
          const arg1 = parsed.args[1]?.toLowerCase();
          if (!arg0) {
            setOverlay('models');
            return;
          }
          let target: 'planner' | 'implementer' = 'planner';
          let levelCandidate = arg0;
          if (arg0 === 'planner' || arg0 === 'plan') {
            target = 'planner';
            levelCandidate = arg1 ?? '';
          } else if (arg0 === 'impl' || arg0 === 'implementer') {
            target = 'implementer';
            levelCandidate = arg1 ?? '';
          }

          if (!VALID_EFFORTS.includes(levelCandidate as EffortLevel)) {
            engine.pushSystemMessage(
              'Invalid Effort',
              `Valid effort levels: ${VALID_EFFORTS.join(', ')}. Example: /effort planner xhigh`,
            );
            return;
          }

          const currentSlot =
            target === 'planner' ? snapshot.config.planner : snapshot.config.implementer;
          handleApplySlot(target, { ...currentSlot, effort: levelCandidate as EffortLevel });
          return;
        }

        case '/swap':
          engine.swapSlots();
          await persistCurrentConfig();
          return;

        case '/mode': {
          const nextMode = parsed.args[0]?.toLowerCase();
          if (!nextMode) {
            const idx = VALID_MODES.indexOf(snapshot.config.mode);
            const cycled = VALID_MODES[(idx + 1) % VALID_MODES.length] ?? 'gated';
            engine.updateConfig({ mode: cycled });
            engine.pushSystemMessage('Mode Updated', `Execution mode set to: ${cycled}`);
            await persistCurrentConfig();
            return;
          }
          if (!VALID_MODES.includes(nextMode as ExecutionMode)) {
            engine.pushSystemMessage('Invalid Mode', `Valid modes: ${VALID_MODES.join(', ')}`);
            return;
          }
          engine.updateConfig({ mode: nextMode as ExecutionMode });
          engine.pushSystemMessage('Mode Updated', `Execution mode set to: ${nextMode}`);
          await persistCurrentConfig();
          return;
        }

        case '/review': {
          const arg = parsed.args[0]?.toLowerCase();
          const nextVal =
            arg === 'on' || arg === 'true'
              ? true
              : arg === 'off' || arg === 'false'
                ? false
                : !snapshot.config.reviewPass;
          engine.updateConfig({ reviewPass: nextVal });
          engine.pushSystemMessage(
            'Verification Review Pass',
            `Post-implementation Planner diff review is now ${nextVal ? 'ON' : 'OFF'}.`,
          );
          await persistCurrentConfig();
          return;
        }

        case '/usage':
        case '/connect':
        case '/doctor':
          setOverlay('status');
          void refreshProviders();
          return;

        case '/sessions': {
          const sessions = await listWorkspaceSessions(cwd);
          const lines =
            sessions.length === 0
              ? ['No saved workspace sessions yet.']
              : sessions.slice(0, 8).map((s) => {
                  const providers = Object.keys(s.providerSessions).join(', ') || 'none';
                  return `• ${s.id} (${s.runs.length} runs, linked: ${providers}, updated ${s.updatedAt.slice(0, 19)})`;
                });
          engine.pushSystemMessage('Workspace Sessions (.orchestrator/sessions)', lines.join('\n'));
          return;
        }

        case '/plans': {
          const plans = await listPlanFiles(cwd);
          const lines =
            plans.length === 0
              ? ['No saved plans yet in .orchestrator/plans/']
              : plans.slice(0, 10).map((p) => `• ${p.name}`);
          engine.pushSystemMessage('Saved Plans (.orchestrator/plans)', lines.join('\n'));
          return;
        }

        case '/clear':
          engine.clearFeed();
          return;

        case '/help': {
          const helpText = SLASH_COMMANDS.map((c) => `${c.usage.padEnd(40)} ${c.description}`).join(
            '\n',
          );
          engine.pushSystemMessage('Slash Commands & Controls', helpText);
          return;
        }

        case '/quit':
        case '/exit':
          exit();
          return;

        default:
          engine.pushSystemMessage(
            'Unknown Command',
            `Unrecognized command "${parsed.command}". Type /help to see all slash commands.`,
          );
      }
    },
    [cwd, engine, exit, handleApplySlot, persistCurrentConfig, refreshProviders, snapshot.config],
  );

  const handleSubmit = useCallback(
    (value: string) => {
      if (value.trim().startsWith('/')) {
        void handleSlashCommand(value);
      } else {
        void engine.startTask(value);
      }
    },
    [engine, handleSlashCommand],
  );

  const handleEditExternal = useCallback(async () => {
    const plan = snapshot.activePlan;
    if (!plan) return;
    if (!onOpenExternalEditor) {
      engine.pushSystemMessage(
        'Plan Path',
        `Edit ${plan.filePath} in your editor, then press [a] to approve.`,
      );
      return;
    }
    await onOpenExternalEditor(plan.filePath);
    await engine.reloadPlanFromDisk();
  }, [engine, onOpenExternalEditor, snapshot.activePlan]);

  const inputDisabled =
    overlay !== 'none' ||
    snapshot.phase === 'awaiting_approval' ||
    snapshot.phase === 'rate_limited';

  return (
    <Box flexDirection="column" padding={0}>
      <Header
        cwd={cwd}
        sessionId={snapshot.session.id}
        statuses={statuses}
        telemetry={snapshot.telemetry}
        planner={snapshot.config.planner}
        implementer={snapshot.config.implementer}
        mode={snapshot.config.mode}
        reviewPass={snapshot.config.reviewPass}
        sameProviderWarning={snapshot.sameProviderWarning}
      />

      <Feed entries={snapshot.feed} />

      {overlay === 'models' && (
        <ModelPicker
          models={models}
          statuses={statuses}
          planner={snapshot.config.planner}
          implementer={snapshot.config.implementer}
          initialRole={pickerRole}
          onApply={handleApplySlot}
          onClose={() => setOverlay('none')}
        />
      )}

      {overlay === 'status' && (
        <StatusModal
          statuses={statuses}
          telemetry={snapshot.telemetry}
          refreshing={refreshing}
          onRefresh={() => void refreshProviders()}
          onClose={() => setOverlay('none')}
        />
      )}

      {overlay === 'none' && snapshot.phase === 'awaiting_approval' && snapshot.activePlan && (
        <ApprovalGate
          plan={snapshot.activePlan}
          implementer={snapshot.config.implementer}
          active={overlay === 'none'}
          onApprove={() => void engine.approvePlan()}
          onRevise={(feedback) => void engine.revisePlan(feedback)}
          onEditExternal={() => void handleEditExternal()}
          onChangeImplementer={() => {
            setPickerRole('implementer');
            setOverlay('models');
          }}
          onCancel={() => void engine.cancelPendingPlan()}
        />
      )}

      {overlay === 'none' && snapshot.phase === 'rate_limited' && snapshot.rateLimitInfo && (
        <RateLimitBanner
          rateLimitInfo={snapshot.rateLimitInfo}
          models={models}
          statuses={statuses}
          active={overlay === 'none'}
          onSelectReplacement={(slot) => {
            void engine.swapOnRateLimit(slot);
            void persistCurrentConfig();
          }}
          onDismiss={() => void engine.cancelPendingPlan()}
        />
      )}

      <PromptInput
        disabled={inputDisabled}
        isRunning={snapshot.isRunning}
        onSubmit={handleSubmit}
        onAbort={() => engine.abort()}
      />

      <Box marginTop={0} paddingX={1} justifyContent="space-between">
        <Text dimColor>
          Phase: {snapshot.phase} · Ctrl+C: {snapshot.isRunning ? 'abort' : 'quit'}
        </Text>
        <Text dimColor>All provider limits stay isolated via official CLIs</Text>
      </Box>
    </Box>
  );
}

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Text, useApp, useInput } from 'ink';
import type { OrchestrationEngine, OrchestrationSnapshot } from '../orchestrator/engine.js';
import type { ProviderRegistry } from '../providers/registry.js';
import { saveConfig } from '../storage/config.js';
import { listPlanFiles, listWorkspaceSessions } from '../storage/sessions.js';
import type {
  EffortSetting,
  ExecutionMode,
  ModelDescriptor,
  ProviderId,
  ProviderStatus,
  SlotConfig,
} from '../types.js';
import { SLASH_COMMANDS, parseSlashCommand } from './commands.js';
import { ApprovalGate } from './components/ApprovalGate.js';
import { ActiveStreamCard, StaticFeed, WelcomeHint } from './components/Feed.js';
import { Header } from './components/Header.js';
import { ModelPicker } from './components/ModelPicker.js';
import { PromptInput } from './components/PromptInput.js';
import { RateLimitBanner } from './components/RateLimitBanner.js';
import { StatusModal } from './components/StatusModal.js';
import { useTerminalSize } from './hooks/useTerminalSize.js';

type ActiveOverlay = 'none' | 'models' | 'status';

export interface AppProps {
  cwd: string;
  engine: OrchestrationEngine;
  registry: ProviderRegistry;
  initialStatuses: ProviderStatus[];
  initialModels: ModelDescriptor[];
  onOpenExternalEditor?: (filePath: string) => Promise<void>;
}

const VALID_EFFORTS: EffortSetting[] = ['auto', 'none', 'low', 'medium', 'high', 'xhigh', 'max'];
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
  const { columns: terminalColumns, rows: terminalRows } = useTerminalSize();
  const [snapshot, setSnapshot] = useState<OrchestrationSnapshot>(() => engine.getSnapshot());
  const [statuses, setStatuses] = useState<ProviderStatus[]>(initialStatuses);
  const [models, setModels] = useState<ModelDescriptor[]>(initialModels);
  const [overlay, setOverlay] = useState<ActiveOverlay>('none');
  const [pickerRole, setPickerRole] = useState<'planner' | 'implementer'>('planner');
  const [refreshing, setRefreshing] = useState(false);
  const lastTurnsRef = useRef<Record<ProviderId, number>>({
    claude: snapshot.telemetry.claude.turns,
    codex: snapshot.telemetry.codex.turns,
    antigravity: snapshot.telemetry.antigravity.turns,
  });
  const isRunningRef = useRef(snapshot.isRunning);
  isRunningRef.current = snapshot.isRunning;

  useEffect(() => engine.subscribe(setSnapshot), [engine]);

  useEffect(() => {
    if (snapshot.isRunning) return;
    let active = true;
    const providersToRefresh: ProviderId[] = [];
    const nowMs = Date.now();

    for (const id of ['claude', 'codex', 'antigravity'] as ProviderId[]) {
      const tel = snapshot.telemetry[id];
      if (tel.turns > lastTurnsRef.current[id]) {
        lastTurnsRef.current[id] = tel.turns;
        const quotaMs = tel.quota ? Date.parse(tel.quota.fetchedAt) : Number.NaN;
        const hasFreshLiveQuota = !Number.isNaN(quotaMs) && nowMs - quotaMs < 10_000;
        if (!hasFreshLiveQuota) {
          providersToRefresh.push(id);
        }
      }
    }

    if (providersToRefresh.length === 0) return;

    for (const id of providersToRefresh) {
      void registry
        .getAdapter(id)
        .getUsage()
        .then((quota) => {
          if (!active || !quota) return;
          setStatuses((prev) => prev.map((st) => (st.id === id ? { ...st, quota } : st)));
        })
        .catch(() => undefined);
    }

    return () => {
      active = false;
    };
  }, [registry, snapshot.isRunning, snapshot.telemetry]);

  useEffect(() => {
    let active = true;
    const timer = setInterval(() => {
      if (isRunningRef.current) return;
      void registry
        .getAllUsage()
        .then((usageMap) => {
          if (!active) return;
          setStatuses((prev) =>
            prev.map((st) => {
              const nextQuota = usageMap[st.id];
              return nextQuota ? { ...st, quota: nextQuota } : st;
            }),
          );
        })
        .catch(() => undefined);
    }, 5 * 60_000);
    timer.unref?.();
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [registry]);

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
      engine.setModels(nextModels);
    } finally {
      setRefreshing(false);
    }
  }, [engine, registry, snapshot.config.customModels]);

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

          if (arg0 === 'auto' && !arg1) {
            engine.setSlot('planner', { ...snapshot.config.planner, effort: 'auto' });
            engine.setSlot('implementer', { ...snapshot.config.implementer, effort: 'auto' });
            engine.pushSystemMessage(
              'Effort Set to Auto',
              'Both Planner and Implementer will auto-select effort per task.',
            );
            await persistCurrentConfig();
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

          if (!VALID_EFFORTS.includes(levelCandidate as EffortSetting)) {
            engine.pushSystemMessage(
              'Invalid Effort',
              `Valid effort levels: ${VALID_EFFORTS.join(', ')}. Example: /effort auto or /effort planner xhigh`,
            );
            return;
          }

          const currentSlot =
            target === 'planner' ? snapshot.config.planner : snapshot.config.implementer;
          handleApplySlot(target, { ...currentSlot, effort: levelCandidate as EffortSetting });
          return;
        }

        case '/compact': {
          const fast = parsed.args.some((a) => a === '--fast' || a === '--local');
          const focus = parsed.args
            .filter((a) => a !== '--fast' && a !== '--local')
            .join(' ')
            .trim();
          await engine.compactSession({ focus: focus || undefined, fast });
          return;
        }

        case '/plan': {
          if (!parsed.rawArgs) {
            engine.pushSystemMessage('Usage', 'Provide a task: /plan <task to plan & implement>');
            return;
          }
          await engine.startTask(parsed.rawArgs, { forceRoute: 'orchestrate' });
          return;
        }

        case '/direct':
        case '/do': {
          if (!parsed.rawArgs) {
            engine.pushSystemMessage('Usage', 'Provide a task: /direct <single-turn task>');
            return;
          }
          await engine.startTask(parsed.rawArgs, { forceRoute: 'direct' });
          return;
        }

        case '/ask': {
          if (!parsed.rawArgs) {
            engine.pushSystemMessage('Usage', 'Provide a question: /ask <read-only question>');
            return;
          }
          await engine.startTask(parsed.rawArgs, { forceRoute: 'answer' });
          return;
        }

        case '/smart': {
          const arg = parsed.args[0]?.toLowerCase();
          const nextVal =
            arg === 'on' || arg === 'true'
              ? true
              : arg === 'off' || arg === 'false'
                ? false
                : !snapshot.config.smartRouting;
          engine.updateConfig({ smartRouting: nextVal });
          engine.pushSystemMessage(
            'Smart Task Routing',
            `Smart routing is now ${nextVal ? 'ON (simple questions & git/CLI tasks skip planning)' : 'OFF (always plan in gated/auto modes)'}.`,
          );
          await persistCurrentConfig();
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

        case '/permissions':
        case '/perms': {
          const arg = parsed.args[0]?.toLowerCase();
          if (!arg) {
            const nextPolicy =
              snapshot.config.implementerPermissionPolicy === 'auto' ? 'edits-only' : 'auto';
            engine.updateConfig({ implementerPermissionPolicy: nextPolicy });
            engine.pushSystemMessage(
              'Implementer Permissions',
              `Implementer permission policy is now "${nextPolicy}" (${
                nextPolicy === 'auto'
                  ? 'auto-approves edits & shell/git commands after approval'
                  : 'edits only; blocks non-sandboxed shell commands in headless mode'
              }).`,
            );
            await persistCurrentConfig();
            return;
          }
          if (arg !== 'auto' && arg !== 'edits-only' && arg !== 'accept-edits') {
            engine.pushSystemMessage(
              'Invalid Permission Policy',
              'Valid values: auto, edits-only. Example: /permissions auto',
            );
            return;
          }
          const normalized = arg === 'accept-edits' ? 'edits-only' : arg;
          engine.updateConfig({ implementerPermissionPolicy: normalized });
          engine.pushSystemMessage(
            'Implementer Permissions',
            `Implementer permission policy set to "${normalized}".`,
          );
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
                  const compacted = s.compactedCount ? `, compacted ×${s.compactedCount}` : '';
                  return `• ${s.id} (${s.runs.length} runs, linked: ${providers}${compacted}, updated ${s.updatedAt.slice(0, 19)})`;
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
          const helpText = SLASH_COMMANDS.map((c) => `${c.usage.padEnd(44)} ${c.description}`).join(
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

  const handleAbort = useCallback(() => {
    engine.abort();
  }, [engine]);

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

  const completedEntries = useMemo(
    () => snapshot.feed.filter((entry) => !entry.streaming),
    [snapshot.feed],
  );
  const streamingEntry = useMemo(
    () => snapshot.feed.find((entry) => entry.streaming) ?? null,
    [snapshot.feed],
  );

  const inputDisabled =
    overlay !== 'none' ||
    snapshot.phase === 'awaiting_approval' ||
    snapshot.phase === 'rate_limited';

  // Keep the live dynamic Ink region strictly shorter than terminalRows so Ink
  // never falls back to ansiEscapes.clearTerminal on keystrokes or streaming ticks.
  const compactHeader = terminalRows < 22;
  const hideHeaderForOverlay = overlay !== 'none' && terminalRows < 25;
  const stackedProviders = terminalColumns < 112;
  const headerRows = hideHeaderForOverlay ? 0 : compactHeader ? 2 : stackedProviders ? 7 : 6;
  const activeStreamMaxLines = Math.max(4, terminalRows - headerRows - 10);
  const maxSuggestions = Math.max(2, Math.min(5, terminalRows - headerRows - 8));

  return (
    <Box flexDirection="column" width="100%" padding={0}>
      <StaticFeed entries={completedEntries} epoch={snapshot.feedEpoch} />

      {completedEntries.length === 0 && !streamingEntry && overlay === 'none' && <WelcomeHint />}

      <ActiveStreamCard entry={streamingEntry} maxLines={activeStreamMaxLines} />

      {overlay === 'models' && (
        <ModelPicker
          models={models}
          statuses={statuses}
          planner={snapshot.config.planner}
          implementer={snapshot.config.implementer}
          initialRole={pickerRole}
          terminalRows={terminalRows}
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

      {!hideHeaderForOverlay && (
        <Header
          cwd={cwd}
          sessionId={snapshot.session.id}
          statuses={statuses}
          telemetry={snapshot.telemetry}
          planner={snapshot.config.planner}
          implementer={snapshot.config.implementer}
          mode={snapshot.config.mode}
          smartRouting={snapshot.config.smartRouting}
          reviewPass={snapshot.config.reviewPass}
          sameProviderWarning={snapshot.sameProviderWarning}
          activeRole={snapshot.activeRole}
          activeResolvedEffort={snapshot.activeResolvedEffort}
          columns={terminalColumns}
          compact={compactHeader}
        />
      )}

      <PromptInput
        disabled={inputDisabled}
        isRunning={snapshot.isRunning}
        maxSuggestions={maxSuggestions}
        onSubmit={handleSubmit}
        onAbort={handleAbort}
      />

      <Box marginTop={0} paddingX={1} justifyContent="space-between" width="100%">
        <Text dimColor>
          {snapshot.isRunning
            ? `Running (${snapshot.activeRole ?? 'agent'}) · Esc/Ctrl+C to abort`
            : `←/→ move cursor · Tab complete · /models · /help · Ctrl+C quit`}
        </Text>
        <Text dimColor>Separate 5h limits via official CLIs</Text>
      </Box>
    </Box>
  );
}

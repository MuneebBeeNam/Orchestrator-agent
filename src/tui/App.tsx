import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Box, useApp } from 'ink';
import { useKeys } from './hooks/useKeys.js';
import type { OrchestrationEngine, OrchestrationSnapshot } from '../orchestrator/engine.js';
import type { ProviderRegistry } from '../providers/registry.js';
import { saveConfig } from '../storage/config.js';
import { listPlanFiles, listSessionProviders, listWorkspaceSessions } from '../storage/sessions.js';
import type {
  AgentRole,
  EffortSetting,
  ExecutionMode,
  ImplementerPermissionPolicy,
  ModelDescriptor,
  ProviderId,
  ProviderStatus,
  SlotConfig,
  ThemeName,
} from '../types.js';
import { SLASH_COMMANDS, parseSlashCommand } from './commands.js';
import { ApprovalGate } from './components/ApprovalGate.js';
import { DiffView } from './components/DiffView.js';
import { ActiveStreamCard, StaticFeed, WELCOME_ROWS, WelcomeHint } from './components/Feed.js';
import { Header } from './components/Header.js';
import { KeyHints, type KeyHint } from './components/KeyHints.js';
import { ModelPicker } from './components/ModelPicker.js';
import { PromptInput } from './components/PromptInput.js';
import { RateLimitBanner } from './components/RateLimitBanner.js';
import { SelectMenu, type MenuSpec } from './components/SelectMenu.js';
import { StatusModal } from './components/StatusModal.js';
import { useNotifications } from './hooks/useNotifications.js';
import { useTerminalSize } from './hooks/useTerminalSize.js';
import { getStages } from './pipeline.js';
import { THEME_DESCRIPTIONS, THEMES, ThemeContext } from './theme.js';

type ActiveOverlay = 'none' | 'models' | 'status' | 'menu' | 'diff';

const MODE_DESCRIPTIONS: Record<ExecutionMode, string> = {
  gated: 'plan, ask you to approve, then build',
  auto: 'plan, then build without asking',
  'plan-only': 'write a plan and stop',
  direct: 'build right away, without plans',
};
const RUNNING_LABEL: Record<AgentRole, string> = {
  planner: 'is planning',
  implementer: 'is building',
  reviewer: 'is reviewing',
};

export interface AppProps {
  cwd: string;
  engine: OrchestrationEngine;
  registry: ProviderRegistry;
  initialStatuses: ProviderStatus[];
  initialModels: ModelDescriptor[];
  onOpenExternalEditor?: (filePath: string) => Promise<void>;
}

const VALID_EFFORTS: EffortSetting[] = ['auto', 'none', 'low', 'medium', 'high', 'xhigh', 'max'];
const PERMISSION_POLICIES: Record<ImplementerPermissionPolicy, string> = {
  sandboxed: "edits and commands run inside each provider's own safety checks",
  'edits-only': 'edits files; commands are restricted further where the provider supports it',
  'full-access': 'NO sandbox or approval checks on Codex and Antigravity',
};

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
  const [menu, setMenu] = useState<MenuSpec | null>(null);
  const [diff, setDiff] = useState('');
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

  useKeys((input, key) => {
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

  const closeOverlay = useCallback(() => setOverlay('none'), []);

  /** Applies a value given as an argument, or lets the user pick one from a menu. */
  const chooseOption = useCallback(
    <T extends string>(params: {
      title: string;
      arg?: string;
      descriptions: Record<T, string>;
      current: T;
      apply: (value: T) => void;
    }) => {
      const { title, arg, descriptions, current } = params;
      const apply = (value: string): void => {
        params.apply(value as T);
        engine.pushSystemMessage(title, `${value}: ${descriptions[value as T]}`);
        void persistCurrentConfig();
      };
      if (!arg) {
        const options = Object.entries<string>(descriptions).map(([value, description]) => ({
          value,
          description,
        }));
        setMenu({ title, options, current, onSelect: apply });
        setOverlay('menu');
      } else if (Object.hasOwn(descriptions, arg)) {
        apply(arg);
      } else {
        engine.pushSystemMessage(
          `Unknown Value "${arg}"`,
          `Choose one of: ${Object.keys(descriptions).join(', ')}`,
        );
      }
    },
    [engine, persistCurrentConfig],
  );

  const showDiff = useCallback(async (): Promise<boolean> => {
    const next = await engine.getRunDiff();
    if (!next?.trim() || engine.getSnapshot().isRunning) return false;
    setDiff(next);
    setOverlay('diff');
    return true;
  }, [engine]);

  // Once an approved plan is built, show the result for the user to accept or send back.
  const previousPhase = useRef(snapshot.phase);
  useEffect(() => {
    const wasWorking = ['implementing', 'reviewing'].includes(previousPhase.current);
    previousPhase.current = snapshot.phase;
    if (wasWorking && snapshot.config.mode === 'gated' && engine.canRequestChanges()) {
      void showDiff();
    }
  }, [engine, showDiff, snapshot.config.mode, snapshot.phase]);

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

        case '/mode':
          chooseOption({
            title: 'Mode',
            arg: parsed.args[0]?.toLowerCase(),
            descriptions: MODE_DESCRIPTIONS,
            current: snapshot.config.mode,
            apply: (mode) => engine.updateConfig({ mode }),
          });
          return;

        case '/permissions':
        case '/perms':
          chooseOption({
            title: 'Implementer Permissions',
            arg: parsed.args[0]?.toLowerCase(),
            descriptions: PERMISSION_POLICIES,
            current: snapshot.config.implementerPermissionPolicy,
            apply: (policy) => engine.updateConfig({ implementerPermissionPolicy: policy }),
          });
          return;

        case '/theme':
          chooseOption<ThemeName>({
            title: 'Theme',
            arg: parsed.args[0]?.toLowerCase(),
            descriptions: THEME_DESCRIPTIONS,
            current: snapshot.config.theme,
            apply: (theme) => engine.updateConfig({ theme }),
          });
          return;

        case '/notify': {
          const arg = parsed.args[0]?.toLowerCase();
          const notifications = arg === 'on' || (arg !== 'off' && !snapshot.config.notifications);
          engine.updateConfig({ notifications });
          engine.pushSystemMessage(
            'Notifications',
            notifications
              ? 'On: the terminal bell rings when a longer run finishes or needs you.'
              : 'Off',
          );
          await persistCurrentConfig();
          return;
        }

        case '/diff':
          if (!(await showDiff())) {
            engine.pushSystemMessage(
              'No Changes To Show',
              'The last task changed nothing, or this folder is not a git repository.',
            );
          }
          return;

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
                  const providers = listSessionProviders(s).join(', ') || 'none';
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
          const helpText = SLASH_COMMANDS.map((c) => `${c.usage.padEnd(32)} ${c.description}`).join(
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
    [
      chooseOption,
      cwd,
      engine,
      exit,
      handleApplySlot,
      persistCurrentConfig,
      refreshProviders,
      showDiff,
      snapshot.config,
    ],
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

  const theme = THEMES[snapshot.config.theme];
  const stages = useMemo(() => getStages(snapshot), [snapshot]);
  const loadFiles = useCallback(() => engine.listFiles(), [engine]);
  useNotifications(snapshot.phase, snapshot.isRunning, snapshot.config.notifications);

  const awaitingApproval =
    overlay === 'none' && snapshot.phase === 'awaiting_approval' && snapshot.activePlan !== null;
  const rateLimited =
    overlay === 'none' && snapshot.phase === 'rate_limited' && snapshot.rateLimitInfo !== null;
  const panelOpen = overlay !== 'none' || awaitingApproval || rateLimited;

  // Everything below the feed must stay strictly shorter than the terminal. Otherwise Ink clears
  // the whole screen on every update, which flickers and loses the scrollback (ADR-006).
  const columns = Math.max(40, terminalColumns - 1);
  const compactHeader = terminalRows < 26 || columns < 86;
  const sameProviderWarning =
    snapshot.sameProviderWarning && ['gated', 'auto'].includes(snapshot.config.mode);
  // Border (2), title and pipeline around one row per provider.
  const headerRows = compactHeader ? 2 : 4 + statuses.length + (sameProviderWarning ? 1 : 0);
  const available = terminalRows - headerRows - 2;
  const showWelcome =
    completedEntries.length === 0 && !streamingEntry && !panelOpen && available >= 18;
  const promptArea = available - (showWelcome ? WELCOME_ROWS : 0);
  const maxInputRows = Math.max(1, Math.min(8, promptArea - 8));
  const maxSuggestions = Math.max(3, Math.min(8, promptArea - maxInputRows - 3));

  const activeModel = snapshot.activeSlot?.model ?? 'Agent';
  const runningLabel = snapshot.activeRole
    ? `${activeModel} ${RUNNING_LABEL[snapshot.activeRole]}`
    : 'Checking the workspace';
  const footer: KeyHint[] = snapshot.isRunning
    ? [['Ctrl+C', 'stop']]
    : [
        ['/', 'commands'],
        ['@', 'files'],
        ['Ctrl+J', 'new line'],
        ['↑', 'history'],
        ['Ctrl+C', 'quit'],
      ];

  return (
    <ThemeContext.Provider value={theme}>
      <Box flexDirection="column" width={columns}>
        <StaticFeed entries={completedEntries} epoch={snapshot.feedEpoch} columns={columns} />

        {showWelcome && <WelcomeHint columns={columns} />}

        <ActiveStreamCard entry={streamingEntry} rows={available - 4} columns={columns} />

        {overlay === 'models' && (
          <ModelPicker
            models={models}
            statuses={statuses}
            planner={snapshot.config.planner}
            implementer={snapshot.config.implementer}
            initialRole={pickerRole}
            terminalRows={terminalRows}
            onApply={handleApplySlot}
            onClose={closeOverlay}
          />
        )}

        {overlay === 'status' && (
          <StatusModal
            statuses={statuses}
            telemetry={snapshot.telemetry}
            columns={columns}
            refreshing={refreshing}
            onRefresh={() => void refreshProviders()}
            onClose={closeOverlay}
          />
        )}

        {overlay === 'menu' && menu && <SelectMenu menu={menu} onClose={closeOverlay} />}

        {overlay === 'diff' && (
          <DiffView
            diff={diff}
            columns={columns}
            rows={available}
            onRequestChanges={
              engine.canRequestChanges()
                ? (feedback) => {
                    closeOverlay();
                    void engine.requestChanges(feedback);
                  }
                : undefined
            }
            onClose={closeOverlay}
          />
        )}

        {awaitingApproval && snapshot.activePlan && (
          <ApprovalGate
            key={snapshot.activePlan.updatedAt}
            plan={snapshot.activePlan}
            implementer={snapshot.config.implementer}
            columns={columns}
            rows={available}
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

        {rateLimited && snapshot.rateLimitInfo && (
          <RateLimitBanner
            rateLimitInfo={snapshot.rateLimitInfo}
            models={models}
            statuses={statuses}
            active
            onSelectReplacement={(slot) => {
              void engine.swapOnRateLimit(slot);
              void persistCurrentConfig();
            }}
            onDismiss={() => void engine.cancelPendingPlan()}
          />
        )}

        <PromptInput
          hidden={panelOpen}
          isRunning={snapshot.isRunning}
          runningLabel={runningLabel}
          columns={columns}
          maxSuggestions={maxSuggestions}
          maxInputRows={maxInputRows}
          loadFiles={loadFiles}
          onSubmit={handleSubmit}
          onAbort={handleAbort}
        />

        {(overlay === 'none' || overlay === 'diff') && (
          <Header
            cwd={cwd}
            statuses={statuses}
            telemetry={snapshot.telemetry}
            planner={snapshot.config.planner}
            implementer={snapshot.config.implementer}
            stages={stages}
            mode={snapshot.config.mode}
            smartRouting={snapshot.config.smartRouting}
            reviewPass={snapshot.config.reviewPass}
            fullAccess={snapshot.config.implementerPermissionPolicy === 'full-access'}
            sameProviderWarning={sameProviderWarning}
            activeRole={snapshot.activeRole}
            activeResolvedEffort={snapshot.activeResolvedEffort}
            columns={columns}
            compact={compactHeader}
          />
        )}

        {!panelOpen && (
          <Box paddingX={1}>
            <KeyHints hints={footer} />
          </Box>
        )}
      </Box>
    </ThemeContext.Provider>
  );
}

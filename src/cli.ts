import readline from 'node:readline/promises';
import chalk from 'chalk';
import { Command } from 'commander';
import spawn from 'cross-spawn';
import { render } from 'ink';
import React from 'react';
import { OrchestrationEngine } from './orchestrator/engine.js';
import { formatDetailedQuotaLines } from './orchestrator/quota.js';
import { ProviderRegistry } from './providers/registry.js';
import {
  getConfigPath,
  getDefaultConfig,
  loadConfig,
  pickSmartDefaults,
  saveConfig,
} from './storage/config.js';
import {
  createWorkspaceSession,
  listWorkspaceSessions,
  loadWorkspaceSession,
} from './storage/sessions.js';
import { App } from './tui/App.js';
import type { EffortSetting, OrchestratorConfig, ProviderId, SlotConfig } from './types.js';

const VALID_PROVIDERS: ProviderId[] = ['claude', 'codex', 'antigravity'];
const VALID_EFFORTS: EffortSetting[] = ['auto', 'none', 'low', 'medium', 'high', 'xhigh', 'max'];

function parseSlotFlag(spec: string, fallback: SlotConfig, effortFlag?: string): SlotConfig {
  const colonIdx = spec.indexOf(':');
  const providerRaw = (colonIdx >= 0 ? spec.slice(0, colonIdx) : spec).trim().toLowerCase();
  const normalizedProvider: ProviderId | undefined =
    providerRaw === 'agy' || providerRaw === 'google'
      ? 'antigravity'
      : VALID_PROVIDERS.find((p) => p === providerRaw);

  if (!normalizedProvider) {
    throw new Error(
      `Unknown provider "${providerRaw}" in "${spec}". Use claude:<model>, codex:<model>, or antigravity:<model>.`,
    );
  }

  const model = colonIdx >= 0 ? spec.slice(colonIdx + 1).trim() : fallback.model;
  const effort =
    effortFlag && VALID_EFFORTS.includes(effortFlag as EffortSetting)
      ? (effortFlag as EffortSetting)
      : fallback.effort;

  return {
    provider: normalizedProvider,
    model: model || fallback.model,
    effort,
  };
}

function applyCliOverrides(
  base: OrchestratorConfig,
  opts: {
    planner?: string;
    plannerEffort?: string;
    impl?: string;
    implEffort?: string;
    auto?: boolean;
    planOnly?: boolean;
    direct?: boolean;
    review?: boolean;
    smart?: boolean;
  },
): OrchestratorConfig {
  const next = structuredClone(base);
  if (opts.planner) {
    next.planner = parseSlotFlag(opts.planner, next.planner, opts.plannerEffort);
  } else if (opts.plannerEffort && VALID_EFFORTS.includes(opts.plannerEffort as EffortSetting)) {
    next.planner.effort = opts.plannerEffort as EffortSetting;
  }

  if (opts.impl) {
    next.implementer = parseSlotFlag(opts.impl, next.implementer, opts.implEffort);
  } else if (opts.implEffort && VALID_EFFORTS.includes(opts.implEffort as EffortSetting)) {
    next.implementer.effort = opts.implEffort as EffortSetting;
  }

  if (opts.direct) next.mode = 'direct';
  else if (opts.planOnly) next.mode = 'plan-only';
  else if (opts.auto) next.mode = 'auto';

  if (opts.review) next.reviewPass = true;
  if (opts.smart === false) next.smartRouting = false;
  return next;
}

async function openExternalEditor(filePath: string): Promise<void> {
  const editor =
    process.env.VISUAL || process.env.EDITOR || (process.platform === 'win32' ? 'notepad' : 'vi');
  await new Promise<void>((resolve) => {
    const child = spawn(editor, [filePath], { stdio: 'inherit' });
    child.on('close', () => resolve());
    child.on('error', () => resolve());
  });
}

async function resolveSession(cwd: string, resumeFlag?: string | boolean) {
  if (typeof resumeFlag === 'string' && resumeFlag.length > 0) {
    const found = await loadWorkspaceSession(cwd, resumeFlag);
    if (found) return found;
  }
  if (resumeFlag === true) {
    const all = await listWorkspaceSessions(cwd);
    if (all[0]) return all[0];
  }
  return createWorkspaceSession(cwd);
}

const program = new Command();

program
  .name('orch')
  .description(
    'Multi-provider AI CLI orchestrator (Claude Pro, OpenAI Codex, Google Antigravity) with separate 5-hour limits.',
  )
  .version('0.1.0')
  .option('--resume [sessionId]', 'Resume the most recent or specified workspace session')
  .option('--planner <provider:model>', 'Override Planner slot (e.g. claude:claude-opus-5-6)')
  .option(
    '--planner-effort <level>',
    'Override Planner effort (auto|none|low|medium|high|xhigh|max)',
  )
  .option('--impl <provider:model>', 'Override Implementer slot (e.g. codex:gpt-5.4)')
  .option(
    '--impl-effort <level>',
    'Override Implementer effort (auto|none|low|medium|high|xhigh|max)',
  )
  .option('--auto', 'Automatically hand off approved plans without waiting at the approval gate')
  .option('--no-smart', 'Disable smart routing (always run Planner before Implementer)')
  .option('--review', 'Enable post-implementation Planner diff review pass')
  .action(async (opts) => {
    const cwd = process.cwd();
    const registry = new ProviderRegistry();
    const [{ config: loadedConfig, existed }, statuses] = await Promise.all([
      loadConfig(),
      registry.detectAll(),
    ]);

    let config = loadedConfig;
    if (!existed) {
      const smart = pickSmartDefaults(statuses);
      config = { ...config, planner: smart.planner, implementer: smart.implementer };
      await saveConfig(config).catch(() => undefined);
    }

    config = applyCliOverrides(config, opts);
    const [models, session] = await Promise.all([
      registry.listAllModels(config.customModels),
      resolveSession(cwd, opts.resume),
    ]);

    const engine = new OrchestrationEngine({ cwd, registry, config, session, models });
    const app = render(
      React.createElement(App, {
        cwd,
        engine,
        registry,
        initialStatuses: statuses,
        initialModels: models,
        onOpenExternalEditor: openExternalEditor,
      }),
      { exitOnCtrlC: false },
    );

    await app.waitUntilExit();
  });

program
  .command('doctor')
  .description('Check installed AI CLIs (claude, codex, agy), versions, and login status')
  .option('--json', 'Output machine-readable JSON')
  .action(async (opts: { json?: boolean }) => {
    const registry = new ProviderRegistry();
    const statuses = await registry.detectAll();

    if (opts.json) {
      console.log(JSON.stringify(statuses, null, 2));
      return;
    }

    console.log(chalk.cyan.bold('\norchestrator-agent doctor\n'));
    for (const st of statuses) {
      const icon = !st.installed
        ? chalk.gray('○')
        : st.authenticated
          ? chalk.green('●')
          : chalk.yellow('◐');
      const stateText = !st.installed
        ? chalk.gray('not installed')
        : st.authenticated
          ? chalk.green(st.authDetail ?? 'connected')
          : chalk.yellow(st.authDetail ?? 'login required');

      console.log(`${icon} ${chalk.bold(st.displayName)} (${st.binaryName}) — ${stateText}`);
      if (st.version) console.log(chalk.dim(`    version: ${st.version}`));
      if (st.binaryPath) console.log(chalk.dim(`    binary:  ${st.binaryPath}`));
      for (const qLine of formatDetailedQuotaLines(st.quota)) {
        console.log(chalk.cyan(`    ${qLine}`));
      }
      if (!st.installed) console.log(chalk.yellow(`    install: ${st.installHint}`));
      else if (!st.authenticated) console.log(chalk.yellow(`    login:   ${st.loginCommand}`));
    }
    console.log('');
  });

program
  .command('models')
  .description('List available models and supported effort levels across connected Pro plans')
  .option('--json', 'Output machine-readable JSON')
  .action(async (opts: { json?: boolean }) => {
    const registry = new ProviderRegistry();
    const { config } = await loadConfig();
    const [statuses, models] = await Promise.all([
      registry.detectAll(),
      registry.listAllModels(config.customModels),
    ]);

    if (opts.json) {
      console.log(JSON.stringify(models, null, 2));
      return;
    }

    const statusById = new Map(statuses.map((s) => [s.id, s]));
    console.log(chalk.cyan.bold('\nUnified Model Catalog\n'));
    for (const provider of VALID_PROVIDERS) {
      const st = statusById.get(provider);
      const headerState =
        st?.installed && st.authenticated ? chalk.green('connected') : chalk.gray('offline');
      console.log(`${chalk.bold(st?.displayName ?? provider)} [${headerState}]`);
      for (const m of models.filter((entry) => entry.provider === provider)) {
        console.log(
          `  • ${chalk.white(m.label.padEnd(28))} ${chalk.dim(m.id.padEnd(26))} ${chalk.dim(m.tier.padEnd(10))} efforts: ${chalk.cyan(`auto,${m.supportedEfforts.join(',')}`)} (${m.source})`,
        );
      }
      console.log('');
    }
  });

program
  .command('run <task>')
  .description('Run a headless Plan -> Implement orchestration pipeline directly from the CLI')
  .option('--planner <provider:model>', 'Planner slot (e.g. claude:claude-opus-5-6)')
  .option('--planner-effort <level>', 'Planner effort level (auto|none|low|medium|high|xhigh|max)')
  .option('--impl <provider:model>', 'Implementer slot (e.g. codex:gpt-5.4)')
  .option('--impl-effort <level>', 'Implementer effort level (auto|none|low|medium|high|xhigh|max)')
  .option('--auto', 'Skip interactive approval prompt and implement immediately')
  .option('--plan-only', 'Only generate and save the plan artifact')
  .option('--direct', 'Run directly with the Implementer without planning')
  .option('--no-smart', 'Disable smart routing (always run Planner before Implementer)')
  .option('--review', 'Run Planner diff verification after implementation')
  .action(async (task: string, opts) => {
    const cwd = process.cwd();
    const registry = new ProviderRegistry();
    const [{ config: loaded, existed }, statuses] = await Promise.all([
      loadConfig(),
      registry.detectAll(),
    ]);

    let config = loaded;
    if (!existed) {
      const smart = pickSmartDefaults(statuses);
      config = { ...config, planner: smart.planner, implementer: smart.implementer };
    }
    config = applyCliOverrides(config, opts);
    const [models, session] = await Promise.all([
      registry.listAllModels(config.customModels),
      createWorkspaceSession(cwd),
    ]);
    const engine = new OrchestrationEngine({ cwd, registry, config, session, models });

    console.log(
      chalk.cyan(
        `Planner: ${config.planner.provider}:${config.planner.model} [${config.planner.effort}] -> Implementer: ${config.implementer.provider}:${config.implementer.model} [${config.implementer.effort}] (${config.mode})`,
      ),
    );

    let printedLengthById = new Map<string, number>();
    engine.subscribe((snap) => {
      const latest = snap.feed[snap.feed.length - 1];
      if (!latest) return;
      const already = printedLengthById.get(latest.id) ?? 0;
      if (already === 0) {
        process.stdout.write(
          `\n${chalk.bold(`[${latest.title}]`)}${latest.subtitle ? chalk.dim(` (${latest.subtitle})`) : ''}\n`,
        );
      }
      if (latest.text.length > already) {
        process.stdout.write(latest.text.slice(already));
        printedLengthById.set(latest.id, latest.text.length);
      }
    });

    await engine.startTask(task);
    let snap = engine.getSnapshot();

    if (snap.phase === 'awaiting_approval' && snap.activePlan) {
      console.log(chalk.yellow(`\n\nPlan saved to: ${snap.activePlan.filePath}`));
      if (process.stdin.isTTY) {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        const answer = (await rl.question(chalk.yellow('Approve and run Implementer? [Y/n]: ')))
          .trim()
          .toLowerCase();
        rl.close();
        if (answer === '' || answer === 'y' || answer === 'yes') {
          printedLengthById = new Map();
          await engine.approvePlan();
          snap = engine.getSnapshot();
        } else {
          await engine.cancelPendingPlan();
          snap = engine.getSnapshot();
        }
      } else {
        console.log(chalk.yellow('Non-TTY stdin detected; pass --auto to proceed automatically.'));
      }
    }

    if (snap.phase === 'failed' || snap.phase === 'rate_limited') {
      process.exitCode = 1;
    }
  });

program
  .command('config')
  .description('Inspect or reset ~/.orchestrator-agent/config.json')
  .option('--reset', 'Reset saved configuration to defaults')
  .action(async (opts: { reset?: boolean }) => {
    const cfgPath = getConfigPath();
    if (opts.reset) {
      const defaults = getDefaultConfig();
      await saveConfig(defaults, cfgPath);
      console.log(chalk.green(`Reset configuration at ${cfgPath}`));
      console.log(JSON.stringify(defaults, null, 2));
      return;
    }

    const { config, existed } = await loadConfig(cfgPath);
    console.log(chalk.cyan(`Config path: ${cfgPath} (${existed ? 'saved' : 'defaults'})`));
    console.log(JSON.stringify(config, null, 2));
  });

program.parseAsync(process.argv).catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(chalk.red(`Error: ${message}`));
  process.exit(1);
});

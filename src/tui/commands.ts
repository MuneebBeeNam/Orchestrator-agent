export interface SlashCommandDef {
  name: string;
  usage: string;
  description: string;
}

export const SLASH_COMMANDS: SlashCommandDef[] = [
  {
    name: '/models',
    usage: '/models',
    description: 'Open unified model & effort picker across Claude, Codex, and Antigravity',
  },
  {
    name: '/effort',
    usage: '/effort [planner|impl] <auto|none|low|medium|high|xhigh|max>',
    description: 'Set auto or manual reasoning effort for Planner or Implementer',
  },
  {
    name: '/compact',
    usage: '/compact [--fast] [focus]',
    description: 'Summarize session context and reset provider sessions to save tokens',
  },
  {
    name: '/plan',
    usage: '/plan <task>',
    description: 'Force full Planner -> Approval -> Implementer orchestration for this task',
  },
  {
    name: '/direct',
    usage: '/direct <task>',
    description: 'Run a single-turn direct Implementer execution without planning',
  },
  {
    name: '/ask',
    usage: '/ask <question>',
    description: 'Ask a read-only question directly without planning or editing files',
  },
  {
    name: '/smart',
    usage: '/smart [on|off]',
    description: 'Toggle smart routing (skip planning for simple questions & git/CLI ops)',
  },
  {
    name: '/swap',
    usage: '/swap',
    description: 'Swap Planner and Implementer models instantly',
  },
  {
    name: '/mode',
    usage: '/mode [gated|auto|plan-only|direct]',
    description: 'Switch orchestration gating mode',
  },
  {
    name: '/permissions',
    usage: '/permissions [auto|edits-only]',
    description: 'Set Implementer tool permission policy (auto allows shell/git commands)',
  },
  {
    name: '/review',
    usage: '/review [on|off]',
    description: 'Toggle post-implementation Planner diff verification pass',
  },
  {
    name: '/usage',
    usage: '/usage',
    description: 'Show live 5h/weekly quotas across Claude, Codex, and Antigravity',
  },
  {
    name: '/connect',
    usage: '/connect',
    description: 'Inspect connected CLIs and login instructions',
  },
  {
    name: '/sessions',
    usage: '/sessions',
    description: 'View linked multi-provider sessions in this workspace',
  },
  {
    name: '/plans',
    usage: '/plans',
    description: 'List saved .orchestrator/plans/*.md artifacts',
  },
  {
    name: '/clear',
    usage: '/clear',
    description: 'Clear the activity feed',
  },
  {
    name: '/help',
    usage: '/help',
    description: 'Show commands and keyboard shortcuts',
  },
  {
    name: '/quit',
    usage: '/quit',
    description: 'Exit orchestrator-agent',
  },
];

export interface ParsedSlashCommand {
  command: string;
  args: string[];
  rawArgs: string;
}

export function parseSlashCommand(input: string): ParsedSlashCommand | null {
  const trimmed = input.trim();
  if (!trimmed.startsWith('/')) return null;
  const firstSpace = trimmed.search(/\s/);
  const command = (firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace)).toLowerCase();
  const rawArgs = firstSpace === -1 ? '' : trimmed.slice(firstSpace + 1).trim();
  const args = rawArgs.length > 0 ? rawArgs.split(/\s+/) : [];
  return {
    command,
    args,
    rawArgs,
  };
}

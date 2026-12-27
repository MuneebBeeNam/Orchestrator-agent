export interface SlashCommandDef {
  name: string;
  usage: string;
  description: string;
  /** The command does nothing useful without arguments. */
  needsArgs?: boolean;
}

export const SLASH_COMMANDS: SlashCommandDef[] = [
  {
    name: '/models',
    usage: '/models',
    description: 'Choose the Planner and Implementer models and effort',
  },
  {
    name: '/effort',
    usage: '/effort [planner|impl] <level>',
    description: 'Set reasoning effort (auto, none, low, medium, high, xhigh, max)',
  },
  {
    name: '/compact',
    usage: '/compact [--fast] [focus]',
    description: 'Summarize the session and start fresh contexts to save tokens',
  },
  {
    name: '/plan',
    usage: '/plan <task>',
    description: 'Plan this task first, then approve and implement',
    needsArgs: true,
  },
  {
    name: '/direct',
    usage: '/direct <task>',
    description: 'Let the Implementer do this right away, without a plan',
    needsArgs: true,
  },
  {
    name: '/ask',
    usage: '/ask <question>',
    description: 'Ask a read-only question',
    needsArgs: true,
  },
  {
    name: '/smart',
    usage: '/smart [on|off]',
    description: 'Toggle skipping the plan for simple questions and git/CLI tasks',
  },
  {
    name: '/swap',
    usage: '/swap',
    description: 'Swap Planner and Implementer models instantly',
  },
  {
    name: '/mode',
    usage: '/mode [name]',
    description: 'Choose when to ask for approval: gated, auto, plan-only, direct',
  },
  {
    name: '/permissions',
    usage: '/permissions [policy]',
    description: 'Choose what the Implementer may do without asking',
  },
  {
    name: '/review',
    usage: '/review [on|off]',
    description: 'Toggle the review and fix loop after implementation',
  },
  {
    name: '/diff',
    usage: '/diff',
    description: 'Show what the last task changed',
  },
  {
    name: '/theme',
    usage: '/theme [name]',
    description: 'Choose colors: dark, light, ocean, mono',
  },
  {
    name: '/notify',
    usage: '/notify [on|off]',
    description: 'Toggle the terminal bell when a longer run needs you',
  },
  {
    name: '/usage',
    usage: '/usage',
    description: 'Show live 5h and weekly quotas',
  },
  {
    name: '/connect',
    usage: '/connect',
    description: 'Inspect connected CLIs and login instructions',
  },
  {
    name: '/sessions',
    usage: '/sessions',
    description: 'List saved sessions in this workspace',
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

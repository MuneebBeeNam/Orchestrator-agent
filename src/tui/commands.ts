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
    usage: '/effort [planner|impl] <none|low|medium|high|xhigh|max>',
    description: 'Change reasoning effort for Planner or Implementer',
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
    name: '/review',
    usage: '/review [on|off]',
    description: 'Toggle post-implementation Planner diff verification pass',
  },
  {
    name: '/usage',
    usage: '/usage',
    description: 'Show provider quota (agy usage) and per-provider session telemetry',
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
}

export function parseSlashCommand(input: string): ParsedSlashCommand | null {
  const trimmed = input.trim();
  if (!trimmed.startsWith('/')) return null;
  const parts = trimmed.split(/\s+/);
  const command = (parts[0] ?? '').toLowerCase();
  return {
    command,
    args: parts.slice(1),
  };
}

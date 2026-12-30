import type {
  AgentRole,
  EffortLevel,
  EffortSetting,
  ExecutionMode,
  TaskComplexity,
  TaskRoute,
  TaskRoutingDecision,
} from '../types.js';

const EFFORT_ORDER: EffortLevel[] = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];

const GREETING_RE =
  /^(hi|hello|hey|yo|sup|thanks|thank you|thx|ok|okay|good morning|good afternoon|good evening)[!.?\s]*$/i;

const QUESTION_LEAD_RE =
  /^(what|why|how|where|when|who|which|explain|describe|summarize|tell me|show me|list|compare|what's|whats|how's|hows|where's|wheres|is there|are there|does |do |did |can you explain|could you explain|walk me through)\b/i;

const MUTATION_ACTION_RE =
  /\b(implement|build|create|add|write|edit|modify|update|change|fix|refactor|rewrite|migrate|integrate|delete|remove|rename|move|install|uninstall|upgrade|bump|push|commit|stage|merge|rebase|checkout|pull|deploy|publish|ship|run|execute|format|lint|scaffold|generate|setup|set up|configure)\b/i;

const SENTENCE_LEAD_RE =
  /^(?:(?:ok|okay|so|hey|hi|hello|and|but|also|now|please|thanks|well)\b[\s,!]*)+(?=\S)/i;

/** Openings that ask for information even when the sentence contains a word like "run" or "build". */
const INFO_QUESTION_RE =
  /^(?:(?:can|could|would)\s+you\s+(?:please\s+)?)?(?:(?:what|why|how|where|when|who|which)(?:['’]?s\b|\s+(?:is|are|was|were|am|do|does|did|can|could|should|would|will|has|have|had)\b)|how\s+(?:to|much|many|long|often|far|big)\b|(?:is|are|was|were|has|does|did)\s+(?:the|it|this|that|these|those|they|my|our|your|everything|all|any)\b|(?:do|did|have|are|am|were)\s+(?:you|we|i|they)\b(?!\s+able\b)|(?:should|can|could)\s+i\b|should\s+we\b|(?:tell|show)\s+me\s+(?:how|what|where|why|which|when|who|if|whether|about)\b|(?:explain|describe|summarize|walk\s+me\s+through)\b)/i;

const HOW_TO_RE = /\bhow\s+(?:to|(?:do|can|could|should|would)\s+(?:i|we|you))\b/i;

const ACTION_VERBS = MUTATION_ACTION_RE.source.slice('\\b('.length, -')\\b'.length);

/** A second clause that asks for work, as in "explain the bug and fix it". */
const REQUEST_CLAUSE_RE = new RegExp(
  `(?:[,;:]|\\b(?:and|then|so|but|please|also))\\s*(?:(?:and|then|please|also|just|now)\\s+)*(?:${ACTION_VERBS})\\b`,
  'i',
);
/** In "how do I build and run it", "and" only continues the question. */
const HOW_TO_REQUEST_CLAUSE_RE = new RegExp(
  `\\b(?:then|please|also)\\s+(?:(?:please|also|just)\\s+)*(?:${ACTION_VERBS})\\b`,
  'i',
);

function splitSentences(task: string): string[] {
  return task
    .split(/(?<=[?!])(?![?!.])\s*|(?<=\.)\s+|\n+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => /[\p{L}\p{N}]/u.test(sentence));
}

function isInfoQuestion(sentence: string): boolean {
  if (GREETING_RE.test(sentence)) return true;
  const text = sentence.replace(SENTENCE_LEAD_RE, '');
  if (INFO_QUESTION_RE.test(text)) {
    return !(HOW_TO_RE.test(text) ? HOW_TO_REQUEST_CLAUSE_RE : REQUEST_CLAUSE_RE).test(text);
  }
  return (QUESTION_LEAD_RE.test(text) || text.endsWith('?')) && !MUTATION_ACTION_RE.test(text);
}

/** True only if every sentence asks for information, so a request is never answered with words. */
function asksOnlyForInfo(task: string): boolean {
  const sentences = splitSentences(task);
  return sentences.length > 0 && sentences.every(isInfoQuestion);
}

const GIT_OPS_RE =
  /\b(git\s+(status|diff|log|add|commit|push|pull|fetch|branch|checkout|switch|stash|tag|remote|merge|reset|cherry-pick)|push\s+(this|it|changes|code|everything|all|to\s+github|to\s+origin|to\s+master|to\s+main|upstream)|commit\s+(and\s+push|all|changes|this|everything)|stage\s+and\s+commit|open\s+a?\s*pr|create\s+a?\s*(branch|pr|pull request))\b/i;

const SIMPLE_CLI_OPS_RE =
  /^(please\s+)?(run|check|execute)\s+(npm|pnpm|yarn|bun|npx|vitest|jest|pytest|cargo|go|tsc|eslint|prettier|tests?|build|lint|typecheck|format|check|ci|doctor|status)\b/i;

const SIMPLE_TOOL_OPS_RE =
  /^(please\s+)?(install|uninstall|add\s+package|remove\s+package|format(\s+the)?\s+code|run\s+prettier|run\s+eslint|lint\s+fix|fix\s+lint|bump\s+version|update\s+version)\b/i;

const TRIVIAL_EDIT_RE =
  /^(please\s+)?(fix\s+(a\s+|the\s+)?typo|rename\s+\S+\s+to\s+\S+|delete\s+(the\s+)?(unused\s+)?file|remove\s+unused|add\s+a?\s*comment|update\s+(the\s+)?readme\s+typo|change\s+\S+\s+to\s+\S+)\b/i;

const HIGH_COMPLEXITY_RE =
  /\b(architect|architecture|refactor|redesign|migrate|migration|integrate|integration|authentication|authorization|oauth|security|concurrency|distributed|state machine|pipeline|orchestrat|performance|optimi[sz]e|multi-?file|multi-?provider|end-to-end|database|schema|plugin|sdk|ci\/cd)\b/i;

const MAX_COMPLEXITY_RE =
  /\b(deep dive|comprehensive|full redesign|from scratch|security audit|complete rewrite|end-to-end overhaul|exhaustive|system-wide)\b/i;

const DEEP_QUESTION_RE =
  /\b(why\s+is|why\s+does|trace|debug|root\s+cause|compare\s+architecture|trade-?offs?|bottleneck|memory\s+leak|race\s+condition)\b/i;

export function isGitOperation(task: string): boolean {
  return GIT_OPS_RE.test(task);
}

function countStructuredItems(task: string): number {
  const lines = task.split(/\r?\n/);
  let count = 0;
  for (const line of lines) {
    if (/^\s*(\d+[.)]|[-*•])\s+\S/.test(line)) {
      count += 1;
    }
  }
  return count;
}

/**
 * Pure, zero-token classifier that decides whether a prompt should run as:
 * - 'answer': single read-only turn (questions, explanations, greetings)
 * - 'direct': single workspace-write turn (git ops, running scripts/tests, trivial 1-step edits)
 * - 'orchestrate': full multi-model Plan -> Approve -> Implement workflow
 */
export function analyzeTask(rawTask: string): TaskRoutingDecision {
  const task = rawTask.trim();
  const structuredItems = countStructuredItems(task);
  const length = task.length;

  if (GREETING_RE.test(task)) {
    return {
      route: 'answer',
      complexity: 'trivial',
      reason: 'conversational greeting',
      forced: false,
    };
  }

  // Multi-item numbered/bulleted specifications almost always benefit from planning.
  if (structuredItems >= 2) {
    const isMax = structuredItems >= 4 || length > 420 || MAX_COMPLEXITY_RE.test(task);
    return {
      route: 'orchestrate',
      complexity: isMax ? 'max' : 'high',
      reason: `multi-step specification (${structuredItems} items)`,
      forced: false,
    };
  }

  // Check read-only questions / explanations (provided no change is requested).
  const looksLikeQuestion = QUESTION_LEAD_RE.test(task) || task.endsWith('?');
  const hasMutationIntent = MUTATION_ACTION_RE.test(task);

  if ((looksLikeQuestion && !hasMutationIntent) || asksOnlyForInfo(task)) {
    const complexity: TaskComplexity = DEEP_QUESTION_RE.test(task)
      ? 'medium'
      : length < 70
        ? 'trivial'
        : 'low';
    return {
      route: 'answer',
      complexity,
      reason: 'read-only question',
      forced: false,
    };
  }

  // Simple git / GitHub / VCS operational requests (short, single-step, non-architectural).
  if (length <= 180 && GIT_OPS_RE.test(task) && !HIGH_COMPLEXITY_RE.test(task)) {
    return {
      route: 'direct',
      complexity: 'trivial',
      reason: 'simple git/GitHub operation',
      forced: false,
    };
  }

  // Simple repo command executions (tests, build, lint, format, package install).
  if (
    length <= 140 &&
    (SIMPLE_CLI_OPS_RE.test(task) || SIMPLE_TOOL_OPS_RE.test(task)) &&
    !HIGH_COMPLEXITY_RE.test(task)
  ) {
    return {
      route: 'direct',
      complexity: 'trivial',
      reason: 'simple CLI/tooling task',
      forced: false,
    };
  }

  // Very short, single-sentence trivial edits (typos, single renames, version bumps).
  if (length <= 120 && TRIVIAL_EDIT_RE.test(task) && !HIGH_COMPLEXITY_RE.test(task)) {
    return {
      route: 'direct',
      complexity: 'low',
      reason: 'trivial single-step edit',
      forced: false,
    };
  }

  // Default: multi-model orchestration for coding, feature building, debugging, refactoring.
  let complexity: TaskComplexity = 'medium';
  let reason = 'coding/engineering task';

  if (MAX_COMPLEXITY_RE.test(task) || length > 450) {
    complexity = 'max';
    reason = 'deep/comprehensive engineering task';
  } else if (HIGH_COMPLEXITY_RE.test(task) || length > 190) {
    complexity = 'high';
    reason = 'multi-module/architectural task';
  }

  return {
    route: 'orchestrate',
    complexity,
    reason,
    forced: false,
  };
}

/**
 * Combines task analysis with user config mode, smartRouting toggle, and explicit per-prompt overrides.
 */
export function resolveTaskRoute(params: {
  task: string;
  mode: ExecutionMode;
  smartRouting: boolean;
  forceRoute?: TaskRoute;
}): TaskRoutingDecision {
  const analyzed = analyzeTask(params.task);

  if (params.forceRoute) {
    return {
      ...analyzed,
      route: params.forceRoute,
      reason: `forced via /${params.forceRoute === 'orchestrate' ? 'plan' : params.forceRoute}`,
      forced: true,
    };
  }

  if (params.mode === 'direct') {
    return {
      ...analyzed,
      route: 'direct',
      reason: 'mode=direct',
      forced: true,
    };
  }

  if (params.mode === 'plan-only') {
    return {
      ...analyzed,
      route: 'orchestrate',
      reason: 'mode=plan-only',
      forced: true,
    };
  }

  if (!params.smartRouting) {
    return {
      ...analyzed,
      route: 'orchestrate',
      reason: 'smart routing disabled',
      forced: false,
    };
  }

  return analyzed;
}

export function clampEffortToSupported(
  target: EffortLevel,
  supportedEfforts?: EffortLevel[],
): EffortLevel {
  if (!supportedEfforts || supportedEfforts.length === 0) {
    return target;
  }
  if (supportedEfforts.includes(target)) {
    return target;
  }

  const targetRank = EFFORT_ORDER.indexOf(target);
  let best = supportedEfforts[0]!;
  let bestDist = Math.abs(EFFORT_ORDER.indexOf(best) - targetRank);

  for (const candidate of supportedEfforts.slice(1)) {
    const rank = EFFORT_ORDER.indexOf(candidate);
    const dist = Math.abs(rank - targetRank);
    if (dist < bestDist || (dist === bestDist && rank < EFFORT_ORDER.indexOf(best))) {
      best = candidate;
      bestDist = dist;
    }
  }

  return best;
}

function selectAutoTargetEffort(
  complexity: TaskComplexity,
  role: AgentRole,
  route: TaskRoute,
): EffortLevel {
  if (route === 'answer' || route === 'direct') {
    switch (complexity) {
      case 'trivial':
      case 'low':
        return 'low';
      case 'medium':
        return 'medium';
      case 'high':
      case 'max':
        return 'high';
    }
  }

  if (role === 'planner') {
    switch (complexity) {
      case 'trivial':
        return 'low';
      case 'low':
        return 'medium';
      case 'medium':
        return 'high';
      case 'high':
        return 'xhigh';
      case 'max':
        return 'max';
    }
  }

  if (role === 'reviewer') {
    switch (complexity) {
      case 'trivial':
      case 'low':
        return 'low';
      case 'medium':
        return 'medium';
      case 'high':
      case 'max':
        return 'high';
    }
  }

  // implementer
  switch (complexity) {
    case 'trivial':
    case 'low':
      return 'low';
    case 'medium':
      return 'medium';
    case 'high':
      return 'high';
    case 'max':
      return 'xhigh';
  }
}

export function resolveEffectiveEffort(params: {
  setting: EffortSetting;
  complexity: TaskComplexity;
  role: AgentRole;
  route: TaskRoute;
  supportedEfforts?: EffortLevel[];
}): { effort: EffortLevel; auto: boolean } {
  if (params.setting !== 'auto') {
    return {
      effort: clampEffortToSupported(params.setting, params.supportedEfforts),
      auto: false,
    };
  }

  const target = selectAutoTargetEffort(params.complexity, params.role, params.route);
  return {
    effort: clampEffortToSupported(target, params.supportedEfforts),
    auto: true,
  };
}

export const PLANNER_SYSTEM_PROMPT = [
  'You are the Architect / Planner in a multi-model coding orchestrator.',
  'Another AI model (the Implementer, running on a separate subscription) will execute your plan verbatim.',
  'You MUST operate strictly read-only: inspect the codebase as needed, but NEVER modify files.',
  'Produce a crisp, unambiguous, self-contained Markdown Implementation Plan that requires zero guesswork.',
].join('\n');

export const IMPLEMENTER_SYSTEM_PROMPT = [
  'You are the Implementer / Executor in a multi-model coding orchestrator.',
  'Follow the approved Implementation Plan carefully, write clean idiomatic code, and run the verification commands.',
  'At the end, output a concise completion report listing files changed, commands run, test results, and any caveats.',
].join('\n');

export const REVIEWER_SYSTEM_PROMPT = [
  'You are the Reviewer / Verifier in a multi-model coding orchestrator.',
  'Audit the Implementer diff strictly read-only against the approved Implementation Plan.',
  'Start your response with either `APPROVED` or `CHANGES REQUIRED`, followed by concise, file-referenced findings.',
].join('\n');

export const QA_SYSTEM_PROMPT = [
  'You are answering a direct read-only question in a developer terminal orchestrator.',
  'Use the provided Recent Session Activity and Workspace Context first; inspect workspace files read-only only if needed.',
  'NEVER modify files, NEVER write an implementation plan, and NEVER read external CLI directories (~/.claude, ~/.codex, ~/.gemini).',
  'Give a direct, concise, accurate answer.',
].join('\n');

export const DIRECT_SYSTEM_PROMPT = [
  'You are executing a straightforward, single-step task directly in the user workspace.',
  'Perform the requested operation cleanly without creating unnecessary planning documents.',
  'Finish with a brief 2-4 line summary of what you ran or changed and the outcome.',
].join('\n');

export const COMPACT_SYSTEM_PROMPT = [
  'You are compacting a multi-provider coding orchestrator session so fresh CLI sessions can resume with minimal tokens.',
  'Operate strictly read-only. Produce a dense, factual Markdown summary under 2,500 characters.',
  'Include only: (1) Completed work & decisions, (2) Files touched & active plan paths, (3) Open tasks or constraints.',
  'Omit pleasantries and redundant logs.',
].join('\n');

export function buildAnswerPrompt(
  question: string,
  repoContext?: { branch?: string; status?: string },
  recentActivity?: string[],
): string {
  const contextLines: string[] = [];
  if (repoContext?.branch) {
    contextLines.push(`- Git branch: \`${repoContext.branch}\``);
  }
  if (repoContext?.status && repoContext.status.trim().length > 0) {
    contextLines.push(`- Working tree status:\n\`\`\`\n${repoContext.status.trim()}\n\`\`\``);
  }

  return [
    question.trim(),
    ...(recentActivity && recentActivity.length > 0
      ? ['', '## Recent Orchestrator Session Activity', ...recentActivity]
      : []),
    ...(contextLines.length > 0 ? ['', '## Workspace Context', ...contextLines] : []),
  ].join('\n');
}

export function buildDirectPrompt(
  task: string,
  repoContext?: { branch?: string; status?: string },
  recentActivity?: string[],
): string {
  const contextLines: string[] = [];
  if (repoContext?.branch) {
    contextLines.push(`- Git branch: \`${repoContext.branch}\``);
  }
  if (repoContext?.status && repoContext.status.trim().length > 0) {
    contextLines.push(`- Working tree status:\n\`\`\`\n${repoContext.status.trim()}\n\`\`\``);
  }

  return [
    '# Direct Task',
    task.trim(),
    ...(recentActivity && recentActivity.length > 0
      ? ['', '## Recent Orchestrator Session Activity', ...recentActivity]
      : []),
    ...(contextLines.length > 0 ? ['', '## Workspace Context', ...contextLines] : []),
  ].join('\n');
}

export function buildCompactionPrompt(transcript: string, focus?: string): string {
  const clipped =
    transcript.length > 24000
      ? `${transcript.slice(-24000)}\n... [earlier transcript clipped]`
      : transcript;
  return [
    '# Session Compaction Request',
    ...(focus && focus.trim().length > 0 ? ['', `Priority focus: ${focus.trim()}`] : []),
    '',
    '## Session History & State',
    clipped.trim() || '(No prior history recorded)',
    '',
    'Produce the compact Markdown handoff summary now.',
  ].join('\n');
}

export function buildDeterministicCompaction(params: {
  sessionId: string;
  branch?: string;
  status?: string;
  focus?: string;
  activePlanPath?: string;
  runs: Array<{ task: string; outcome: string; summary?: string; planPath?: string }>;
  recentEntries: Array<{ kind: string; title: string; text: string }>;
}): string {
  const lines: string[] = [`# Compacted Session Summary (${params.sessionId})`, ''];

  if (params.focus && params.focus.trim().length > 0) {
    lines.push(`**Focus:** ${params.focus.trim()}`, '');
  }

  if (params.branch || params.status) {
    lines.push('## Workspace State');
    if (params.branch) lines.push(`- Branch: \`${params.branch}\``);
    if (params.activePlanPath) lines.push(`- Active plan: \`${params.activePlanPath}\``);
    if (params.status) {
      lines.push(`- Git status:\n\`\`\`\n${params.status.slice(0, 600)}\n\`\`\``);
    }
    lines.push('');
  }

  if (params.runs.length > 0) {
    lines.push('## Recent Tasks & Outcomes');
    for (const run of params.runs.slice(-8)) {
      const summary = run.summary ? ` — ${run.summary.replace(/\s+/g, ' ').slice(0, 140)}` : '';
      const planNote = run.planPath ? ` (plan: ${run.planPath})` : '';
      lines.push(`- [${run.outcome}] ${run.task.slice(0, 120)}${planNote}${summary}`);
    }
    lines.push('');
  } else if (params.recentEntries.length > 0) {
    lines.push('## Recent Activity');
    for (const entry of params.recentEntries.slice(-6)) {
      const snippet = entry.text.replace(/\s+/g, ' ').slice(0, 140);
      lines.push(`- **${entry.title}**: ${snippet}`);
    }
    lines.push('');
  }

  return lines.join('\n').trim();
}

export function wrapPromptWithCompactedContext(prompt: string, compactedContext: string): string {
  return [
    '<compacted_session_context>',
    compactedContext.trim(),
    '</compacted_session_context>',
    '',
    'Use the compacted session context above for continuity, then handle the current request below.',
    '',
    prompt,
  ].join('\n');
}

export function buildPlannerPrompt(
  task: string,
  repoContext?: { branch?: string; status?: string },
): string {
  const contextLines: string[] = [];
  if (repoContext?.branch) {
    contextLines.push(`- Git branch: \`${repoContext.branch}\``);
  }
  if (repoContext?.status && repoContext.status.trim().length > 0) {
    contextLines.push(`- Working tree status:\n\`\`\`\n${repoContext.status.trim()}\n\`\`\``);
  }

  return [
    '# Task',
    task.trim(),
    ...(contextLines.length > 0 ? ['', '## Workspace Context', ...contextLines] : []),
    '',
    '## Required Output Format',
    'Inspect the repository (read-only) and return a structured Markdown Implementation Plan with these sections:',
    '1. **Goal & Scope** — what is being built or changed.',
    '2. **Architecture & Key Decisions** — design choices, contracts, and invariants.',
    '3. **Exact File Changes** — every file to create/modify/delete with exact paths, exported types/functions, and concrete implementation details.',
    '4. **Ordered Implementation Steps** — clear numbered sequence for the Implementer.',
    '5. **Edge Cases & Verification** — exact test/build/lint commands to verify success.',
  ].join('\n');
}

export function buildRevisionPrompt(feedback: string, currentPlan: string): string {
  return [
    '# Plan Revision Request',
    '',
    'The user reviewed your previous plan and requested the following changes:',
    feedback.trim(),
    '',
    '## Previous Plan',
    currentPlan.trim(),
    '',
    'Return the complete, updated Markdown Implementation Plan (not just a partial diff) incorporating all requested changes.',
  ].join('\n');
}

export function buildImplementerPrompt(
  task: string,
  planPath: string,
  planContent: string,
): string {
  return [
    '# Approved Implementation Plan',
    '',
    `Original Task: ${task.trim()}`,
    `Saved Plan Artifact: ${planPath}`,
    '',
    '---',
    planContent.trim(),
    '---',
    '',
    '## Execution Instructions',
    '1. Implement every step of the approved plan in the current workspace.',
    '2. Run the verification / test / build commands specified in the plan.',
    '3. Finish with a concise summary covering: files created/modified, verification commands + results, and any remaining caveats.',
  ].join('\n');
}

export function buildFixPrompt(
  task: string,
  planPath: string,
  planContent: string,
  findings: string,
  source: 'reviewer' | 'user' = 'reviewer',
): string {
  const author = source === 'user' ? 'user' : 'Reviewer';
  return [
    source === 'user' ? '# Changes Requested By The User' : '# Review Findings To Fix',
    '',
    `Original Task: ${task.trim()}`,
    `Saved Plan Artifact: ${planPath}`,
    '',
    `You (or another Implementer) already implemented the approved plan in this workspace. The ${author} requires changes.`,
    '',
    source === 'user' ? '## User Feedback' : '## Reviewer Findings',
    findings.trim(),
    '',
    '## Approved Plan',
    planContent.trim(),
    '',
    '## Execution Instructions',
    '1. Inspect the current workspace first; do not restart the implementation from scratch.',
    '2. Fix every finding. If one is wrong, leave the code as it is and explain why in your summary.',
    '3. Re-run the verification commands and finish with a concise summary of fixes and results.',
  ].join('\n');
}

export type ReviewVerdict = 'approved' | 'changes_required' | 'unclear';

/**
 * Reads the verdict line, allowing Markdown decoration or a short preamble before it. The verdict
 * itself must be uppercase, so prose such as "Approved plan step 1 is done" is not an approval.
 */
export function parseReviewVerdict(text: string): ReviewVerdict {
  const match = text.match(
    /^[\s#>*_`-]*(?:[Vv]erdict[\s*_`]*:)?[\s*_`]*(APPROVED|CHANGES[\s_]+REQUIRED)\b/m,
  );
  if (!match?.[1]) return 'unclear';
  return match[1] === 'APPROVED' ? 'approved' : 'changes_required';
}

export function buildReviewerPrompt(
  task: string,
  planContent: string,
  gitDiff: string,
  implSummary: string,
): string {
  const truncatedDiff =
    gitDiff.length > 24000 ? `${gitDiff.slice(0, 24000)}\n\n... [diff truncated]` : gitDiff;

  return [
    '# Post-Implementation Verification Audit',
    '',
    `Original Task: ${task.trim()}`,
    '',
    '## Approved Plan',
    planContent.trim(),
    '',
    '## Implementer Summary',
    implSummary.trim() || '(No summary returned)',
    '',
    '## Git Diff',
    '```diff',
    truncatedDiff.trim() || '(No git diff detected)',
    '```',
    '',
    'Verify whether the implementation matches the approved plan, catches edge cases, and passes checks.',
    'Begin with `APPROVED` or `CHANGES REQUIRED`.',
  ].join('\n');
}

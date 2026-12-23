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

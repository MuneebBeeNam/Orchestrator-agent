import type { OrchestrationSnapshot } from '../orchestrator/engine.js';

export type StageState = 'idle' | 'active' | 'done' | 'stopped';

export interface Stage {
  id: 'plan' | 'approve' | 'implement' | 'review';
  label: string;
  state: StageState;
}

type PipelineInput = Pick<
  OrchestrationSnapshot,
  'phase' | 'step' | 'activeRouting' | 'activePlan'
> & { config: Pick<OrchestrationSnapshot['config'], 'mode' | 'reviewPass'> };

/** Works out which steps the current task goes through and how far it has come. */
export function getStages({
  phase,
  step,
  activeRouting,
  activePlan,
  config,
}: PipelineInput): Stage[] {
  const route = activeRouting?.route;
  const ended = phase === 'completed';
  const running: StageState =
    phase === 'planning' || phase === 'implementing' || phase === 'reviewing'
      ? 'active'
      : ended
        ? 'done'
        : phase === 'idle'
          ? 'idle'
          : 'stopped';

  if (route === 'answer') {
    return [
      { id: 'plan', label: 'Answer', state: running },
      { id: 'implement', label: 'Build', state: 'idle' },
    ];
  }
  if (route === 'direct') {
    return [
      { id: 'plan', label: 'Plan', state: 'idle' },
      { id: 'implement', label: 'Build', state: running },
    ];
  }

  const stages: Stage[] = [{ id: 'plan', label: 'Plan', state: 'idle' }];
  if (config.mode === 'direct') stages.length = 0;
  if (config.mode === 'gated') stages.push({ id: 'approve', label: 'Approve', state: 'idle' });
  if (config.mode !== 'plan-only') stages.push({ id: 'implement', label: 'Build', state: 'idle' });
  if (config.reviewPass && (config.mode === 'gated' || config.mode === 'auto')) {
    stages.push({ id: 'review', label: 'Review', state: 'idle' });
  }
  if (!route) return stages;

  if (ended) {
    // Settings may have changed since, so only mark what this plan really went through.
    const built = activePlan?.status === 'implemented';
    return stages.map((s) => ({ ...s, state: built || s.id === 'plan' ? 'done' : 'idle' }));
  }

  const current: Stage['id'] =
    phase === 'awaiting_approval'
      ? 'approve'
      : phase === 'needs_attention' || step === 'reviewing'
        ? 'review'
        : step === 'implementing' || step === 'fixing'
          ? 'implement'
          : 'plan';
  const position = stages.findIndex((s) => s.id === current);
  return stages.map((s, i) => ({
    ...s,
    state:
      i < position
        ? 'done'
        : i > position
          ? 'idle'
          : phase === 'awaiting_approval'
            ? 'active'
            : running,
  }));
}

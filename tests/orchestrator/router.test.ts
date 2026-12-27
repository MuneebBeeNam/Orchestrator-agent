import { describe, expect, it } from 'vitest';
import {
  analyzeTask,
  clampEffortToSupported,
  resolveEffectiveEffort,
  resolveTaskRoute,
} from '../../src/orchestrator/router.js';

describe('orchestrator/router', () => {
  it('routes read-only questions and greetings to answer without planning', () => {
    expect(analyzeTask('what does src/cli.ts do?')).toMatchObject({
      route: 'answer',
      complexity: 'trivial',
    });
    expect(analyzeTask('explain how rate limit detection works in this repository')).toMatchObject({
      route: 'answer',
    });
    expect(analyzeTask('why is the terminal flickering when I type a character?')).toMatchObject({
      route: 'answer',
      complexity: 'medium',
    });
    expect(analyzeTask('hello')).toMatchObject({
      route: 'answer',
      complexity: 'trivial',
    });
  });

  it('routes simple git/GitHub ops, CLI runs, and trivial edits to direct single-turn execution', () => {
    expect(analyzeTask('push to github')).toMatchObject({
      route: 'direct',
      complexity: 'trivial',
    });
    expect(analyzeTask('stage and commit all changes and push to master')).toMatchObject({
      route: 'direct',
      complexity: 'trivial',
    });
    expect(analyzeTask('can you push this to github?')).toMatchObject({
      route: 'direct',
      complexity: 'trivial',
    });
    expect(analyzeTask('run npm test')).toMatchObject({
      route: 'direct',
      complexity: 'trivial',
    });
    expect(analyzeTask('fix typo in README.md')).toMatchObject({
      route: 'direct',
      complexity: 'low',
    });
  });

  it('routes coding features, refactors, and multi-item specs to full orchestration', () => {
    expect(analyzeTask('Build slugify helper')).toMatchObject({
      route: 'orchestrate',
      complexity: 'medium',
    });
    expect(
      analyzeTask('Refactor the authentication middleware and migrate session storage'),
    ).toMatchObject({
      route: 'orchestrate',
      complexity: 'high',
    });
    expect(
      analyzeTask(
        '1. Fix terminal flicker\n2. Add smart routing\n3. Update Claude model names\n4. Add /compact',
      ),
    ).toMatchObject({
      route: 'orchestrate',
      complexity: 'max',
    });
  });

  it('respects explicit mode, smartRouting toggle, and forced per-prompt overrides', () => {
    expect(
      resolveTaskRoute({
        task: 'push to github',
        mode: 'gated',
        smartRouting: true,
        forceRoute: 'orchestrate',
      }),
    ).toMatchObject({ route: 'orchestrate', forced: true });

    expect(
      resolveTaskRoute({
        task: 'push to github',
        mode: 'gated',
        smartRouting: false,
      }),
    ).toMatchObject({ route: 'orchestrate', forced: false });

    expect(
      resolveTaskRoute({
        task: 'Build entire billing subsystem',
        mode: 'direct',
        smartRouting: true,
      }),
    ).toMatchObject({ route: 'direct', forced: true });
  });

  it('auto-selects effort by complexity & role, clamps to supported efforts, and honors manual pins', () => {
    // Auto effort for trivial direct task -> low
    expect(
      resolveEffectiveEffort({
        setting: 'auto',
        complexity: 'trivial',
        role: 'implementer',
        route: 'direct',
        supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
      }),
    ).toEqual({ effort: 'low', auto: true });

    // Auto effort for max complexity planner clamped to a model that caps at high
    expect(
      resolveEffectiveEffort({
        setting: 'auto',
        complexity: 'max',
        role: 'planner',
        route: 'orchestrate',
        supportedEfforts: ['low', 'medium', 'high'],
      }),
    ).toEqual({ effort: 'high', auto: true });

    // Auto effort for high complexity planner on Opus -> xhigh
    expect(
      resolveEffectiveEffort({
        setting: 'auto',
        complexity: 'high',
        role: 'planner',
        route: 'orchestrate',
        supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      }),
    ).toEqual({ effort: 'xhigh', auto: true });

    // Manual pin overrides auto logic
    expect(
      resolveEffectiveEffort({
        setting: 'max',
        complexity: 'trivial',
        role: 'planner',
        route: 'answer',
        supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      }),
    ).toEqual({ effort: 'max', auto: false });

    expect(clampEffortToSupported('none', ['low', 'medium', 'high'])).toBe('low');
  });
});

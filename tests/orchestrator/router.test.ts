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

  it.each([
    'is the task done? tell me how to open and see it in unity',
    'how do i run the game?',
    'is it finished? where is the build',
    'ok so how do I build and run this on my phone?',
    'is the build passing?',
    'did you commit all changes?',
    'how do i push to github?',
    'explain the commit history',
    'should we migrate to postgres?',
    'whats left to implement?',
  ])('answers "%s" even though it contains an action word or several sentences', (task) => {
    expect(analyzeTask(task).route).toBe('answer');
  });

  it.each([
    'explain the login bug and fix it',
    'is the header too big? make it smaller',
    'why is the build failing? fix it',
    'how does auth work? then add a logout button',
    'tell me how to run it, then fix the login page',
    'can you add a dark mode?',
    'are you able to add a dark mode?',
    "why don't you add a dark mode?",
    'what about adding tests? create them for the router',
    'what i want is to build a kite simulator',
    'when i click save, update the list',
    'have the button change its color',
    'do the refactor',
    'so i want to build a kite simulator, we can play the build in the unity engine right?',
  ])('still plans "%s", which asks for work', (task) => {
    expect(analyzeTask(task).route).toBe('orchestrate');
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

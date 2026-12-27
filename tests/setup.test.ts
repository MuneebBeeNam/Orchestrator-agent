import { describe, expect, it } from 'vitest';
import { runSetup } from '../src/setup.js';
import type { ProviderId, ProviderStatus } from '../src/types.js';

const provider = (
  id: ProviderId,
  installed: boolean,
  authenticated: boolean,
  installHint = `npm install -g ${id}-cli`,
): ProviderStatus => ({
  id,
  displayName: id,
  binaryName: id,
  installed,
  authenticated,
  loginCommand: `${id} login`,
  installHint,
});

function harness(statuses: ProviderStatus[], answer: boolean, exitCode = 0) {
  const commands: string[] = [];
  const lines: string[] = [];
  const result = runSetup({
    detect: async () => statuses.map((s) => ({ ...s })),
    confirm: async () => answer,
    run: async (command, args) => {
      commands.push([command, ...args].join(' '));
      if (exitCode === 0) {
        for (const s of statuses) {
          if (args.includes(`${s.id}-cli`)) s.installed = true;
          if (command === s.id) s.authenticated = true;
        }
      }
      return exitCode;
    },
    log: (line) => lines.push(line),
  });
  return { result, commands, lines };
}

describe('runSetup', () => {
  it('installs and signs in only where something is missing', async () => {
    const { result, commands } = harness(
      [provider('claude', true, true), provider('codex', false, false)],
      true,
    );
    expect(await result).toBe(2);
    expect(commands).toEqual(['npm install -g codex-cli', 'codex login']);
  });

  it('runs nothing without confirmation', async () => {
    const { result, commands, lines } = harness(
      [provider('claude', true, false), provider('codex', false, false)],
      false,
    );
    expect(await result).toBe(0);
    expect(commands).toEqual([]);
    expect(lines.join('\n')).toContain('claude login');
  });

  it('shows a link instead of running anything when there is no install command', async () => {
    const url = 'https://example.com/install';
    const { result, commands, lines } = harness([provider('antigravity', false, false, url)], true);
    expect(await result).toBe(0);
    expect(commands).toEqual([]);
    expect(lines.join('\n')).toContain(url);
  });

  it('reports a failed install and does not try to sign in', async () => {
    const { result, commands, lines } = harness([provider('codex', false, false)], true, 1);
    expect(await result).toBe(0);
    expect(commands).toEqual(['npm install -g codex-cli']);
    expect(lines.join('\n')).toContain('failed');
  });
});

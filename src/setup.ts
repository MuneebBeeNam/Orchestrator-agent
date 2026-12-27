import chalk from 'chalk';
import type { ProviderStatus } from './types.js';

export interface SetupDeps {
  detect: () => Promise<ProviderStatus[]>;
  /** Asks a yes/no question. Must resolve to false when there is no interactive terminal. */
  confirm: (question: string) => Promise<boolean>;
  /** Runs a command attached to the user's terminal and resolves to its exit code. */
  run: (command: string, args: string[]) => Promise<number | null>;
  log: (line: string) => void;
}

/** Install hints are either an npm command that can be run, or a page with instructions. */
function toRunnableInstall(hint: string): string[] | null {
  return hint.startsWith('npm install ') ? hint.split(' ') : null;
}

/**
 * Walks through every provider: offers to install a missing CLI and to open its official login.
 * Nothing runs without a confirmation. Returns how many providers are ready to use.
 */
export async function runSetup(deps: SetupDeps): Promise<number> {
  const runCommand = async ([command, ...args]: string[]): Promise<boolean> =>
    command !== undefined && (await deps.run(command, args)) === 0;

  let statuses = await deps.detect();

  for (const { id } of statuses) {
    const find = (): ProviderStatus => statuses.find((s) => s.id === id)!;
    let status = find();

    if (!status.installed) {
      const install = toRunnableInstall(status.installHint);
      if (!install) {
        deps.log(`${chalk.gray('○')} ${status.displayName}: install it from ${status.installHint}`);
        continue;
      }
      if (!(await deps.confirm(`${status.displayName} is missing. Run "${status.installHint}"?`))) {
        deps.log(`${chalk.gray('○')} ${status.displayName}: skipped (${status.installHint})`);
        continue;
      }
      const ok = await runCommand(install);
      statuses = await deps.detect();
      status = find();
      if (!status.installed) {
        deps.log(
          ok
            ? chalk.yellow(
                `${status.displayName} was installed but is not on PATH yet. Open a new terminal and run "orch setup" again.`,
              )
            : chalk.red(`Installing ${status.displayName} failed. See the output above.`),
        );
        continue;
      }
    }

    if (!status.authenticated) {
      if (!(await deps.confirm(`Sign in to ${status.displayName} ("${status.loginCommand}")?`))) {
        deps.log(`${chalk.yellow('◐')} ${status.displayName}: sign in with ${status.loginCommand}`);
        continue;
      }
      await runCommand(status.loginCommand.split(' '));
      statuses = await deps.detect();
      status = find();
    }

    deps.log(
      status.authenticated
        ? `${chalk.green('●')} ${status.displayName}: ready`
        : `${chalk.yellow('◐')} ${status.displayName}: still not signed in (${status.loginCommand})`,
    );
  }

  return statuses.filter((s) => s.installed && s.authenticated).length;
}

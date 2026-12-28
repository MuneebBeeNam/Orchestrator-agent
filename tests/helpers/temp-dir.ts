import fs from 'node:fs/promises';

/** Windows cannot remove a folder while a child process, such as git, still runs in it, so retry. */
export function removeTempDir(dir: string): Promise<void> {
  return fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

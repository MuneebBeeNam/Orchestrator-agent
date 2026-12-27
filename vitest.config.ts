import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Ink draws no live frames when CI is set, so the TUI tests would see an empty screen.
    env: { CI: 'false' },
    // Shared CI runners can be much slower than a developer machine.
    testTimeout: 30_000,
    expect: { poll: { timeout: 10_000 } },
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['src/**/*.ts'],
      exclude: ['src/tui/**/*.tsx', 'src/cli.ts'],
    },
  },
});

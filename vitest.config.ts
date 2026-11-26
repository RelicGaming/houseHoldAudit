import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts'],
    // Database tests share one throwaway database, so run files one at a time.
    fileParallelism: false,
    testTimeout: 30_000,
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**/*.ts', 'apps/server/src/**/*.ts'],
      // Process entry points are exercised by the Docker end-to-end run, not unit tests.
      exclude: ['apps/server/src/server.ts'],
      reporter: ['text-summary', 'text', 'html'],
      // Ratchet: these are floors, raised as coverage grows and never lowered (see CLAUDE.md).
      // The shared package is pure logic and the audit chain lives there, so it is held higher.
      thresholds: {
        statements: 86,
        branches: 78,
        functions: 86,
        lines: 89,
        'packages/shared/src/**': { statements: 92, branches: 85, functions: 100, lines: 96 },
      },
    },
  },
});

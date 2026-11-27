import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts'],
    // Database tests share one throwaway database, so run files one at a time.
    fileParallelism: false,
    testTimeout: 30_000,
    coverage: {
      provider: 'v8',
      // Web components (.tsx) are markup; the web app's logic lives in .ts modules and counts.
      include: ['packages/*/src/**/*.ts', 'apps/server/src/**/*.ts', 'apps/web/src/**/*.ts'],
      // Process entry points are exercised by the Docker end-to-end run, not unit tests.
      // The hooks (use-*.ts, status.ts) only wire browser events into React.
      exclude: [
        'apps/server/src/server.ts',
        'apps/server/src/verify-audit.ts',
        'apps/server/src/reset-two-factor.ts',
        'apps/web/src/use-*.ts',
        'apps/web/src/status.ts',
      ],
      reporter: ['text-summary', 'text', 'html'],
      // Ratchet: these are floors, raised as coverage grows and never lowered (see CLAUDE.md).
      // The shared package is pure logic and the audit chain lives there, so it is held higher.
      thresholds: {
        statements: 95,
        branches: 90,
        functions: 97,
        lines: 97,
        'packages/shared/src/**': { statements: 92, branches: 85, functions: 100, lines: 96 },
      },
    },
  },
});

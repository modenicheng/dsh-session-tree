import { defineConfig } from 'vitest/config'

/**
 * One Vitest preset for every package. Suffix convention:
 *   `src/*.spec.ts`  — a unit test (our own code, no harness runtime)
 *   `src/*.itest.ts` — an integration test (may load a harness package)
 * The `default` project runs unit tests and is what `pnpm test` and the CI unit
 * job execute.
 */
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: ['packages/*/src/**/*.spec.ts', 'packages/*/test/**/*.spec.ts'],
          environment: 'node',
          globals: false,
          reporters: ['default'],
          coverage: {
            provider: 'v8',
            reportsDirectory: 'coverage',
            reporter: ['text', 'lcov'],
            include: ['packages/*/src/**/*.ts'],
            exclude: ['**/*.spec.ts', '**/*.itest.ts', '**/index.ts', '**/src/client/**'],
            // Provisional gate (PLAN Phase 0): raise to 80 after M1 when the
            // packages carry real logic. This value only stops a regression.
            thresholds: {
              lines: 40,
              functions: 40,
              branches: 40,
              statements: 40,
            },
          },
        },
      },
      {
        test: {
          name: 'integration',
          include: ['packages/*/src/**/*.itest.ts'],
          environment: 'node',
          testTimeout: 30_000,
        },
      },
    ],
  },
})

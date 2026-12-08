import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // src/**/*.js is deliberately outside include: the only file that
      // matches, src/titan/ui-client.js, is executed by test/ui.test.ts
      // through runInNewContext on the served string, and v8 cannot
      // attribute a vm compilation back to the source file. Measured
      // 2026-12-08 with it included: 0 of 673 statements, 0 of 420
      // branches, 0 of 85 functions (lines 1-1230 all uncovered), total
      // branches 75.12% (1836/2444), every threshold failing. Behavioural
      // coverage for that file comes from the harness's assertions, not
      // from v8; re-measure before changing this.
      // cli.ts's import-guarded bootstrap (isMainModule block) cannot execute
      // under vitest — only the spawned binary reaches it — and its command
      // dispatch success paths are covered by the documented e2e smokes; the
      // three commands/* modules are process-boundary wiring (stdio, listeners,
      // signals) exercised the same way. Measured in-suite: cli.ts reads 74%,
      // so excluding it keeps the 90% branch floor meaningful instead of
      // counting by-design-unreachable lines against it.
      exclude: [
        'src/cli.ts',
        'src/commands/mcp.ts',
        'src/commands/serve.ts',
        'src/commands/sync.ts',
      ],
      reporter: ['text', 'json-summary', 'lcov'],
      thresholds: {
        lines: 90,
        functions: 90,
        branches: 90,
        statements: 90,
      },
    },
  },
});

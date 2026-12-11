import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: false,
    environment: 'node',
    include: ['test/**/*.nut.ts'],
    // Need a Dev Hub; see vitest.org-nut.config.ts.
    exclude: ['test/org-nuts/**'],
    fileParallelism: false,
    maxWorkers: 1,
    testTimeout: 600_000,
    hookTimeout: 600_000,
  },
});

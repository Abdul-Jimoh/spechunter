import { defineConfig } from 'vitest/config';

const TWO_MINUTES_MS = 2 * 60 * 1000;

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.e2e.test.ts'],
    testTimeout: TWO_MINUTES_MS,
    hookTimeout: TWO_MINUTES_MS,
    // Each file spawns its own processes and servers; never run two side by side.
    fileParallelism: false,
  },
});

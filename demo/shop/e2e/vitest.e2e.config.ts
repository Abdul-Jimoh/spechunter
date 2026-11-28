import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const TWENTY_MINUTES_MS = 20 * 60 * 1000;

export default defineConfig({
  root: fileURLToPath(new URL('../../..', import.meta.url)),
  test: {
    environment: 'node',
    include: ['demo/shop/e2e/**/*.e2e.test.ts'],
    testTimeout: TWENTY_MINUTES_MS,
    hookTimeout: TWENTY_MINUTES_MS,
    // The children and the hunt database belong to one file; never run two copies side by side.
    fileParallelism: false,
  },
});

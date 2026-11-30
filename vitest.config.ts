import { configDefaults, defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['test/**/*.test.ts', 'demo/shop/test/**/*.test.ts'],
    // The end-to-end test waits on real time windows and has its own command.
    exclude: [...configDefaults.exclude, 'demo/shop/e2e/**'],
    // Property tests can exceed the 5 s default when the machine is heavily loaded.
    testTimeout: 30000,
  },
});

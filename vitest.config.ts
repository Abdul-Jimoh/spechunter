import { configDefaults, defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['test/**/*.test.ts', 'demo/shop/test/**/*.test.ts'],
    // End-to-end tests wait on real time windows or spawn built code, and have their own commands.
    exclude: [...configDefaults.exclude, 'demo/shop/e2e/**', '**/*.e2e.test.ts'],
    // Property tests can exceed the 5 s default when the machine is heavily loaded.
    testTimeout: 30000,
  },
});

import { configDefaults, defineConfig } from 'vitest/config';

// End-to-end tests wait on real time windows or spawn built code, and have their own commands.
const exclude = [...configDefaults.exclude, 'demo/shop/e2e/**', 'apps/site/e2e/**', '**/*.e2e.test.ts'];

export default defineConfig({
  test: {
    globals: true,
    // Property tests can exceed the 5 s default when the machine is heavily loaded.
    testTimeout: 30000,
    projects: [
      {
        extends: true,
        test: {
          name: 'node',
          environment: 'node',
          include: ['test/**/*.test.ts', 'demo/shop/test/**/*.test.ts'],
          exclude,
        },
      },
      {
        extends: true,
        test: {
          name: 'site',
          environment: 'jsdom',
          include: ['apps/site/test/**/*.test.ts'],
          globalSetup: ['apps/site/test/global-setup.ts'],
          exclude,
        },
      },
    ],
  },
});

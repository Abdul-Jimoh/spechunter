/**
 * Playwright config of the Site_Smoke_Test (interface Requirement 25), run by `npm run test:e2e:site`.
 *
 * It runs on the system Google Chrome (`channel: 'chrome'`), so no browser is downloaded. On a machine without
 * Chrome, run `npx playwright install chromium` (about 150 MB) and remove the `channel` line below.
 */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const TWENTY_MINUTES_MS = 20 * 60 * 1000;

export default defineConfig({
  testDir: '.',
  testMatch: '*.e2e.test.ts',
  timeout: TWENTY_MINUTES_MS,
  // The hunt server, shop and traffic generator belong to one worker; never run two copies side by side.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: 'list',
  // Playwright keeps traces and screenshots here only on failure; the test deletes nothing it did not make.
  outputDir: resolve(repoRoot, 'var/site-e2e-results'),
  use: { trace: 'off', screenshot: 'off', video: 'off' },
  projects: [{ name: 'chrome', use: { browserName: 'chromium', channel: 'chrome' } }],
});

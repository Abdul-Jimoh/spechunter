// Runs the TypeScript docs step under Vite's module runner, after `vite build` has written the docs template.
import { fileURLToPath } from 'node:url';
import { runnerImport } from 'vite';

const { module } = await runnerImport(fileURLToPath(new URL('./docs.ts', import.meta.url)), { configFile: false });
module.main();

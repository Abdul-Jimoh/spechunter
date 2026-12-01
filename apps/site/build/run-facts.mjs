// Runs the TypeScript facts step under Vite's module runner, so `npm run build:site` needs no extra TS loader.
import { fileURLToPath } from 'node:url';
import { runnerImport } from 'vite';

const { module } = await runnerImport(fileURLToPath(new URL('./facts.ts', import.meta.url)), { configFile: false });
await module.main((href) => import(href));

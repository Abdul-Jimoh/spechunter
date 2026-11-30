import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHuntApiClient } from '../api/client.js';
import { DEFAULT_BUGFIX_DIR, findSpechunterRoot } from '../bugfix/write-files.js';
import type { Logger } from '../logger.js';
import { createSpecHunterMcpServer, type McpDeps } from './tools.js';

export const DEFAULT_HUNT_URL = 'http://127.0.0.1:4318';
export const URL_INVALID = 'SPECHUNTER_URL must be an http or https URL';
export const URL_UNEXPANDED =
  'SPECHUNTER_URL was not expanded by Kiro: approve SPECHUNTER_URL in "Mcp Approved Env Vars" and restart the server';

// Kiro leaves `${VAR}` in place when the variable is not approved.
const UNEXPANDED = /\$\{[^}]*\}/;

export type McpConfig =
  | { ok: true; baseUrl: URL; token?: string; missingToken?: 'unset' | 'unexpanded'; bugfix: McpDeps['bugfix'] }
  | { ok: false; message: string };

/** Reads the MCP_Server's environment. Never puts a variable's value into a message: it may hold credentials. */
export function readMcpConfig(env: NodeJS.ProcessEnv, cwd: string, spechunterRoot: string): McpConfig {
  const rawUrl = env.SPECHUNTER_URL || DEFAULT_HUNT_URL;
  if (UNEXPANDED.test(rawUrl)) return { ok: false, message: URL_UNEXPANDED };
  let baseUrl: URL;
  try {
    baseUrl = new URL(rawUrl);
  } catch {
    return { ok: false, message: URL_INVALID };
  }
  if (baseUrl.protocol !== 'http:' && baseUrl.protocol !== 'https:') return { ok: false, message: URL_INVALID };
  if (baseUrl.username !== '' || baseUrl.password !== '') return { ok: false, message: URL_INVALID };

  const bugfix: McpDeps['bugfix'] = {
    bugfixDir: resolve(cwd, env.SPECHUNTER_BUGFIX_DIR || DEFAULT_BUGFIX_DIR),
    spechunterRoot,
  };
  if (env.SPECHUNTER_REPO_DIR) bugfix.repoDir = resolve(cwd, env.SPECHUNTER_REPO_DIR);

  const token = env.SPECHUNTER_API_TOKEN;
  if (!token) return { ok: true, baseUrl, missingToken: 'unset', bugfix };
  if (/^\$\{[^}]*\}$/.test(token)) return { ok: true, baseUrl, missingToken: 'unexpanded', bugfix };
  return { ok: true, baseUrl, token, bugfix };
}

const stderrLogger: Logger = {
  info: (message) => process.stderr.write(`spechunter-mcp: ${message}\n`),
  error: (message) => process.stderr.write(`spechunter-mcp: error: ${message}\n`),
};

async function main(): Promise<void> {
  const config = readMcpConfig(process.env, process.cwd(), findSpechunterRoot());
  if (!config.ok) {
    stderrLogger.error(config.message);
    process.exitCode = 1;
    return;
  }
  const deps: McpDeps = { bugfix: config.bugfix, log: stderrLogger };
  if (config.token !== undefined) deps.client = createHuntApiClient({ baseUrl: config.baseUrl, token: config.token });
  else deps.missingToken = config.missingToken ?? 'unset';

  const server = createSpecHunterMcpServer(deps);
  await server.connect(new StdioServerTransport());
  // The URL carries no userinfo (checked above), so it is safe to log.
  stderrLogger.info(`reading the Hunt API at ${config.baseUrl.origin}${config.baseUrl.pathname}; bugfix specs go under ${config.bugfix.bugfixDir}`);
  if (deps.client === undefined) stderrLogger.info('SPECHUNTER_API_TOKEN is not set; every tool call will answer with an error');
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  main().catch((error: unknown) => {
    stderrLogger.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}

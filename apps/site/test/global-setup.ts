import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { MCP_SERVER_MODULE, REPO_ROOT } from '../build/facts.js';

/**
 * The Site_Facts read the MCP tool list from the built `dist/mcp/tools.js`. A fresh clone has no `dist/`, so it is
 * compiled here once, before the test files run in parallel, rather than by each file that needs it.
 */
export default function setup(): void {
  if (existsSync(join(REPO_ROOT, MCP_SERVER_MODULE))) return;
  execFileSync(process.execPath, [join(REPO_ROOT, 'node_modules/typescript/bin/tsc')], { cwd: REPO_ROOT });
}

import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHuntApiClient, HuntApiError, huntApiReportSource } from '../api/client.js';
import { ParamError, parseViolationId } from '../api/query.js';
import { generateBugfixSpec } from '../bugfix/generate.js';
import { UnknownCheckError } from '../bugfix/report.js';
import { findSpechunterRoot } from '../bugfix/write-files.js';
import { DEFAULT_BUGFIX_DIR } from '../hunt-server.js';

export interface BugfixIo {
  /** Where a relative Bugfix_Dir or repository directory is resolved, as the hunt server resolves them. */
  cwd: string;
  spechunterRoot: string;
  fetch?: typeof fetch;
}

export interface BugfixCliOutcome {
  exitCode: 0 | 1 | 2;
  stdout: string[];
  stderr: string[];
}

export const USAGE = 'usage: npm run bugfix -- <violation-id> [--overwrite]';
export const DEFAULT_HUNT_URL = 'http://127.0.0.1:4318';
export const OVERWRITE_NOTE = 'the bugfix spec already exists; run again with --overwrite to replace bugfix.md and .config.kiro';
const OVERWRITE_FLAG = '--overwrite';

function usage(reason: string): BugfixCliOutcome {
  return { exitCode: 2, stdout: [], stderr: [reason, USAGE] };
}

function failure(message: string): BugfixCliOutcome {
  return { exitCode: 1, stdout: [], stderr: [message] };
}

function parseArgs(argv: string[]): { id: number; overwrite: boolean } | string {
  let overwrite = false;
  const rest: string[] = [];
  for (const arg of argv) {
    if (arg === OVERWRITE_FLAG) overwrite = true;
    else rest.push(arg);
  }
  if (rest.length === 0) return 'no violation id given';
  if (rest.length > 1) return 'expected exactly one violation id';
  const id = parseViolationId(rest[0]!);
  if (id instanceof ParamError) return `the violation id must be a positive integer, got ${JSON.stringify(rest[0])}`;
  return { id, overwrite };
}

/** Undefined when the value is not an http or https URL, or carries a username or password. */
function parseHuntUrl(raw: string): URL | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  if (url.username !== '' || url.password !== '') return undefined;
  return url;
}

/** Writes the Bugfix_Spec for one Violation, read through the Hunt_API (Requirement 13). */
export async function runBugfixCli(argv: string[], env: NodeJS.ProcessEnv, io: BugfixIo): Promise<BugfixCliOutcome> {
  const args = parseArgs(argv);
  if (typeof args === 'string') return usage(args);

  // The value is not echoed: it may hold credentials.
  const baseUrl = parseHuntUrl(env.SPECHUNTER_URL || DEFAULT_HUNT_URL);
  if (baseUrl === undefined) return failure('SPECHUNTER_URL must be an http or https URL');
  const token = env.SPECHUNTER_API_TOKEN;
  if (!token) return failure('SPECHUNTER_API_TOKEN is not set');
  // Never let the token into a message, whatever an error carries.
  const scrub = (text: string): string => text.split(token).join('[redacted]');

  const client = createHuntApiClient({ baseUrl, token, ...(io.fetch !== undefined && { fetch: io.fetch }) });
  // Same rules as the hunt server's readConfig: empty counts as unset.
  const options: Parameters<typeof generateBugfixSpec>[2] = {
    bugfixDir: resolve(io.cwd, env.SPECHUNTER_BUGFIX_DIR || DEFAULT_BUGFIX_DIR),
    overwrite: args.overwrite,
    spechunterRoot: io.spechunterRoot,
  };
  if (env.SPECHUNTER_REPO_DIR) options.repoDir = resolve(io.cwd, env.SPECHUNTER_REPO_DIR);

  let outcome: Awaited<ReturnType<typeof generateBugfixSpec>>;
  try {
    outcome = await generateBugfixSpec(args.id, huntApiReportSource(client), options);
  } catch (error) {
    if (error instanceof HuntApiError || error instanceof UnknownCheckError) return failure(scrub(error.message));
    const message = error instanceof Error ? error.message : String(error);
    return failure(scrub(`cannot write the bugfix spec for violation ${args.id}: ${message}`));
  }

  switch (outcome.status) {
    case 'refused':
      return failure(outcome.message);
    case 'exists':
      return {
        exitCode: 0,
        stdout: outcome.paths.length === 0 ? [outcome.folderPath] : outcome.paths,
        stderr: [OVERWRITE_NOTE],
      };
    case 'written':
    case 'overwritten':
      return { exitCode: 0, stdout: outcome.paths, stderr: [] };
  }
}

async function main(): Promise<void> {
  const outcome = await runBugfixCli(process.argv.slice(2), process.env, {
    cwd: process.cwd(),
    spechunterRoot: findSpechunterRoot(),
  });
  for (const line of outcome.stdout) process.stdout.write(`${line}\n`);
  for (const line of outcome.stderr) process.stderr.write(`${line}\n`);
  process.exitCode = outcome.exitCode;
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

if (isEntryPoint()) void main();

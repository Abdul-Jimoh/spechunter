// Spawns the built server: run `npm run build` first (the command that runs this file does).
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/client';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const MAIN = fileURLToPath(new URL('../../dist/mcp/main.js', import.meta.url));
const TOKEN = 'mcp-e2e-token-7f3a9c41d2';

interface Running {
  child: ChildProcessWithoutNullStreams;
  stdout: () => string;
  stderr: () => string;
  exited: Promise<number | null>;
}

const children: ChildProcessWithoutNullStreams[] = [];
const servers: Server[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) if (child.exitCode === null) child.kill();
  for (const server of servers.splice(0)) await new Promise((done) => server.close(done));
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function startMcp(env: Record<string, string>): Running {
  const cwd = mkdtempSync(join(tmpdir(), 'spechunter-mcp-e2e-'));
  tempDirs.push(cwd);
  const base: Record<string, string> = {};
  // Only what node needs, so a developer's own SPECHUNTER_* variables cannot leak in.
  for (const key of ['PATH', 'HOME', 'SYSTEMROOT', 'TMPDIR']) {
    const value = process.env[key];
    if (value !== undefined) base[key] = value;
  }
  const child = spawn(process.execPath, [MAIN], { cwd, env: { ...base, ...env }, stdio: 'pipe' });
  children.push(child);
  let out = '';
  let err = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => (out += chunk));
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => (err += chunk));
  const exited = new Promise<number | null>((done) => child.on('exit', (code) => done(code)));
  return { child, stdout: () => out, stderr: () => err, exited };
}

function send(running: Running, message: object): void {
  running.child.stdin.write(`${JSON.stringify(message)}\n`);
}

async function until(done: () => boolean, what: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function stdoutMessages(running: Running): Array<Record<string, unknown>> {
  return running
    .stdout()
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function responseTo(running: Running, id: number): Record<string, unknown> | undefined {
  try {
    return stdoutMessages(running).find((message) => message.id === id);
  } catch {
    return undefined;
  }
}

async function initialize(running: Running): Promise<Record<string, unknown>> {
  send(running, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'e2e', version: '0' } },
  });
  await until(() => responseTo(running, 1) !== undefined, 'the initialize response');
  send(running, { jsonrpc: '2.0', method: 'notifications/initialized' });
  return responseTo(running, 1)!;
}

/** A Hunt_API stand-in that answers 500 and echoes the Authorization header back in the error message. */
async function echoingApi(): Promise<{ url: string; authHeaders: string[] }> {
  const authHeaders: string[] = [];
  const server = createServer((req, res) => {
    const auth = req.headers.authorization ?? '';
    authHeaders.push(auth);
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: `rejected ${auth}` } }));
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, authHeaders };
}

describe('MCP server stdio entry point', () => {
  it('answers initialize with only JSON-RPC on stdout and logs on stderr', async () => {
    const running = startMcp({ SPECHUNTER_URL: 'http://127.0.0.1:9', SPECHUNTER_API_TOKEN: TOKEN });
    const response = await initialize(running);

    expect(response).toMatchObject({ jsonrpc: '2.0', id: 1, result: { serverInfo: { name: 'spechunter' } } });
    await until(() => running.stderr().includes('reading the Hunt API at http://127.0.0.1:9/'), 'the start-up log');
    for (const message of stdoutMessages(running)) expect(message.jsonrpc).toBe('2.0');

    running.child.stdin.end();
    expect(await running.exited).toBe(0);
  });

  it('answers tool calls with the token-unset error when SPECHUNTER_API_TOKEN is empty', async () => {
    const running = startMcp({ SPECHUNTER_API_TOKEN: '' });
    await initialize(running);
    send(running, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_checks', arguments: {} } });
    await until(() => responseTo(running, 2) !== undefined, 'the tools/call response');

    expect(responseTo(running, 2)).toMatchObject({
      result: { isError: true, content: [{ type: 'text', text: 'SPECHUNTER_API_TOKEN is not set' }] },
    });
    for (const message of stdoutMessages(running)) expect(message.jsonrpc).toBe('2.0');
  });

  it.each([
    ['a non-http scheme', 'ftp://127.0.0.1:4318'],
    ['userinfo', 'http://alice:s3cret-pw@127.0.0.1:4318'],
    ['an unexpanded variable', '${SPECHUNTER_URL}'],
    ['a value that is not a URL', 'not a url'],
  ])('exits non-zero naming SPECHUNTER_URL for %s', async (_case, url) => {
    const running = startMcp({ SPECHUNTER_URL: url, SPECHUNTER_API_TOKEN: TOKEN });

    expect(await running.exited).toBe(1);
    expect(running.stderr()).toContain('SPECHUNTER_URL');
    expect(running.stderr()).not.toContain('s3cret-pw');
    expect(running.stdout()).toBe('');
  });

  it('never writes the token to stdout or stderr, even when the Hunt API echoes it back', async () => {
    const api = await echoingApi();
    const running = startMcp({ SPECHUNTER_URL: api.url, SPECHUNTER_API_TOKEN: TOKEN });
    await initialize(running);
    send(running, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_checks', arguments: {} } });
    send(running, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'write_bugfix_spec', arguments: { violationId: 1 } },
    });
    await until(() => responseTo(running, 2) !== undefined && responseTo(running, 3) !== undefined, 'both tool results');

    // The token did reach the API, so its absence from the streams is the client's doing.
    expect(api.authHeaders).toContain(`Bearer ${TOKEN}`);
    expect(responseTo(running, 2)).toMatchObject({ result: { isError: true } });
    expect(JSON.stringify(responseTo(running, 2))).toContain(`Hunt API at ${api.url}`);
    running.child.stdin.end();
    await running.exited;
    expect(running.stdout()).not.toContain(TOKEN);
    expect(running.stderr()).not.toContain(TOKEN);
  });
});

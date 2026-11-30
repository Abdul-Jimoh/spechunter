import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createHuntApiClient, type HuntApiClient } from '../../src/api/client.js';
import { handleApiRequest, type ApiDeps } from '../../src/api/handler.js';
import { findSpechunterRoot, OWN_ROOT_REFUSAL } from '../../src/bugfix/write-files.js';
import type { LatencyCheck } from '../../src/checks/types.js';
import type { TraceSpan } from '../../src/evaluator/types.js';
import {
  createSpecHunterMcpServer,
  TOKEN_NOT_SET,
  TOKEN_UNEXPANDED,
  UNTRUSTED_LINE,
  type McpDeps,
} from '../../src/mcp/tools.js';
import { openHuntStore, type HuntStore } from '../../src/store/store.js';

const TOKEN = 'mcp-tools-test-token-7c3e';
const BASE = new URL('http://hunt.example:4318');
const SPECHUNTER_ROOT = findSpechunterRoot();
const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736';
const SPAN_END = 1_700_000_003_500;

const SLOW_SPAN: TraceSpan = {
  traceId: TRACE_ID,
  spanId: '00f067aa0ba902b7',
  spanName: 'GET /products/:id',
  startTime: SPAN_END - 3_500,
  endTime: SPAN_END,
  status: 'OK',
  attributes: { 'http.route': '/products/:id', 'user.email': 'not-allowed@example.com' },
};

function latencyCheck(id: string, criterion: string): LatencyCheck {
  return {
    type: 'latency',
    id,
    threshold: { value: 2, unit: 'seconds', rawText: '2 seconds' },
    spanBinding: { spanName: 'GET /products/:id', errorCondition: { attribute: 'http.status_code', gte: 500 } },
    metadata: {
      requirementId: id,
      requirementText: `WHEN a shopper opens a product page THE shop SHALL respond within 2 seconds (${criterion})`,
      filePath: '/repo/.kiro/specs/demo-shop/requirements.md',
      lineNumber: 10,
      criterionNumber: criterion,
    },
  };
}

interface Call {
  url: string;
  authorization: string | null;
}

interface Harness {
  client: Client;
  calls: Call[];
  violationId: number;
  /** The Hunt_API's own answer for a path, to compare tool results with. */
  api(path: string): unknown;
  bugfixDir: string;
  logs: string[];
}

const stores: HuntStore[] = [];
const clients: Client[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  for (const c of clients.splice(0)) await c.close();
  for (const s of stores.splice(0)) s.close();
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'spechunter-mcp-tools-')));
  tempDirs.push(dir);
  return dir;
}

async function connect(deps: McpDeps): Promise<Client> {
  const server = createSpecHunterMcpServer(deps);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'tools-test', version: '1.0.0' });
  await client.connect(clientSide);
  clients.push(client);
  return client;
}

function seededStore(): { store: HuntStore; held: LatencyCheck[]; violationId: number } {
  const store = openHuntStore(':memory:');
  stores.push(store);
  const held = [latencyCheck('req-a', '6.1'), latencyCheck('req-b', '6.2')];
  store.saveChecks(held);
  store.insertSpans([SLOW_SPAN]);
  const violationId = store.applyEvaluation('req-a', SPAN_END + 1_000, 'violation', {
    kind: 'open',
    reason: '1 of 1 "GET /products/:id" spans took longer than 2 seconds',
    traceIds: [TRACE_ID],
    spanKeys: [{ traceId: TRACE_ID, spanId: SLOW_SPAN.spanId }],
  }).openedViolationId!;
  return { store, held, violationId };
}

async function harness(options: { bugfixDir?: string } = {}): Promise<Harness> {
  const { store, held, violationId } = seededStore();
  const logs: string[] = [];
  const apiDeps: ApiDeps = {
    reader: store.reader,
    heldChecks: () => held,
    apiToken: TOKEN,
    cwd: '/repo',
    log: { info: () => {}, error: () => {} },
  };
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const authorization = new Headers(init?.headers).get('authorization');
    calls.push({ url: url.pathname + url.search, authorization });
    const answer = handleApiRequest(
      { method: 'GET', url: url.pathname + url.search, ...(authorization !== null && { authorization }) },
      apiDeps,
    );
    return new Response(answer.body, { status: answer.status, headers: answer.headers });
  }) as typeof fetch;
  const bugfixDir = options.bugfixDir ?? join(tempDir(), 'bugfix-specs');
  const client = await connect({
    client: createHuntApiClient({ baseUrl: BASE, token: TOKEN, fetch: fetchImpl }),
    bugfix: { bugfixDir, spechunterRoot: SPECHUNTER_ROOT },
    log: { info: (m) => logs.push(m), error: (m) => logs.push(m) },
  });
  const api = (path: string): unknown =>
    JSON.parse(handleApiRequest({ method: 'GET', url: path, authorization: `Bearer ${TOKEN}` }, apiDeps).body);
  return { client, calls, violationId, api, bugfixDir, logs };
}

type ToolResult = { isError?: boolean; content: { type: string; text?: string }[] };

async function call(client: Client, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  return (await client.callTool({ name, arguments: args })) as ToolResult;
}

function textOf(result: ToolResult): string {
  expect(result.content).toHaveLength(1);
  expect(result.content[0]!.type).toBe('text');
  return result.content[0]!.text!;
}

/** Splits a read result into the fixed line and the parsed JSON. */
function readResult(result: ToolResult): Record<string, unknown> {
  expect(result.isError).not.toBe(true);
  const text = textOf(result);
  const newline = text.indexOf('\n');
  expect(text.slice(0, newline)).toBe(UNTRUSTED_LINE);
  return JSON.parse(text.slice(newline + 1)) as Record<string, unknown>;
}

const TOOL_NAMES = ['list_checks', 'list_violations', 'get_violation', 'get_trace', 'write_bugfix_spec'];

describe('MCP tools: schema failures', () => {
  // SDK 2.4.0 validates against the registered schema and turns a failure into an isError result, not a
  // JSON-RPC error, so the registered schemas stay strict and the handler check is a second guard.
  it('answers an invalid input with an error result naming the input and sends no request (15.8)', async () => {
    const h = await harness();
    const cases: [string, Record<string, unknown>, string][] = [
      ['get_violation', { id: 'seven' }, 'id'],
      ['get_violation', { id: 0 }, 'id'],
      ['list_checks', { limit: 201 }, 'limit'],
      ['list_violations', { status: 'pending' }, 'status'],
      ['get_trace', { traceId: TRACE_ID.toUpperCase() }, 'traceId'],
      ['write_bugfix_spec', { violationId: 1.5 }, 'violationId'],
    ];
    for (const [name, args, field] of cases) {
      const result = await call(h.client, name, args);
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain(field);
    }
    expect(h.calls).toEqual([]);
  });
});

describe('MCP tools: listing', () => {
  it('lists the five tools with schemas, descriptions and annotations (15.1, 15.9)', async () => {
    const h = await harness();
    const { tools } = await h.client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());
    for (const tool of tools) {
      expect(tool.description?.length).toBeGreaterThan(20);
      expect(tool.inputSchema.type).toBe('object');
      const readOnly = tool.name !== 'write_bugfix_spec';
      expect(tool.annotations?.readOnlyHint).toBe(readOnly);
      if (readOnly) expect(tool.description).toContain('untrustedTelemetry');
    }
    const byName = new Map(tools.map((t) => [t.name, t]));
    expect(Object.keys(byName.get('list_checks')!.inputSchema.properties ?? {}).sort()).toEqual(
      ['criterion', 'cursor', 'limit', 'spec'],
    );
    expect(Object.keys(byName.get('list_violations')!.inputSchema.properties ?? {}).sort()).toEqual(
      ['criterion', 'cursor', 'limit', 'since', 'spec', 'status'],
    );
    expect(byName.get('get_violation')!.inputSchema.required).toEqual(['id']);
    expect(byName.get('get_trace')!.inputSchema.required).toEqual(['traceId']);
    expect(byName.get('write_bugfix_spec')!.inputSchema.required).toEqual(['violationId']);
    expect(byName.get('write_bugfix_spec')!.annotations).toMatchObject({ destructiveHint: true, idempotentHint: true });
  });
});

describe('MCP tools: read tools', () => {
  it('list_checks sends its inputs to GET /api/v1/checks with the bearer token (15.2, 14.2)', async () => {
    const h = await harness();
    const body = readResult(await call(h.client, 'list_checks', { spec: 'demo-shop', criterion: '6.1', limit: 5 }));
    expect(h.calls).toEqual([
      { url: '/api/v1/checks?spec=demo-shop&criterion=6.1&limit=5', authorization: `Bearer ${TOKEN}` },
    ]);
    const api = h.api('/api/v1/checks?spec=demo-shop&criterion=6.1&limit=5') as { items: object[] };
    expect(body).toEqual({ items: api.items.map((item) => ({ ...item, untrustedTelemetry: {} })) });
  });

  it('list_violations moves the reason under untrustedTelemetry (15.3, 9.4)', async () => {
    const h = await harness();
    const args = { status: 'open', since: 0, spec: 'demo-shop', criterion: '6.1', limit: 10 };
    const body = readResult(await call(h.client, 'list_violations', args));
    const path = '/api/v1/violations?status=open&since=0&spec=demo-shop&criterion=6.1&limit=10';
    expect(h.calls.map((c) => c.url)).toEqual([path]);
    const api = h.api(path) as { items: { reason: unknown }[] };
    expect(api.items).toHaveLength(1);
    expect(body).toEqual({
      items: api.items.map(({ reason, ...rest }) => ({ ...rest, untrustedTelemetry: { reason } })),
    });
  });

  it('get_violation keeps ids and the check outside and the evidence inside untrustedTelemetry (15.4, 9.4)', async () => {
    const h = await harness();
    const body = readResult(await call(h.client, 'get_violation', { id: h.violationId }));
    expect(h.calls.map((c) => c.url)).toEqual([`/api/v1/violations/${h.violationId}`]);
    const api = h.api(`/api/v1/violations/${h.violationId}`) as Record<string, unknown> & {
      violation: { reason: unknown };
    };
    const { reason, ...violation } = api.violation;
    expect(body).toEqual({
      violation,
      check: api.check,
      evidenceSpanTotal: api.evidenceSpanTotal,
      untrustedTelemetry: {
        reason,
        evidenceTraceIds: api.evidenceTraceIds,
        evidenceSpans: api.evidenceSpans,
        missingSpanKeys: api.missingSpanKeys,
      },
    });
    expect(JSON.stringify(body)).not.toContain('not-allowed@example.com');
  });

  it('get_trace sends limit and cursor and puts each span under untrustedTelemetry (15.5)', async () => {
    const h = await harness();
    const body = readResult(await call(h.client, 'get_trace', { traceId: TRACE_ID, limit: 3 }));
    expect(h.calls.map((c) => c.url)).toEqual([`/api/v1/traces/${TRACE_ID}?limit=3`]);
    const api = h.api(`/api/v1/traces/${TRACE_ID}?limit=3`) as { traceId: string; items: object[] };
    expect(body).toEqual({ traceId: api.traceId, items: api.items.map((span) => ({ untrustedTelemetry: span })) });
    expect(api.items).toHaveLength(1);
  });
});

describe('MCP tools: write_bugfix_spec', () => {
  it('writes the spec and returns absolute paths, folder, spec name and criterion (15.6)', async () => {
    const h = await harness();
    const result = await call(h.client, 'write_bugfix_spec', { violationId: h.violationId });
    expect(result.isError).not.toBe(true);
    const body = JSON.parse(textOf(result)) as Record<string, unknown> & { paths: string[]; folderPath: string };
    expect(body).toMatchObject({ status: 'written', specName: 'demo-shop', criterion: '6.1' });
    expect(body.folderPath).toBe(join(h.bugfixDir, '.kiro', 'specs', body.bugfixFolder as string));
    expect(body.paths.sort()).toEqual([join(body.folderPath, '.config.kiro'), join(body.folderPath, 'bugfix.md')]);
    for (const path of body.paths) {
      expect(isAbsolute(path)).toBe(true);
      expect(existsSync(path)).toBe(true);
    }
    expect(readFileSync(join(body.folderPath, 'bugfix.md'), 'utf8')).toContain('respond within 2 seconds (6.1)');
    // The violation detail, then the checks of its spec.
    expect(h.calls.map((c) => c.url.split('?')[0])).toEqual([`/api/v1/violations/${h.violationId}`, '/api/v1/checks']);
  });

  it('leaves an existing folder alone, then overwrites only the two files when asked (13.7, 15.7, 13.8)', async () => {
    const h = await harness();
    const first = JSON.parse(textOf(await call(h.client, 'write_bugfix_spec', { violationId: h.violationId }))) as {
      paths: string[];
      folderPath: string;
    };
    const bugfixPath = join(first.folderPath, 'bugfix.md');
    const notes = join(first.folderPath, 'design.md');
    writeFileSync(bugfixPath, 'edited by hand\n');
    writeFileSync(notes, 'kept\n');

    const second = JSON.parse(textOf(await call(h.client, 'write_bugfix_spec', { violationId: h.violationId })));
    expect(second).toMatchObject({ status: 'exists', folderPath: first.folderPath });
    expect((second.paths as string[]).sort()).toEqual([...first.paths].sort());
    expect(readFileSync(bugfixPath, 'utf8')).toBe('edited by hand\n');

    const third = JSON.parse(
      textOf(await call(h.client, 'write_bugfix_spec', { violationId: h.violationId, overwrite: true })),
    );
    expect(third).toMatchObject({ status: 'overwritten', folderPath: first.folderPath });
    expect(readFileSync(bugfixPath, 'utf8')).toContain('# Bugfix Requirements Document');
    expect(readFileSync(notes, 'utf8')).toBe('kept\n');
  });

  it("refuses SpecHunter's own root as an error result (13.9)", async () => {
    const h = await harness({ bugfixDir: SPECHUNTER_ROOT });
    const result = await call(h.client, 'write_bugfix_spec', { violationId: h.violationId });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe(OWN_ROOT_REFUSAL);
  });

  it('reports an unknown Violation_Id as an error naming the Hunt_URL', async () => {
    const h = await harness();
    const result = await call(h.client, 'write_bugfix_spec', { violationId: 999 });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe('Hunt API at http://hunt.example:4318 answered 404: violation 999 not found');
  });
});

describe('MCP tools: missing token and API failures', () => {
  const someArgs: Record<string, Record<string, unknown>> = {
    list_checks: {},
    list_violations: {},
    get_violation: { id: 1 },
    get_trace: { traceId: TRACE_ID },
    write_bugfix_spec: { violationId: 1 },
  };

  it('answers every tool with the token-unset error, with the approval hint when unexpanded (14.6)', async () => {
    const bugfix = { bugfixDir: join(tempDir(), 'out'), spechunterRoot: SPECHUNTER_ROOT };
    const log = { info: () => {}, error: () => {} };
    const unset = await connect({ bugfix, log });
    const unexpanded = await connect({ missingToken: 'unexpanded', bugfix, log });
    for (const name of TOOL_NAMES) {
      const a = await call(unset, name, someArgs[name]!);
      expect(a.isError).toBe(true);
      expect(textOf(a)).toBe(TOKEN_NOT_SET);
      const b = await call(unexpanded, name, someArgs[name]!);
      expect(b.isError).toBe(true);
      expect(textOf(b)).toBe(TOKEN_UNEXPANDED);
    }
    expect(TOKEN_UNEXPANDED).toContain('SPECHUNTER_API_TOKEN is not set');
    expect(TOKEN_UNEXPANDED).toContain('Mcp Approved Env Vars');
    expect(existsSync(bugfix.bugfixDir)).toBe(false);
  });

  async function failingServer(fetchImpl: typeof fetch, timeoutMs?: number): Promise<{ client: Client; logs: string[] }> {
    const logs: string[] = [];
    const api: HuntApiClient = createHuntApiClient({
      baseUrl: BASE,
      token: TOKEN,
      fetch: fetchImpl,
      ...(timeoutMs !== undefined && { timeoutMs }),
    });
    const client = await connect({
      client: api,
      bugfix: { bugfixDir: join(tempDir(), 'out'), spechunterRoot: SPECHUNTER_ROOT },
      log: { info: (m) => logs.push(m), error: (m) => logs.push(m) },
    });
    return { client, logs };
  }

  it('names the Hunt_URL and the status or connection error, never the token (14.7)', async () => {
    const refusing = (async () => {
      throw new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED 127.0.0.1:4318') });
    }) as typeof fetch;
    const answering401 = (async () =>
      new Response(JSON.stringify({ error: { message: `bad token ${TOKEN}` } }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;
    const unreachable = await failingServer(refusing);
    const denied = await failingServer(answering401);
    for (const name of TOOL_NAMES) {
      const a = await call(unreachable.client, name, someArgs[name]!);
      expect(a.isError).toBe(true);
      expect(textOf(a)).toBe('Hunt API at http://hunt.example:4318 could not be reached: connect ECONNREFUSED 127.0.0.1:4318');
      const b = await call(denied.client, name, someArgs[name]!);
      expect(b.isError).toBe(true);
      expect(textOf(b)).toMatch(/^Hunt API at http:\/\/hunt\.example:4318 answered 401: /);
      expect(textOf(b)).not.toContain(TOKEN);
    }
    for (const line of [...unreachable.logs, ...denied.logs]) expect(line).not.toContain(TOKEN);
  });

  it('says the Hunt_API did not answer when the request times out (14.9)', async () => {
    const never = (() => new Promise<Response>(() => {})) as typeof fetch;
    const { client } = await failingServer(never, 50);
    for (const name of TOOL_NAMES) {
      const result = await call(client, name, someArgs[name]!);
      expect(result.isError).toBe(true);
      expect(textOf(result)).toBe('Hunt API at http://hunt.example:4318 did not answer within 50 ms');
    }
  });
});

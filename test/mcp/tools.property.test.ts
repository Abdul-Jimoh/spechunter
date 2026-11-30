// Feature: bugfix-and-mcp, Property 23: Read tool results mirror the API inside untrustedTelemetry
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import * as fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHuntApiClient } from '../../src/api/client.js';
import { handleApiRequest, type ApiDeps } from '../../src/api/handler.js';
import { findSpechunterRoot } from '../../src/bugfix/write-files.js';
import { createSpecHunterMcpServer, UNTRUSTED_LINE } from '../../src/mcp/tools.js';
import {
  CRITERION_POOL,
  INJECTION_MARKER_PATTERN,
  SPEC_NAME_POOL,
  seedPlanArb,
  seedStore,
} from '../api/arbitraries.js';

/** **Validates: Requirements 15.2, 15.3, 15.4, 15.5, 15.10, 9.4** */

const TOKEN = 'mcp-tool-model-property-token';
const BASE = new URL('http://hunt.example:4318');
// Pages are followed until the end; this bounds a run if a cursor never ran out.
const MAX_PAGES = 60;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Body = { [key: string]: Json };
type ToolResult = { isError?: boolean; content: { type: string; text?: string }[] };

interface ApiCall {
  url: URL;
  status: number;
  body: string;
}

// One server and client for every run; each run points the fetch at its own seeded store.
let current: ApiDeps | undefined;
const calls: ApiCall[] = [];
let client: Client;

beforeAll(async () => {
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    if (current === undefined) throw new Error('no seeded store');
    const url = new URL(String(input));
    const authorization = new Headers(init?.headers).get('authorization');
    const answer = handleApiRequest(
      { method: 'GET', url: url.pathname + url.search, ...(authorization !== null && { authorization }) },
      current,
    );
    calls.push({ url, status: answer.status, body: answer.body });
    return new Response(answer.body, { status: answer.status, headers: answer.headers });
  }) as typeof fetch;
  const server = createSpecHunterMcpServer({
    client: createHuntApiClient({ baseUrl: BASE, token: TOKEN, fetch: fetchImpl }),
    bugfix: { bugfixDir: '/nonexistent/bugfix-specs', spechunterRoot: findSpechunterRoot() },
    log: { info: () => {}, error: () => {} },
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  client = new Client({ name: 'tool-model-property', version: '1.0.0' });
  await client.connect(clientSide);
});

afterAll(async () => {
  await client.close();
});

/** Calls a read tool and returns its JSON, the raw JSON text and the one Hunt_API exchange it made. */
async function readTool(name: string, args: Record<string, Json>): Promise<{ json: Body; text: string; api: ApiCall }> {
  calls.length = 0;
  const result = (await client.callTool({ name, arguments: args })) as ToolResult;
  expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
  expect(result.content).toHaveLength(1);
  expect(result.content[0]!.type).toBe('text');
  const full = result.content[0]!.text!;
  const newline = full.indexOf('\n');
  expect(newline).toBeGreaterThan(0);
  expect(full.slice(0, newline)).toBe(UNTRUSTED_LINE);
  const text = full.slice(newline + 1);
  expect(calls).toHaveLength(1);
  const api = calls[0]!;
  expect(api.status).toBe(200);
  return { json: JSON.parse(text) as Body, text, api };
}

/** The query the tool sent, as sorted entries, against the inputs it was given. */
function expectQuery(url: URL, path: string, inputs: Record<string, Json>): void {
  expect(url.pathname).toBe(path);
  const sent = [...url.searchParams.entries()].sort();
  const given = Object.entries(inputs).map(([k, v]) => [k, String(v)]).sort();
  expect(sent).toEqual(given);
}

/** Every string and key outside `untrustedTelemetry` subtrees. */
function* outsideTelemetry(value: Json): Generator<string> {
  if (typeof value === 'string') yield value;
  else if (Array.isArray(value)) for (const item of value) yield* outsideTelemetry(item);
  else if (value !== null && typeof value === 'object') {
    for (const [key, member] of Object.entries(value)) {
      if (key === 'untrustedTelemetry') continue;
      yield key;
      yield* outsideTelemetry(member);
    }
  }
}

// Results that carried a marker under untrustedTelemetry, so the property cannot pass vacuously.
let markedResults = 0;

function expectContained(json: Body, text: string): void {
  if (INJECTION_MARKER_PATTERN.test(text)) markedResults++;
  for (const s of outsideTelemetry(json)) expect(s).not.toMatch(INJECTION_MARKER_PATTERN);
  // Evidence_Literal JSON: printable ASCII only, with no backtick, <, > or &.
  expect(text).toMatch(/^[\x20-\x7e]*$/);
  expect(text).not.toMatch(/[`<>&]/);
}

function withCursor(view: Body, api: Body): Body {
  return api['nextCursor'] === undefined ? view : { ...view, nextCursor: api['nextCursor'] };
}

function expectedChecks(api: Body): Body {
  const items = api['items'] as Body[];
  return withCursor({ items: items.map((item) => ({ ...item, untrustedTelemetry: {} })) }, api);
}

function expectedViolations(api: Body): Body {
  const items = api['items'] as Body[];
  return withCursor(
    { items: items.map(({ reason, ...rest }) => ({ ...rest, untrustedTelemetry: { reason: reason! } })) },
    api,
  );
}

function expectedDetail(api: Body): Body {
  const { reason, ...violation } = api['violation'] as Body;
  return {
    violation,
    check: api['check']!,
    evidenceSpanTotal: api['evidenceSpanTotal']!,
    untrustedTelemetry: {
      reason: reason!,
      evidenceTraceIds: api['evidenceTraceIds']!,
      evidenceSpans: api['evidenceSpans']!,
      missingSpanKeys: api['missingSpanKeys']!,
    },
  };
}

function expectedTrace(api: Body): Body {
  const items = api['items'] as Json[];
  return withCursor({ traceId: api['traceId']!, items: items.map((span) => ({ untrustedTelemetry: span })) }, api);
}

/** Follows a read tool's pages to the end, checking each against the API body it came from. */
async function pages(
  name: string,
  path: string,
  inputs: Record<string, Json>,
  expected: (api: Body) => Body,
): Promise<void> {
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const args = cursor === undefined ? inputs : { ...inputs, cursor };
    const { json, text, api } = await readTool(name, args);
    const { traceId: _traceId, ...query } = args;
    expectQuery(api.url, path, query);
    const apiBody = JSON.parse(api.body) as Body;
    expect(json).toEqual(expected(apiBody));
    expectContained(json, text);
    cursor = apiBody['nextCursor'] as string | undefined;
    if (cursor === undefined) return;
  }
  throw new Error(`${name} still had a nextCursor after ${MAX_PAGES} pages`);
}

const optional = <T>(arb: fc.Arbitrary<T>) => fc.option(arb, { nil: undefined });

const checksInputArb = fc.record(
  {
    spec: optional(fc.constantFrom(...SPEC_NAME_POOL)),
    criterion: optional(fc.constantFrom(...CRITERION_POOL)),
    limit: optional(fc.integer({ min: 1, max: 4 })),
  },
  { noNullPrototype: true },
);

const violationsInputArb = fc.record(
  {
    status: optional(fc.constantFrom('open' as const, 'closed' as const, 'all' as const)),
    since: optional(fc.oneof(fc.constant(0), fc.integer({ min: 1_700_000_000_000, max: 1_700_000_200_000 }))),
    spec: optional(fc.constantFrom(...SPEC_NAME_POOL)),
    criterion: optional(fc.constantFrom(...CRITERION_POOL)),
    limit: optional(fc.integer({ min: 1, max: 4 })),
  },
  { noNullPrototype: true },
);

const traceLimitArb = optional(fc.integer({ min: 1, max: 8 }));

function definedOnly(input: Record<string, Json | undefined>): Record<string, Json> {
  return Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) as Record<string, Json>;
}

describe('Property 23: read tool results mirror the API inside untrustedTelemetry', () => {
  it('holds for every read tool over seeded stores with Adversarial Telemetry', async () => {
    await fc.assert(
      fc.asyncProperty(
        seedPlanArb({ adversarial: true }),
        checksInputArb,
        violationsInputArb,
        traceLimitArb,
        async (plan, checksInput, violationsInput, traceLimit) => {
          const seeded = seedStore(plan);
          current = {
            reader: seeded.store.reader,
            heldChecks: () => seeded.heldChecks,
            apiToken: TOKEN,
            cwd: '/abs/repo',
            log: { info: () => {}, error: () => {} },
          };
          try {
            await pages('list_checks', '/api/v1/checks', definedOnly(checksInput), expectedChecks);
            await pages('list_violations', '/api/v1/violations', definedOnly(violationsInput), expectedViolations);

            for (const violation of seeded.violations()) {
              const { json, text, api } = await readTool('get_violation', { id: violation.id });
              expectQuery(api.url, `/api/v1/violations/${violation.id}`, {});
              expect(json).toEqual(expectedDetail(JSON.parse(api.body) as Body));
              expectContained(json, text);
            }

            const traceIds = [...new Set(plan.spans.map((s) => s.traceId))];
            for (const traceId of traceIds) {
              const inputs = definedOnly({ traceId, limit: traceLimit });
              await pages('get_trace', `/api/v1/traces/${traceId}`, inputs, expectedTrace);
            }
          } finally {
            current = undefined;
            seeded.store.close();
          }
        },
      ),
      { numRuns: 100 },
    );
    expect(markedResults).toBeGreaterThan(0);
  }, 120_000);
});

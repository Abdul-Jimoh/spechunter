import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import fc from 'fast-check';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHuntApiClient } from '../../src/api/client.js';
import { findSpechunterRoot } from '../../src/bugfix/write-files.js';
import { createSpecHunterMcpServer, type ToolName } from '../../src/mcp/tools.js';

// Feature: bugfix-and-mcp, Property 24: Invalid tool inputs are rejected before any request
// **Validates: Requirements 15.8**

const NUM_RUNS = 150;

/** Marks a field to leave out of the arguments, for required fields. */
const MISSING = Symbol('missing');

interface InvalidCase {
  tool: ToolName;
  args: Record<string, unknown>;
  /** The one field that fails the schema; every other field given is valid. */
  field: string;
}

type ToolResult = { isError?: boolean; content: { type: string; text?: string }[] };

// The schemas are not strict, so unknown keys are accepted and are not generated here.

const nonNumber = fc.oneof(
  fc.string(),
  fc.boolean(),
  fc.constant(null),
  fc.array(fc.integer(), { maxLength: 3 }),
  fc.dictionary(fc.string({ maxLength: 5 }), fc.integer(), { maxKeys: 2 }),
);
const nonString = fc.oneof(
  fc.integer(),
  fc.double({ noNaN: true, noDefaultInfinity: true }),
  fc.boolean(),
  fc.constant(null),
  fc.array(fc.string({ maxLength: 5 }), { maxLength: 3 }),
  fc.dictionary(fc.string({ maxLength: 5 }), fc.string({ maxLength: 5 }), { maxKeys: 2 }),
);
const nonBoolean = fc.oneof(fc.integer(), fc.string(), fc.constant(null), fc.array(fc.boolean(), { maxLength: 2 }));
const nonInteger = fc.double({ noNaN: true, noDefaultInfinity: true }).filter((x) => !Number.isInteger(x));

function badInt(min: number, max?: number): fc.Arbitrary<unknown> {
  const options: fc.Arbitrary<unknown>[] = [nonInteger, nonNumber, fc.integer({ min: min - 1_000_000, max: min - 1 })];
  if (max !== undefined) options.push(fc.integer({ min: max + 1 }));
  return fc.oneof(...options);
}

const CRITERION = /^\d+(\.\d+)*$/;
const TRACE_ID = /^[0-9a-f]{32}$/;
const STATUSES = ['open', 'closed', 'all'];

const bad = {
  spec: fc.oneof(fc.constant(''), fc.string({ minLength: 201, maxLength: 260 }), nonString),
  criterion: fc.oneof(fc.string().filter((s) => !CRITERION.test(s)), nonString),
  cursor: fc.oneof(fc.string({ minLength: 2049, maxLength: 2100 }), nonString),
  status: fc.oneof(fc.string().filter((s) => !STATUSES.includes(s)), nonString),
  since: badInt(0),
  checksLimit: badInt(1, 200),
  traceLimit: badInt(1, 500),
  id: fc.oneof(badInt(1), fc.constant(MISSING)),
  traceId: fc.oneof(
    fc.string().filter((s) => !TRACE_ID.test(s)),
    fc.stringMatching(/^[0-9a-f]{32}$/).map((s) => s.toUpperCase()).filter((s) => !TRACE_ID.test(s)),
    nonString,
    fc.constant(MISSING),
  ),
  overwrite: nonBoolean,
};

const good = {
  spec: fc.string({ minLength: 1, maxLength: 20 }),
  criterion: fc.array(fc.nat(99), { minLength: 1, maxLength: 3 }).map((parts) => parts.join('.')),
  cursor: fc.string({ maxLength: 40 }),
  status: fc.constantFrom(...STATUSES),
  since: fc.nat(),
  checksLimit: fc.integer({ min: 1, max: 200 }),
  traceLimit: fc.integer({ min: 1, max: 500 }),
  id: fc.integer({ min: 1, max: 2 ** 31 - 1 }),
  traceId: fc.stringMatching(/^[0-9a-f]{32}$/),
  overwrite: fc.boolean(),
};

type Key = keyof typeof good;

interface ToolShape {
  tool: ToolName;
  /** Argument name to generator key. */
  required: Record<string, Key>;
  optional: Record<string, Key>;
}

const SHAPES: ToolShape[] = [
  {
    tool: 'list_checks',
    required: {},
    optional: { spec: 'spec', criterion: 'criterion', limit: 'checksLimit', cursor: 'cursor' },
  },
  {
    tool: 'list_violations',
    required: {},
    optional: {
      status: 'status',
      since: 'since',
      spec: 'spec',
      criterion: 'criterion',
      limit: 'checksLimit',
      cursor: 'cursor',
    },
  },
  { tool: 'get_violation', required: { id: 'id' }, optional: {} },
  { tool: 'get_trace', required: { traceId: 'traceId' }, optional: { limit: 'traceLimit', cursor: 'cursor' } },
  { tool: 'write_bugfix_spec', required: { violationId: 'id' }, optional: { overwrite: 'overwrite' } },
];

function validArgs(shape: ToolShape): fc.Arbitrary<Record<string, unknown>> {
  const all = { ...shape.required, ...shape.optional };
  const model = Object.fromEntries(Object.entries(all).map(([name, key]) => [name, good[key]]));
  return fc.record(model, { requiredKeys: Object.keys(shape.required) }) as fc.Arbitrary<Record<string, unknown>>;
}

function invalidCase(shape: ToolShape): fc.Arbitrary<InvalidCase> {
  const all = { ...shape.required, ...shape.optional };
  return fc
    .tuple(fc.constantFrom(...Object.keys(all)), validArgs(shape))
    .chain(([field, args]) =>
      bad[all[field]!].map((value): InvalidCase => {
        const broken = { ...args };
        if (value === MISSING) delete broken[field];
        else broken[field] = value;
        return { tool: shape.tool, args: broken, field };
      }),
    );
}

const anyInvalidCase = fc.oneof(...SHAPES.map(invalidCase));
const anyValidCall = fc.oneof(...SHAPES.map((s) => validArgs(s).map((args) => ({ tool: s.tool, args }))));

/** The SDK says `tool: field: ...`; the handler check says `invalid input field: ...`. */
function namesField(text: string, field: string): boolean {
  return new RegExp(`(?:^|[\\s,])${field}: `).test(text);
}

let client: Client;
let tempRoot: string;
let bugfixDir: string;
const fetchCalls: string[] = [];

beforeAll(async () => {
  tempRoot = realpathSync(mkdtempSync(join(tmpdir(), 'spechunter-mcp-inputs-')));
  bugfixDir = join(tempRoot, 'bugfix-specs');
  const recordingFetch = (async (input: string | URL | Request) => {
    fetchCalls.push(String(input));
    return new Response(JSON.stringify({ error: 'not found' }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  const server = createSpecHunterMcpServer({
    client: createHuntApiClient({ baseUrl: new URL('http://hunt.example:4318'), token: 'inputs-token', fetch: recordingFetch }),
    bugfix: { bugfixDir, spechunterRoot: findSpechunterRoot() },
    log: { info: () => {}, error: () => {} },
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  client = new Client({ name: 'inputs-property', version: '1.0.0' });
  await client.connect(clientSide);
});

afterAll(async () => {
  await client.close();
  rmSync(tempRoot, { recursive: true, force: true });
});

beforeEach(() => {
  fetchCalls.length = 0;
});

describe('Property 24: invalid tool inputs are rejected before any request', () => {
  it('answers each invalid input with an error result naming it, with no fetch and no file', async () => {
    await fc.assert(
      fc.asyncProperty(anyInvalidCase, async ({ tool, args, field }) => {
        fetchCalls.length = 0;
        const result = (await client.callTool({ name: tool, arguments: args })) as ToolResult;
        expect(result.isError).toBe(true);
        const text = result.content.map((c) => c.text ?? '').join('\n');
        expect(namesField(text, field), text).toBe(true);
        expect(fetchCalls).toEqual([]);
        expect(existsSync(bugfixDir)).toBe(false);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('control: valid inputs do reach fetch', async () => {
    await fc.assert(
      fc.asyncProperty(anyValidCall, async ({ tool, args }) => {
        fetchCalls.length = 0;
        await client.callTool({ name: tool, arguments: args });
        expect(fetchCalls.length).toBeGreaterThan(0);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});

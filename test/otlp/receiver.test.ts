import { createServer, request, type IncomingHttpHeaders, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import type { TraceSpan } from '../../src/evaluator/types.js';
import type { DecodedExport } from '../../src/otlp/decoded.js';
import { encodeSpans, hexToBytes } from '../../src/otlp/encoder.js';
import { encodeJsonExport } from '../../src/otlp/json.js';
import { decodeProtobufResponse, decodeProtobufStatus } from '../../src/otlp/protobuf.js';
import { DEFAULT_MAX_BODY_SIZE, createReceiver, type ReceiverOptions } from '../../src/otlp/receiver.js';
import { openHuntStore, type HuntStore } from '../../src/store/store.js';
import { createApiListener, createHuntListener } from '../../src/api/http.js';
import { createSiteListener } from '../../src/site/listener.js';

const JSON_TYPE = 'application/json';
const PROTOBUF_TYPE = 'application/x-protobuf';
const TOKEN = 's3cret-ingest-token';

const spans: TraceSpan[] = [
  {
    traceId: '5b8efff798038103d269b633813fc60c',
    spanId: 'eee19b7ec3c1b174',
    spanName: 'POST /checkout',
    startTime: 1_700_000_000_000,
    endTime: 1_700_000_000_250,
    status: 'OK',
    attributes: { 'http.status_code': 200, 'shop.region': 'eu' },
  },
  {
    traceId: '5b8efff798038103d269b633813fc60c',
    spanId: 'eee19b7ec3c1b175',
    parentSpanId: 'eee19b7ec3c1b174',
    spanName: 'charge card',
    startTime: 1_700_000_000_010,
    endTime: 1_700_000_000_200,
    status: 'ERROR',
    attributes: { retry: false },
  },
];

interface Harness {
  url: string;
  stored: TraceSpan[][];
  onStoredCalls: { names: ReadonlySet<string>; responseEnded: boolean }[];
  logs: string[];
}

let server: Server | undefined;

afterEach(async () => {
  if (server === undefined) return;
  const s = server;
  server = undefined;
  s.closeAllConnections();
  await new Promise<void>((resolve) => s.close(() => resolve()));
});

async function start(options: Partial<ReceiverOptions> = {}): Promise<Harness> {
  const stored: TraceSpan[][] = [];
  const onStoredCalls: Harness['onStoredCalls'] = [];
  const logs: string[] = [];
  let lastResponse: ServerResponse | undefined;
  const listener = createReceiver({
    store: { insertSpans: (batch) => stored.push(batch) },
    onStored: (names) => onStoredCalls.push({ names, responseEnded: lastResponse?.writableEnded ?? false }),
    log: { info: (m) => logs.push(m), error: (m) => logs.push(m) },
    ...options,
  });
  server = createServer((req, res) => {
    lastResponse = res;
    listener(req, res);
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, stored, onStoredCalls, logs };
}

const API_TOKEN = 's3cret-api-token';
let huntStore: HuntStore | undefined;

afterEach(() => {
  huntStore?.close();
  huntStore = undefined;
});

/** The receiver behind the shared-port dispatcher, as startHuntServer mounts it; `site` mounts the Site part. */
async function startHunt(site?: { assetsDir: string }): Promise<string> {
  const quiet = { info: () => {}, error: () => {} };
  huntStore = openHuntStore(':memory:');
  const listener = createHuntListener({
    receiver: createReceiver({ store: huntStore, onStored: () => {}, log: quiet }),
    api: createApiListener({ reader: huntStore.reader, heldChecks: () => [], apiToken: API_TOKEN, cwd: '/', log: quiet }),
    ...(site !== undefined && { site: createSiteListener({ assetsDir: site.assetsDir, log: quiet }) }),
  });
  server = createServer(listener);
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

function post(h: Harness, body: string | Uint8Array, headers: Record<string, string>): Promise<Response> {
  return fetch(`${h.url}/v1/traces`, { method: 'POST', body, headers });
}

async function jsonStatus(res: Response): Promise<{ code: number; message: string }> {
  expect(res.headers.get('content-type')).toBe(JSON_TYPE);
  return (await res.json()) as { code: number; message: string };
}

async function protobufStatus(res: Response): Promise<{ code: number; message: string }> {
  expect(res.headers.get('content-type')).toBe(PROTOBUF_TYPE);
  return decodeProtobufStatus(new Uint8Array(await res.arrayBuffer()));
}

/** Waits for the receiver's setImmediate callbacks to run. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

/** A valid JSON export padded with trailing whitespace to exactly `size` bytes. */
function paddedJson(size: number): string {
  const json = encodeSpans(spans, 'json') as string;
  return json + ' '.repeat(size - Buffer.byteLength(json));
}

/** Raw node:http request, for bodies the server stops reading. */
function rawPost(
  h: Harness,
  headers: Record<string, string | number>,
  write: (req: ReturnType<typeof request>) => void,
): Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = request(`${h.url}/v1/traces`, { method: 'POST', headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) });
        req.destroy();
      });
      res.on('error', reject);
    });
    // The server closes the connection after a 413; a reset after the response is expected.
    req.on('error', () => undefined);
    write(req);
  });
}

describe('OTLP_Receiver: accepted requests', () => {
  it('stores JSON spans and answers 200 with an empty JSON response (1.1, 1.3)', async () => {
    const h = await start();
    const res = await post(h, encodeSpans(spans, 'json'), { 'content-type': JSON_TYPE });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe(JSON_TYPE);
    expect(await res.json()).toEqual({});
    expect(h.stored).toEqual([spans]);
  });

  it('stores protobuf spans and answers 200 with a protobuf response (1.2, 1.3)', async () => {
    const h = await start();
    const res = await post(h, encodeSpans(spans, 'protobuf'), { 'content-type': PROTOBUF_TYPE });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe(PROTOBUF_TYPE);
    expect(decodeProtobufResponse(new Uint8Array(await res.arrayBuffer()))).toEqual({});
    expect(h.stored).toEqual([spans]);
  });

  it('decompresses gzip bodies (1.5)', async () => {
    const h = await start();
    const body = gzipSync(encodeSpans(spans, 'protobuf'));
    const res = await post(h, body, { 'content-type': PROTOBUF_TYPE, 'content-encoding': 'gzip' });
    expect(res.status).toBe(200);
    expect(h.stored).toEqual([spans]);
  });

  it('accepts a mixed-case media type with a charset parameter (1.6)', async () => {
    const h = await start();
    const res = await post(h, encodeSpans(spans, 'json'), { 'content-type': 'Application/JSON; charset=utf-8' });
    expect(res.status).toBe(200);
    expect(h.stored).toEqual([spans]);
  });

  it('reports rejected spans as partial success and stores the valid ones (1.4)', async () => {
    const h = await start();
    const good = encodeSpans([spans[0]!], 'json') as string;
    const req = JSON.parse(good) as { resourceSpans: { scopeSpans: { spans: unknown[] }[] }[] };
    const bad: DecodedExport = {
      resourceSpans: [
        {
          resourceAttributes: [],
          scopeSpans: [
            {
              spans: [
                {
                  traceId: hexToBytes(spans[1]!.traceId),
                  spanId: new Uint8Array(0),
                  parentSpanId: new Uint8Array(0),
                  name: 'bad',
                  startTimeUnixNano: 1n,
                  endTimeUnixNano: 2n,
                  attributes: [],
                },
              ],
            },
          ],
        },
      ],
    };
    const badJson = JSON.parse(encodeJsonExport(bad)) as typeof req;
    req.resourceSpans[0]!.scopeSpans[0]!.spans.unshift(badJson.resourceSpans[0]!.scopeSpans[0]!.spans[0]);

    const res = await post(h, JSON.stringify(req), { 'content-type': JSON_TYPE });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { partialSuccess: { rejectedSpans: string; errorMessage: string } };
    expect(body.partialSuccess.rejectedSpans).toBe('1');
    expect(body.partialSuccess.errorMessage).toContain('resourceSpans[0].scopeSpans[0].spans[0]');
    expect(body.partialSuccess.errorMessage).toContain('span id');
    expect(h.stored).toEqual([[spans[0]]]);
  });

  it('calls onStored with the span names only after the response has ended (1.7)', async () => {
    const h = await start();
    const res = await post(h, encodeSpans(spans, 'json'), { 'content-type': JSON_TYPE });
    expect(res.status).toBe(200);
    await res.arrayBuffer();
    await settle();
    expect(h.onStoredCalls).toHaveLength(1);
    expect(h.onStoredCalls[0]!.responseEnded).toBe(true);
    expect([...h.onStoredCalls[0]!.names].sort()).toEqual(['POST /checkout', 'charge card']);
  });
});

describe('OTLP_Receiver: rejected requests', () => {
  it('answers 400 for bad JSON with a JSON google.rpc.Status and stores nothing (2.4, 2.8)', async () => {
    const h = await start();
    const res = await post(h, '{"resourceSpans": ', { 'content-type': JSON_TYPE });
    expect(res.status).toBe(400);
    const status = await jsonStatus(res);
    expect(status.code).toBe(3);
    expect(status.message).toContain('cannot decode');
    await settle();
    expect(h.stored).toEqual([]);
    expect(h.onStoredCalls).toEqual([]);
  });

  it('answers 400 for bad protobuf with a protobuf google.rpc.Status and stores nothing (2.4, 2.8)', async () => {
    const h = await start();
    const res = await post(h, Uint8Array.of(0x0a, 0x05, 0x01), { 'content-type': PROTOBUF_TYPE });
    expect(res.status).toBe(400);
    const status = await protobufStatus(res);
    expect(status.code).toBe(3);
    expect(status.message).toContain('cannot decode');
    expect(h.stored).toEqual([]);
  });

  it('answers 400 for a body that is not gzip and stores nothing (2.4)', async () => {
    const h = await start();
    const res = await post(h, 'not gzip at all', { 'content-type': JSON_TYPE, 'content-encoding': 'gzip' });
    expect(res.status).toBe(400);
    expect((await jsonStatus(res)).message).toContain('gzip');
    expect(h.stored).toEqual([]);
  });

  it('answers 401 without the token and stores nothing, and 200 with it (2.9)', async () => {
    const h = await start({ ingestToken: TOKEN });
    const body = encodeSpans(spans, 'json');
    const missing = await post(h, body, { 'content-type': JSON_TYPE });
    expect(missing.status).toBe(401);
    const wrong = await post(h, body, { 'content-type': JSON_TYPE, authorization: `Bearer ${TOKEN}x` });
    expect(wrong.status).toBe(401);
    expect(h.stored).toEqual([]);

    const ok = await post(h, body, { 'content-type': JSON_TYPE, authorization: `Bearer ${TOKEN}` });
    expect(ok.status).toBe(200);
    expect(h.stored).toEqual([spans]);
  });

  it('never logs the token (2.9)', async () => {
    const h = await start({ ingestToken: TOKEN });
    const body = encodeSpans(spans, 'json');
    await post(h, body, { 'content-type': JSON_TYPE, authorization: `Bearer ${TOKEN}-wrong` });
    await post(h, body, { 'content-type': 'text/plain', authorization: `Bearer ${TOKEN}` });
    await post(h, body, { 'content-type': JSON_TYPE, authorization: `Bearer ${TOKEN}` });
    expect(h.logs.length).toBeGreaterThan(0);
    for (const line of h.logs) {
      expect(line).not.toContain(TOKEN);
      expect(line.toLowerCase()).not.toContain('bearer');
    }
  });

  it('answers 404 for another path (2.6, as amended by bugfix-and-mcp 4.2)', async () => {
    const url = await startHunt();
    const res = await fetch(`${url}/v1/metrics`, { method: 'POST', body: '{}', headers: { 'content-type': JSON_TYPE } });
    expect(res.status).toBe(404);
  });

  it('does not answer 404 for GET /api/v1/checks (2.6, as amended by bugfix-and-mcp 4.2)', async () => {
    const url = await startHunt();
    const res = await fetch(`${url}/api/v1/checks`, { headers: { authorization: `Bearer ${API_TOKEN}` } });
    expect(res.status).not.toBe(404);
    expect(res.status).toBe(200);
  });

  it('still answers 404 for another path and serves traces and the API with the Site mounted (2.6, as amended by interface 1.1, 1.4)', async () => {
    const url = await startHunt({ assetsDir: '/nonexistent/spechunter-site-assets' });
    const metrics = await fetch(`${url}/v1/metrics`, { method: 'POST', body: '{}', headers: { 'content-type': JSON_TYPE } });
    expect(metrics.status).toBe(404);
    const traces = await fetch(`${url}/v1/traces`, { method: 'POST', body: encodeSpans(spans, 'json'), headers: { 'content-type': JSON_TYPE } });
    expect(traces.status).toBe(200);
    const api = await fetch(`${url}/api/v1/checks`, { headers: { authorization: `Bearer ${API_TOKEN}` } });
    expect(api.status).toBe(200);
    expect((await fetch(`${url}/lab`)).status).toBe(503);
  });

  it('answers 405 with Allow: POST for another method (2.5)', async () => {
    const h = await start();
    const res = await fetch(`${h.url}/v1/traces`);
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('POST');
  });

  it('answers 415 for an unsupported content type with a JSON status (2.1, 2.8)', async () => {
    const h = await start();
    const res = await post(h, encodeSpans(spans, 'json'), { 'content-type': 'text/plain' });
    expect(res.status).toBe(415);
    const status = await jsonStatus(res);
    expect(status.code).toBe(3);
    expect(status.message).toContain('text/plain');
    expect(h.stored).toEqual([]);
  });

  it('answers 415 for an unsupported content encoding with a protobuf status (2.2, 2.8)', async () => {
    const h = await start();
    const res = await post(h, encodeSpans(spans, 'protobuf'), {
      'content-type': PROTOBUF_TYPE,
      'content-encoding': 'br',
    });
    expect(res.status).toBe(415);
    const status = await protobufStatus(res);
    expect(status.code).toBe(3);
    expect(status.message).toContain('br');
    expect(h.stored).toEqual([]);
  });

  it('answers 503 with Retry-After when the store throws (2.7)', async () => {
    const h = await start({
      store: {
        insertSpans: () => {
          throw new Error('database is locked');
        },
      },
    });
    const res = await post(h, encodeSpans(spans, 'json'), { 'content-type': JSON_TYPE });
    expect(res.status).toBe(503);
    expect(res.headers.get('retry-after')).toBe('1');
    await settle();
    expect(h.onStoredCalls).toEqual([]);
  });
});

describe('OTLP_Receiver: body size limits (2.3)', () => {
  it('accepts a body of exactly Max_Body_Size', async () => {
    const h = await start();
    const res = await post(h, paddedJson(DEFAULT_MAX_BODY_SIZE), { 'content-type': JSON_TYPE });
    expect(res.status).toBe(200);
    expect(h.stored).toEqual([spans]);
  });

  it('answers 413 on a Content-Length over Max_Body_Size without reading the body', async () => {
    const h = await start();
    // Headers only: the server must answer from Content-Length alone.
    const res = await rawPost(h, { 'content-type': JSON_TYPE, 'content-length': DEFAULT_MAX_BODY_SIZE + 1 }, (req) =>
      req.flushHeaders(),
    );
    expect(res.status).toBe(413);
    expect(res.headers.connection).toBe('close');
    const status = JSON.parse(res.body.toString('utf8')) as { code: number; message: string };
    expect(status.code).toBe(8);
    expect(h.stored).toEqual([]);
  });

  it('answers 413 when a chunked body streams past Max_Body_Size', async () => {
    const h = await start({ maxBodySize: 100 });
    const res = await rawPost(h, { 'content-type': PROTOBUF_TYPE, 'transfer-encoding': 'chunked' }, (req) => {
      req.write(Buffer.alloc(101));
    });
    expect(res.status).toBe(413);
    expect(res.headers.connection).toBe('close');
    expect(decodeProtobufStatus(new Uint8Array(res.body)).code).toBe(8);
    expect(h.stored).toEqual([]);
  });

  it('answers 413 when the body is over Max_Body_Size after gunzip', async () => {
    const h = await start();
    const body = gzipSync(paddedJson(DEFAULT_MAX_BODY_SIZE + 1));
    expect(body.length).toBeLessThan(DEFAULT_MAX_BODY_SIZE);
    const res = await post(h, body, { 'content-type': JSON_TYPE, 'content-encoding': 'gzip' });
    expect(res.status).toBe(413);
    const status = await jsonStatus(res);
    expect(status.code).toBe(8);
    expect(status.message).toContain('decompressed');
    expect(h.stored).toEqual([]);
  });

  it('accepts a gzip body that decompresses to exactly Max_Body_Size', async () => {
    const h = await start();
    const body = gzipSync(paddedJson(DEFAULT_MAX_BODY_SIZE));
    const res = await post(h, body, { 'content-type': JSON_TYPE, 'content-encoding': 'gzip' });
    expect(res.status).toBe(200);
    expect(h.stored).toEqual([spans]);
  });
});

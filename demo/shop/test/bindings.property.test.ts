// Feature: demo-shop, Property 6: Every binding has a span (binding contract)
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { SpanStatusCode } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, type ReadableSpan } from '@opentelemetry/sdk-trace';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadBindings } from '../../../src/checks/bindings.js';
import type { BindingFile } from '../../../src/checks/types.js';
import { matchesBinding } from '../../../src/evaluator/reference.js';
import type { TraceSpan } from '../../../src/evaluator/types.js';
import { createAdminHandler } from '../src/admin.js';
import { createCatalog } from '../src/catalog.js';
import { openShopDatabase, type ShopDatabase } from '../src/db.js';
import { createEmailSimulator } from '../src/email.js';
import { openFaultStore } from '../src/faults.js';
import type { Logger } from '../src/logger.js';
import { createPaymentSimulator, DECLINING_TEST_CARDS } from '../src/payment.js';
import { createShopServer } from '../src/server.js';
import { startTelemetry, type Telemetry } from '../src/telemetry.js';

const SEED = fileURLToPath(new URL('../data/catalog.json', import.meta.url));
const BINDINGS = fileURLToPath(new URL('../bindings.json', import.meta.url));

const loaded = loadBindings(readFileSync(BINDINGS, 'utf8'));
if ('type' in loaded) throw new Error(`bindings.json: ${loaded.message}`);
const bindings: BindingFile = loaded;

const exporter = new InMemorySpanExporter();
let telemetry: Telemetry;
let server: Server;
let db: ShopDatabase;
let base: string;
let products: { id: string; name: string }[];

const hrToMillis = ([s, ns]: readonly [number, number]) => s * 1000 + ns / 1e6;

// Mirrors the OTLP mapper: resource attributes first, then span attributes, scalars only.
function toTraceSpan(span: ReadableSpan): TraceSpan {
  const attributes: Record<string, string | number | boolean> = {};
  for (const source of [span.resource.attributes, span.attributes]) {
    for (const [key, value] of Object.entries(source)) {
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        attributes[key] = value;
      }
    }
  }
  const mapped: TraceSpan = {
    spanId: span.spanContext().spanId,
    traceId: span.spanContext().traceId,
    spanName: span.name,
    startTime: hrToMillis(span.startTime),
    endTime: hrToMillis(span.endTime),
    attributes,
    status:
      span.status.code === SpanStatusCode.ERROR ? 'ERROR' : span.status.code === SpanStatusCode.OK ? 'OK' : 'UNSET',
  };
  const parent = span.parentSpanContext?.spanId;
  if (parent !== undefined) mapped.parentSpanId = parent;
  return mapped;
}

async function waitFor(probe: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!probe()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for spans');
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

// One provider per file: the catalog's module-level tracer binds to the first provider it sees.
beforeAll(async () => {
  telemetry = startTelemetry({ spanProcessor: new SimpleSpanProcessor({ exporter }) });
  db = openShopDatabase(':memory:', SEED);
  const faults = openFaultStore(db);
  const logger: Logger = { info: () => {}, error: () => {} };
  const noDelay = async () => {};
  server = createShopServer({
    db,
    catalog: createCatalog(db, faults, noDelay),
    payment: createPaymentSimulator({ faults, sleep: noDelay }),
    email: createEmailSimulator({ faults, logger, sleep: noDelay }),
    admin: createAdminHandler({ faults, token: undefined, logger }),
    logger,
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  products = db.prepare('SELECT id, name FROM products ORDER BY id').all() as { id: string; name: string }[];
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  db.close();
  await telemetry.shutdown();
});

const declining = new Set<string>(DECLINING_TEST_CARDS);
const approvedCard = fc
  .integer({ min: 12, max: 19 })
  .chain((length) => fc.array(fc.integer({ min: 0, max: 9 }), { minLength: length, maxLength: length }))
  .map((digits) => digits.join(''))
  .filter((digits) => !declining.has(digits))
  .chain((digits) =>
    fc.boolean().map((grouped) => (grouped ? (digits.match(/.{1,4}/g) ?? []).join(' ') : digits)),
  );

describe('binding contract', () => {
  /** **Validates: Requirements 5.2, 5.4, 5.6, 5.11** */
  it('every binding in bindings.json matches a span from one page view, search and checkout', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.nat(),
        fc.nat(),
        approvedCard,
        async (productPick, wordPick, cardNumber) => {
          const product = products[productPick % products.length]!;
          const words = product.name.split(' ');
          const term = words[wordPick % words.length]!;
          exporter.reset();

          expect((await fetch(`${base}/products/${encodeURIComponent(product.id)}`)).status).toBe(200);
          expect((await fetch(`${base}/search?q=${encodeURIComponent(term)}`)).status).toBe(200);
          const res = await fetch(`${base}/checkout`, {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ productId: product.id, cardNumber }).toString(),
            redirect: 'manual',
          });
          expect(res.status).toBe(303);
          const orderId = (res.headers.get('location') ?? '').split('/').pop();

          await waitFor(() =>
            exporter
              .getFinishedSpans()
              .some((s) => s.name === 'email.send' && s.attributes['order.id'] === orderId),
          );
          const recorded = exporter.getFinishedSpans().map(toTraceSpan);

          for (const [phrase, binding] of Object.entries(bindings.bindings)) {
            const matched = recorded.some((span) => matchesBinding(span, binding));
            expect(matched, `binding "${phrase}" (${binding.spanName}) has no span`).toBe(true);
            if (binding.correlationAttribute !== undefined) {
              const correlated = recorded.some(
                (span) =>
                  matchesBinding(span, binding) && span.attributes[binding.correlationAttribute!] === orderId,
              );
              expect(correlated, `binding "${phrase}" has no span carrying ${binding.correlationAttribute}`).toBe(
                true,
              );
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { parseKeyPairsIntoRecord } from '@opentelemetry/core';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isAuthorized, createReceiver } from '../../../src/otlp/receiver.js';
import type { TraceSpan } from '../../../src/evaluator/types.js';
import type { ChildSpec } from '../scripts/demo.js';
import { chargeTimes, createRng, JITTER_SHARE } from '../src/traffic/schedule.js';
import { DEFAULT_TRAFFIC_CONFIG } from '../src/traffic/session.js';
import {
  FLY_SECRETS,
  HOSTED_TRAFFIC,
  buildHostedChildSpecs,
  hostedStartupMessages,
  ingestHeadersValue,
  missingSecrets,
  refusal,
} from '../scripts/hosted.js';

const paths = { repoDir: '/app', shopDir: '/app/demo/shop' };
const INGEST = 'ingest-secret-5d1e';
const ADMIN = 'admin-secret-7f3a';
const API = 'api-secret-91c2';
const TOKENS = [INGEST, ADMIN, API];
const parent = {
  PATH: '/usr/bin',
  HOME: '/home/node',
  SPECHUNTER_INGEST_TOKEN: INGEST,
  SHOP_ADMIN_TOKEN: ADMIN,
  SPECHUNTER_API_TOKEN: API,
  UNRELATED_SECRET: 'x',
};

function byName(specs: ChildSpec[], name: string): ChildSpec {
  const spec = specs.find((s) => s.name === name);
  if (spec === undefined) throw new Error(`no ${name} child`);
  return spec;
}

describe('buildHostedChildSpecs', () => {
  it('starts the hunt server on every address with the Site, Public_Demo, the proxy and the ingest token (26.4, 26.6, 26.8)', () => {
    const hunt = byName(buildHostedChildSpecs(parent, paths), 'hunt');
    expect(hunt.script).toBe(join('/app', 'dist', 'hunt-server.js'));
    expect(hunt.env).toMatchObject({
      SPECHUNTER_HOST: '0.0.0.0',
      SPECHUNTER_PORT: '4318',
      SPECHUNTER_SITE: '1',
      SPECHUNTER_PUBLIC_DEMO: '1',
      SPECHUNTER_TRUST_PROXY: '1',
      SPECHUNTER_INGEST_TOKEN: INGEST,
      SPECHUNTER_API_TOKEN: API,
      SPECHUNTER_SHOP_ADMIN_TOKEN: ADMIN,
      SPECHUNTER_SHOP_URL: 'http://127.0.0.1:3000',
      SPECHUNTER_DB_PATH: join('/data', 'hunt.db'),
      SPECHUNTER_REPO_DIR: '/app',
      SPECHUNTER_SPECS_DIR: join('/app', '.kiro', 'specs', 'demo-shop'),
    });
    expect(hunt.env).not.toHaveProperty('SPECHUNTER_SITE_GITHUB_URL');
    expect(hunt.env).not.toHaveProperty('SPECHUNTER_SITE_VIDEO_URL');
  });

  it('starts the shop on loopback with its database on the volume, exporting to the hunt server (26.5, 26.8)', () => {
    const shop = byName(buildHostedChildSpecs(parent, paths), 'shop');
    expect(shop.env).toMatchObject({
      SHOP_HOST: '127.0.0.1',
      SHOP_PORT: '3000',
      SHOP_DB_PATH: join('/data', 'shop.db'),
      SHOP_ADMIN_TOKEN: ADMIN,
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:4318',
      OTEL_EXPORTER_OTLP_HEADERS: `Authorization=Bearer%20${INGEST}`,
    });
    expect(Object.values(shop.env)).not.toContain(API);
  });

  it('points the traffic generator at the shop and gives it no token (26.5)', () => {
    const traffic = byName(buildHostedChildSpecs(parent, paths), 'traffic');
    expect(traffic.env.SHOP_URL).toBe('http://127.0.0.1:3000');
    for (const value of Object.values(traffic.env)) {
      for (const token of TOKENS) expect(value).not.toContain(token);
    }
  });

  it('keeps 15 minutes of spans and prunes every minute on the hosted machine only (26.16)', () => {
    const specs = buildHostedChildSpecs(parent, paths);
    expect(byName(specs, 'hunt').env).toMatchObject({
      SPECHUNTER_RETENTION_MS: '900000',
      SPECHUNTER_PRUNE_INTERVAL_MS: '60000',
    });
    for (const name of ['shop', 'traffic']) expect(byName(specs, name).env).not.toHaveProperty('SPECHUNTER_RETENTION_MS');
  });

  it('runs 60 buyers and 10 browsers a minute (26.17)', () => {
    const traffic = byName(buildHostedChildSpecs(parent, paths), 'traffic');
    expect(traffic.env).toMatchObject({ TRAFFIC_CHECKOUTS_PER_MINUTE: '60', TRAFFIC_BROWSERS_PER_MINUTE: '10' });
  });

  it('keeps at least 20 planned charges in every 30 s window at the hosted traffic (26.17)', () => {
    const config = { ...DEFAULT_TRAFFIC_CONFIG, ...HOSTED_TRAFFIC };
    const intervalMs = 60_000 / config.checkoutsPerMinute;
    // Charge offsets after a slot start lie in [300, 7250] ms (demo-shop design component 11).
    const stretchMs = 30_000 - (7_250 - 300) - 2 * JITTER_SHARE * intervalMs;
    const slots = Math.floor(stretchMs / intervalMs);
    const guaranteed = slots - (Math.ceil(slots * config.declineShare) + 1);
    expect(guaranteed).toBeGreaterThanOrEqual(20);
    // And sampled: one hour of the real schedule for several seeds, every window that starts just after a charge.
    for (const seed of [1, 2, 3, 2026, 0xdeadbeef]) {
      const times = chargeTimes(createRng(seed), config, 0, 3_600_000).sort((a, b) => a - b);
      let j = 0;
      for (let i = 0; i < times.length; i++) {
        const w = times[i]! + 1e-6;
        if (w < 10_000 || w > 3_560_000) continue;
        while (j < times.length && times[j]! < w + 30_000) j++;
        expect(j - (i + 1)).toBeGreaterThanOrEqual(guaranteed);
      }
    }
  });

  it('puts both databases in the given data directory', () => {
    const specs = buildHostedChildSpecs(parent, paths, '/tmp/hosted-test');
    expect(byName(specs, 'hunt').env.SPECHUNTER_DB_PATH).toBe(join('/tmp/hosted-test', 'hunt.db'));
    expect(byName(specs, 'shop').env.SHOP_DB_PATH).toBe(join('/tmp/hosted-test', 'shop.db'));
  });

  it('forces Public_Demo on whatever the parent says', () => {
    const hunt = byName(buildHostedChildSpecs({ ...parent, SPECHUNTER_PUBLIC_DEMO: '0' }, paths), 'hunt');
    expect(hunt.env.SPECHUNTER_PUBLIC_DEMO).toBe('1');
  });

  it('passes the Site links to the hunt server only when set', () => {
    const env = {
      ...parent,
      SPECHUNTER_SITE_GITHUB_URL: 'https://github.com/example/spechunter',
      SPECHUNTER_SITE_VIDEO_URL: '',
    };
    const specs = buildHostedChildSpecs(env, paths);
    expect(byName(specs, 'hunt').env.SPECHUNTER_SITE_GITHUB_URL).toBe('https://github.com/example/spechunter');
    expect(byName(specs, 'hunt').env).not.toHaveProperty('SPECHUNTER_SITE_VIDEO_URL');
    expect(byName(specs, 'shop').env).not.toHaveProperty('SPECHUNTER_SITE_GITHUB_URL');
  });

  it('passes PATH through and leaves other parent variables out', () => {
    for (const spec of buildHostedChildSpecs(parent, paths)) {
      expect(spec.env.PATH).toBe('/usr/bin');
      expect(spec.env).not.toHaveProperty('UNRELATED_SECRET');
    }
  });

  it('throws without the ingest token, naming the variable only', () => {
    expect(() => buildHostedChildSpecs({ ...parent, SPECHUNTER_INGEST_TOKEN: '' }, paths)).toThrow(
      'SPECHUNTER_INGEST_TOKEN is not set',
    );
  });
});

describe('ingestHeadersValue (26.6)', () => {
  const awkward = ['plain-token', 'a,b=c%d', '%20x', 'semi;colon', 'sp ace', 'ünï-cødé', '=,=,%%'];

  it('decodes in the OpenTelemetry SDK to exactly Bearer <token>', () => {
    for (const token of awkward) {
      expect(parseKeyPairsIntoRecord(ingestHeadersValue(token))).toEqual({ Authorization: `Bearer ${token}` });
    }
  });

  it('decodes to a header the receiver accepts, and only for the right token', () => {
    for (const token of awkward) {
      const header = parseKeyPairsIntoRecord(ingestHeadersValue(token)).Authorization;
      expect(isAuthorized(header, token)).toBe(true);
      expect(isAuthorized(header, `${token}x`)).toBe(false);
    }
  });
});

describe('shop exporter to receiver round trip (26.6)', () => {
  let server: Server | undefined;

  afterEach(async () => {
    vi.unstubAllEnvs();
    if (server !== undefined) await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
  });

  async function exportOneSpan(
    receiverToken: string,
    exporterToken: string,
  ): Promise<{ stored: TraceSpan[]; error: unknown }> {
    const stored: TraceSpan[] = [];
    const quiet = { info: () => {}, error: () => {} };
    server = createServer(
      createReceiver({
        store: { insertSpans: (spans) => void stored.push(...spans) },
        onStored: () => {},
        ingestToken: receiverToken,
        log: quiet,
      }),
    );
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as AddressInfo;

    const shopEnv = byName(
      buildHostedChildSpecs({ ...parent, SPECHUNTER_INGEST_TOKEN: exporterToken }, paths),
      'shop',
    ).env;
    vi.stubEnv('OTEL_EXPORTER_OTLP_ENDPOINT', `http://127.0.0.1:${port}`);
    vi.stubEnv('OTEL_EXPORTER_OTLP_HEADERS', shopEnv.OTEL_EXPORTER_OTLP_HEADERS!);
    const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter: new OTLPTraceExporter() })] });
    provider.getTracer('hosted-test').startSpan('checkout').end();
    let error: unknown;
    try {
      await provider.forceFlush();
    } catch (err) {
      error = err;
    }
    await provider.shutdown();
    return { stored, error };
  }

  it('stores the span when the shop sends the hunt server its ingest token', async () => {
    const token = 'r0und,trip=%token';
    const { stored, error } = await exportOneSpan(token, token);
    expect(error).toBeUndefined();
    expect(stored.map((s) => s.spanName)).toEqual(['checkout']);
  });

  it('stores nothing and the exporter is refused when the token differs', async () => {
    const { stored, error } = await exportOneSpan('right-token', 'wrong-token');
    expect(stored).toEqual([]);
    expect(String(error)).toContain('Unauthorized');
  });
});

describe('missingSecrets and refusal (26.7)', () => {
  it('names nothing and does not refuse when every secret is set and the user is not root', () => {
    expect(missingSecrets(parent)).toEqual([]);
    expect(refusal(parent, 1000)).toBeUndefined();
    expect(refusal(parent, undefined)).toBeUndefined();
  });

  it('names each secret that is unset or empty, and no token value', () => {
    for (const name of FLY_SECRETS) {
      for (const value of [undefined, '']) {
        const env = { ...parent, [name]: value };
        expect(missingSecrets(env)).toEqual([name]);
        const message = refusal(env, 1000)!;
        expect(message).toContain(name);
        for (const token of TOKENS) expect(message).not.toContain(token);
      }
    }
  });

  it('names every missing secret at once', () => {
    const message = refusal({ PATH: '/usr/bin' }, 1000)!;
    for (const name of FLY_SECRETS) expect(message).toContain(name);
    expect(missingSecrets({ PATH: '/usr/bin' })).toEqual([...FLY_SECRETS]);
  });

  it('refuses to run as root, without any token in the message', () => {
    const message = refusal(parent, 0)!;
    expect(message).toContain('root');
    for (const token of TOKENS) expect(message).not.toContain(token);
  });
});

describe('hostedStartupMessages', () => {
  it('names the addresses and databases and never a token', () => {
    const lines = hostedStartupMessages();
    expect(lines.join('\n')).toContain('http://0.0.0.0:4318/');
    expect(lines.join('\n')).toContain(join('/data', 'hunt.db'));
    expect(lines.join('\n')).toContain(join('/data', 'shop.db'));
    for (const line of lines) for (const token of TOKENS) expect(line).not.toContain(token);
  });
});

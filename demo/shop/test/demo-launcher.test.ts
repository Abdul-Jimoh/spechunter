import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildChildSpecs, prefixLine, startupMessages, type ChildSpec } from '../scripts/demo.js';

const paths = { repoDir: '/repo', shopDir: '/repo/demo/shop' };
const TOKEN = 'admin-secret-7f3a';
const parent = { PATH: '/usr/bin', HOME: '/home/me', SHOP_ADMIN_TOKEN: TOKEN, UNRELATED_SECRET: 'x' };

function byName(specs: ChildSpec[], name: string): ChildSpec {
  const spec = specs.find((s) => s.name === name);
  if (spec === undefined) throw new Error(`no ${name} child`);
  return spec;
}

describe('buildChildSpecs', () => {
  it('starts the hunt server with the Demo_Hunt_Config', () => {
    const hunt = byName(buildChildSpecs(parent, paths), 'hunt');
    expect(hunt.script).toBe(join('/repo', 'dist', 'hunt-server.js'));
    expect(hunt.env).toMatchObject({
      SPECHUNTER_SPECS_DIR: join('/repo', '.kiro', 'specs', 'demo-shop'),
      SPECHUNTER_BINDINGS_FILE: join('/repo/demo/shop', 'bindings.json'),
      SPECHUNTER_SETTLE_MS: '10000',
      SPECHUNTER_LOOKBACK_MS: '10000',
      SPECHUNTER_DB_PATH: join('/repo/demo/shop', 'var', 'hunt.db'),
    });
  });

  it('points the shop at the hunt server and the traffic generator at the shop', () => {
    const specs = buildChildSpecs(parent, paths);
    expect(byName(specs, 'shop').env.OTEL_EXPORTER_OTLP_ENDPOINT).toBe('http://127.0.0.1:4318');
    expect(byName(specs, 'shop').script).toBe(join('/repo/demo/shop', 'dist', 'src', 'main.js'));
    expect(byName(specs, 'traffic').env.SHOP_URL).toBe('http://127.0.0.1:3000');
    expect(byName(specs, 'traffic').script).toBe(join('/repo/demo/shop', 'dist', 'src', 'traffic', 'main.js'));
  });

  it('passes the admin token to the shop only', () => {
    const specs = buildChildSpecs(parent, paths);
    expect(byName(specs, 'shop').env.SHOP_ADMIN_TOKEN).toBe(TOKEN);
    for (const name of ['hunt', 'traffic']) {
      expect(Object.values(byName(specs, name).env)).not.toContain(TOKEN);
    }
  });

  it('passes PATH through and leaves other parent variables out', () => {
    for (const spec of buildChildSpecs(parent, paths)) {
      expect(spec.env.PATH).toBe('/usr/bin');
      expect(spec.env).not.toHaveProperty('UNRELATED_SECRET');
    }
  });

  it('gives the shop no token when it is unset or empty', () => {
    for (const env of [{ PATH: '/usr/bin' }, { PATH: '/usr/bin', SHOP_ADMIN_TOKEN: '' }]) {
      expect(byName(buildChildSpecs(env, paths), 'shop').env).not.toHaveProperty('SHOP_ADMIN_TOKEN');
    }
  });
});

describe('startupMessages', () => {
  it('never contains the token', () => {
    const lines = startupMessages(parent);
    expect(lines.some((l) => l.includes('SHOP_ADMIN_TOKEN is set'))).toBe(true);
    for (const line of lines) expect(line).not.toContain(TOKEN);
  });

  it('says the fault switches are disabled and how to enable them when no token is set', () => {
    const text = startupMessages({ PATH: '/usr/bin' }).join('\n');
    expect(text).toContain('fault switches are disabled');
    expect(text).toContain('SHOP_ADMIN_TOKEN=<your secret> npm run demo');
  });
});

describe('prefixLine', () => {
  it('labels each line with its process, padded to one width', () => {
    expect(prefixLine('shop', 'shop listening on 127.0.0.1:3000')).toBe('[shop   ] shop listening on 127.0.0.1:3000');
    expect(prefixLine('traffic', 'x')).toBe('[traffic] x');
  });
});

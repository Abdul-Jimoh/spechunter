import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildChildSpecs, prefixLine, startupMessages, type ChildSpec } from '../scripts/demo.js';

const paths = { repoDir: '/repo', shopDir: '/repo/demo/shop' };
const TOKEN = 'admin-secret-7f3a';
const API_TOKEN = 'api-secret-91c2';
const parent = {
  PATH: '/usr/bin',
  HOME: '/home/me',
  SHOP_ADMIN_TOKEN: TOKEN,
  SPECHUNTER_API_TOKEN: API_TOKEN,
  UNRELATED_SECRET: 'x',
};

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
      SPECHUNTER_REPO_DIR: '/repo',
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

  it('passes the API token to the hunt server only', () => {
    const specs = buildChildSpecs(parent, paths);
    expect(byName(specs, 'hunt').env.SPECHUNTER_API_TOKEN).toBe(API_TOKEN);
    for (const name of ['shop', 'traffic']) {
      expect(Object.values(byName(specs, name).env)).not.toContain(API_TOKEN);
    }
  });

  it('gives the hunt server no API token when it is unset or empty', () => {
    for (const env of [{ PATH: '/usr/bin' }, { PATH: '/usr/bin', SPECHUNTER_API_TOKEN: '' }]) {
      expect(byName(buildChildSpecs(env, paths), 'hunt').env).not.toHaveProperty('SPECHUNTER_API_TOKEN');
    }
  });

  it('passes PATH through and leaves other parent variables out', () => {
    for (const spec of buildChildSpecs(parent, paths)) {
      expect(spec.env.PATH).toBe('/usr/bin');
      expect(spec.env).not.toHaveProperty('UNRELATED_SECRET');
    }
  });

  it('starts the hunt server with the Site on and Public_Demo off by default (24.4)', () => {
    const hunt = byName(buildChildSpecs(parent, paths), 'hunt');
    expect(hunt.env.SPECHUNTER_SITE).toBe('1');
    for (const name of ['SPECHUNTER_PUBLIC_DEMO', 'SPECHUNTER_SHOP_URL', 'SPECHUNTER_SHOP_ADMIN_TOKEN']) {
      expect(hunt.env).not.toHaveProperty(name);
    }
  });

  it('passes the admin token to the hunt server only when the launcher has SPECHUNTER_PUBLIC_DEMO=1 (24.4)', () => {
    for (const value of [undefined, '', '0', 'true', ' 1']) {
      const hunt = byName(buildChildSpecs({ ...parent, SPECHUNTER_PUBLIC_DEMO: value }, paths), 'hunt');
      expect(Object.values(hunt.env)).not.toContain(TOKEN);
      expect(hunt.env).not.toHaveProperty('SPECHUNTER_PUBLIC_DEMO');
    }

    const specs = buildChildSpecs({ ...parent, SPECHUNTER_PUBLIC_DEMO: '1' }, paths);
    expect(byName(specs, 'hunt').env).toMatchObject({
      SPECHUNTER_SITE: '1',
      SPECHUNTER_PUBLIC_DEMO: '1',
      SPECHUNTER_SHOP_URL: 'http://127.0.0.1:3000',
      SPECHUNTER_SHOP_ADMIN_TOKEN: TOKEN,
    });
    expect(byName(specs, 'hunt').env).not.toHaveProperty('SHOP_ADMIN_TOKEN');
    expect(byName(specs, 'shop').env.SHOP_ADMIN_TOKEN).toBe(TOKEN);
    expect(Object.values(byName(specs, 'traffic').env)).not.toContain(TOKEN);
  });

  it('gives the hunt server no shop admin token under Public_Demo when SHOP_ADMIN_TOKEN is unset or empty', () => {
    for (const env of [
      { PATH: '/usr/bin', SPECHUNTER_PUBLIC_DEMO: '1' },
      { PATH: '/usr/bin', SPECHUNTER_PUBLIC_DEMO: '1', SHOP_ADMIN_TOKEN: '' },
    ]) {
      const hunt = byName(buildChildSpecs(env, paths), 'hunt');
      expect(hunt.env.SPECHUNTER_PUBLIC_DEMO).toBe('1');
      expect(hunt.env).not.toHaveProperty('SPECHUNTER_SHOP_ADMIN_TOKEN');
    }
  });

  it('gives the shop no token when it is unset or empty', () => {
    for (const env of [{ PATH: '/usr/bin' }, { PATH: '/usr/bin', SHOP_ADMIN_TOKEN: '' }]) {
      expect(byName(buildChildSpecs(env, paths), 'shop').env).not.toHaveProperty('SHOP_ADMIN_TOKEN');
    }
  });
});

describe('startupMessages', () => {
  it('never contains either token', () => {
    const lines = startupMessages(parent);
    expect(lines.some((l) => l.includes('SHOP_ADMIN_TOKEN is set'))).toBe(true);
    expect(lines.some((l) => l.includes('Hunt API is enabled'))).toBe(true);
    for (const line of lines) {
      expect(line).not.toContain(TOKEN);
      expect(line).not.toContain(API_TOKEN);
    }
  });

  it('names the Site address without a build hint, since npm run demo builds the Site', () => {
    const site = startupMessages(parent).find((l) => l.startsWith('site: '));
    expect(site).toBe('site: http://127.0.0.1:4318/');
  });

  it('says whether Public_Demo is on, never with a token (24.4)', () => {
    expect(startupMessages(parent).join('\n')).toContain('Public demo is off');

    const on = startupMessages({ ...parent, SPECHUNTER_PUBLIC_DEMO: '1' });
    expect(on.join('\n')).toContain('Public demo is on');
    for (const line of on) {
      expect(line).not.toContain(TOKEN);
      expect(line).not.toContain(API_TOKEN);
    }

    const noToken = startupMessages({ PATH: '/usr/bin', SPECHUNTER_PUBLIC_DEMO: '1' }).join('\n');
    expect(noToken).toContain('SHOP_ADMIN_TOKEN is not set, so the hunt server will refuse to start');
  });

  it('says the Hunt API is disabled and how to enable it when no API token is set', () => {
    for (const env of [{ PATH: '/usr/bin' }, { PATH: '/usr/bin', SPECHUNTER_API_TOKEN: '' }]) {
      const text = startupMessages(env).join('\n');
      expect(text).toContain('Hunt API is disabled');
      expect(text).toContain('SPECHUNTER_API_TOKEN=<your secret> npm run demo');
    }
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

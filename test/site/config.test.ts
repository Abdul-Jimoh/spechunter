import { describe, expect, it } from 'vitest';
import { DEFAULT_SHOP_URL, readSiteConfig, siteConfigLine, type SiteConfig } from '../../src/site/config.js';

const ADMIN_TOKEN = 'site-config-admin-token-5d1e';

function ok(env: NodeJS.ProcessEnv): SiteConfig {
  const config = readSiteConfig(env);
  if ('type' in config) throw new Error(config.message);
  return config;
}

function error(env: NodeJS.ProcessEnv): string {
  const config = readSiteConfig(env);
  if (!('type' in config)) throw new Error('expected a config error');
  return config.message;
}

describe('readSiteConfig', () => {
  it('defaults to everything off with the local shop URL', () => {
    expect(ok({})).toEqual({ site: false, publicDemo: false, shopUrl: DEFAULT_SHOP_URL, trustProxy: false });
    expect(DEFAULT_SHOP_URL).toBe('http://127.0.0.1:3000');
  });

  it('turns the flags on only for exactly 1 (1.1, 1.2)', () => {
    for (const value of ['0', 'true', 'yes', ' 1', '1 ', '']) {
      const config = ok({ SPECHUNTER_SITE: value, SPECHUNTER_PUBLIC_DEMO: value, SPECHUNTER_TRUST_PROXY: value });
      expect([config.site, config.publicDemo, config.trustProxy], JSON.stringify(value)).toEqual([false, false, false]);
    }
    const on = ok({
      SPECHUNTER_SITE: '1',
      SPECHUNTER_PUBLIC_DEMO: '1',
      SPECHUNTER_TRUST_PROXY: '1',
      SPECHUNTER_SHOP_ADMIN_TOKEN: ADMIN_TOKEN,
    });
    expect([on.site, on.publicDemo, on.trustProxy]).toEqual([true, true, true]);
    expect(on.shopAdminToken).toBe(ADMIN_TOKEN);
  });

  it('names SPECHUNTER_SHOP_ADMIN_TOKEN when Public_Demo is on without it (11.2)', () => {
    for (const token of [undefined, '']) {
      const env: NodeJS.ProcessEnv = { SPECHUNTER_PUBLIC_DEMO: '1' };
      if (token !== undefined) env.SPECHUNTER_SHOP_ADMIN_TOKEN = token;
      expect(error(env)).toContain('SPECHUNTER_SHOP_ADMIN_TOKEN');
    }
    expect(ok({})).not.toHaveProperty('shopAdminToken');
  });

  it('names SPECHUNTER_SHOP_URL when Public_Demo is on and the URL is not http or https (11.3)', () => {
    for (const url of ['ftp://shop.example', 'not a url', 'file:///etc/passwd', 'javascript:alert(1)', '127.0.0.1:3000']) {
      const message = error({ SPECHUNTER_PUBLIC_DEMO: '1', SPECHUNTER_SHOP_ADMIN_TOKEN: ADMIN_TOKEN, SPECHUNTER_SHOP_URL: url });
      expect(message, url).toContain('SPECHUNTER_SHOP_URL');
      expect(message).not.toContain(ADMIN_TOKEN);
    }
    const https = ok({ SPECHUNTER_PUBLIC_DEMO: '1', SPECHUNTER_SHOP_ADMIN_TOKEN: ADMIN_TOKEN, SPECHUNTER_SHOP_URL: 'https://shop.example:8443' });
    expect(https.shopUrl).toBe('https://shop.example:8443/');
    expect(ok({ SPECHUNTER_SHOP_URL: 'ftp://ignored' }).shopUrl).toBe('ftp://ignored');
  });

  it('names the Site_Links variable that is not an https URL (20.2)', () => {
    for (const name of ['SPECHUNTER_SITE_GITHUB_URL', 'SPECHUNTER_SITE_VIDEO_URL']) {
      for (const url of ['http://github.com/a/b', 'javascript:alert(1)', 'github.com/a/b', 'data:text/html,x']) {
        expect(error({ [name]: url }), `${name}=${url}`).toContain(name);
      }
    }
    const links = ok({
      SPECHUNTER_SITE_GITHUB_URL: 'https://github.com/example/repo',
      SPECHUNTER_SITE_VIDEO_URL: 'https://video.example/watch?v=1',
    });
    expect(links.githubUrl).toBe('https://github.com/example/repo');
    expect(links.videoUrl).toBe('https://video.example/watch?v=1');
    expect(ok({ SPECHUNTER_SITE_GITHUB_URL: '', SPECHUNTER_SITE_VIDEO_URL: '' })).not.toHaveProperty('githubUrl');
  });
});

describe('siteConfigLine', () => {
  it('says set or not set for the admin token and never prints it (2.5)', () => {
    const on = ok({
      SPECHUNTER_SITE: '1',
      SPECHUNTER_PUBLIC_DEMO: '1',
      SPECHUNTER_SHOP_ADMIN_TOKEN: ADMIN_TOKEN,
      SPECHUNTER_SHOP_URL: `http://admin:${ADMIN_TOKEN}@127.0.0.1:3000/`,
    });
    const line = siteConfigLine(on);
    expect(line).toContain('shop admin token: set');
    expect(line).toContain('shop http://127.0.0.1:3000');
    expect(line).not.toContain(ADMIN_TOKEN);
    expect(siteConfigLine(ok({}))).toContain('shop admin token: not set');
    expect(siteConfigLine(ok({}))).toContain('site off');
  });
});

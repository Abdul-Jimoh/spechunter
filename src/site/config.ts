export const DEFAULT_SHOP_URL = 'http://127.0.0.1:3000';

export interface SiteConfig {
  /** True only when `SPECHUNTER_SITE` is exactly `1`. */
  site: boolean;
  /** True only when `SPECHUNTER_PUBLIC_DEMO` is exactly `1`. */
  publicDemo: boolean;
  shopUrl: string;
  /** Unset when `SPECHUNTER_SHOP_ADMIN_TOKEN` is unset or empty. */
  shopAdminToken?: string;
  /** True only when `SPECHUNTER_TRUST_PROXY` is exactly `1`. */
  trustProxy: boolean;
  githubUrl?: string;
  videoUrl?: string;
}

/** Same shape as the hunt server's ConfigError, so start-up can report either the same way. */
export interface SiteConfigError {
  type: 'config';
  message: string;
}

function configError(message: string): SiteConfigError {
  return { type: 'config', message };
}

function parseUrl(raw: string): URL | undefined {
  try {
    return new URL(raw);
  } catch {
    return undefined;
  }
}

export function readSiteConfig(env: NodeJS.ProcessEnv): SiteConfig | SiteConfigError {
  const config: SiteConfig = {
    site: env.SPECHUNTER_SITE === '1',
    publicDemo: env.SPECHUNTER_PUBLIC_DEMO === '1',
    shopUrl: env.SPECHUNTER_SHOP_URL || DEFAULT_SHOP_URL,
    trustProxy: env.SPECHUNTER_TRUST_PROXY === '1',
  };
  if (env.SPECHUNTER_SHOP_ADMIN_TOKEN) config.shopAdminToken = env.SPECHUNTER_SHOP_ADMIN_TOKEN;

  // The shop is only reached under Public_Demo (interface 11.2, 11.3).
  if (config.publicDemo) {
    if (config.shopAdminToken === undefined) {
      return configError('SPECHUNTER_PUBLIC_DEMO is 1 but SPECHUNTER_SHOP_ADMIN_TOKEN is not set');
    }
    const shop = parseUrl(config.shopUrl);
    if (shop === undefined || (shop.protocol !== 'http:' && shop.protocol !== 'https:')) {
      return configError('SPECHUNTER_SHOP_URL must be an http or https URL');
    }
    config.shopUrl = shop.href;
  }

  for (const [name, key] of [
    ['SPECHUNTER_SITE_GITHUB_URL', 'githubUrl'],
    ['SPECHUNTER_SITE_VIDEO_URL', 'videoUrl'],
  ] as const) {
    const raw = env[name];
    if (!raw) continue;
    const url = parseUrl(raw);
    if (url === undefined || url.protocol !== 'https:') return configError(`${name} must be an https URL`);
    config[key] = url.href;
  }
  return config;
}

const onOff = (value: boolean): string => (value ? 'on' : 'off');
const setOrNot = (value: string | undefined): string => (value === undefined ? 'not set' : 'set');

/** The start-up log line; tokens appear only as `set` or `not set`, and the shop URL only as its origin. */
export function siteConfigLine(config: SiteConfig): string {
  const shop = config.publicDemo ? `, shop ${new URL(config.shopUrl).origin}` : '';
  return (
    `site config: site ${onOff(config.site)}, public demo ${onOff(config.publicDemo)}${shop}, ` +
    `shop admin token: ${setOrNot(config.shopAdminToken)}, trust proxy ${onOff(config.trustProxy)}, ` +
    `github link: ${setOrNot(config.githubUrl)}, video link: ${setOrNot(config.videoUrl)}`
  );
}

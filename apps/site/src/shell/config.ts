/** The Site config from `GET /site-api/v1/config` (interface 20.1). */
export interface SiteConfig {
  publicDemo: boolean;
  githubUrl?: string;
  videoUrl?: string;
}

export const CONFIG_PATH = '/site-api/v1/config';

const OFF: SiteConfig = { publicDemo: false };

/** An https URL, or undefined. The server already checks this at start-up; the page checks again. */
function httpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    return new URL(value).protocol === 'https:' ? value : undefined;
  } catch {
    return undefined;
  }
}

export function parseSiteConfig(body: unknown): SiteConfig {
  if (typeof body !== 'object' || body === null) return OFF;
  const record = body as Record<string, unknown>;
  const config: SiteConfig = { publicDemo: record.publicDemo === true };
  const githubUrl = httpsUrl(record.githubUrl);
  const videoUrl = httpsUrl(record.videoUrl);
  if (githubUrl !== undefined) config.githubUrl = githubUrl;
  if (videoUrl !== undefined) config.videoUrl = videoUrl;
  return config;
}

/** The config, or Public_Demo off with no Site_Links when the request fails. */
export async function loadSiteConfig(fetchFn: typeof fetch = fetch): Promise<SiteConfig> {
  try {
    const response = await fetchFn(CONFIG_PATH, { headers: { Accept: 'application/json' } });
    if (!response.ok) return OFF;
    return parseSiteConfig(await response.json());
  } catch {
    return OFF;
  }
}

/** Adds the Site_Links that are set to the header navigation, opened in the same tab (20.3). */
export function showSiteLinks(doc: Document, config: SiteConfig): void {
  const list = doc.querySelector<HTMLElement>('[data-site-links]');
  if (list === null) return;
  const links: [string, string | undefined][] = [
    ['GitHub', config.githubUrl],
    ['Demo video', config.videoUrl],
  ];
  for (const [label, url] of links) {
    if (url === undefined) continue;
    const item = doc.createElement('li');
    const a = doc.createElement('a');
    a.className = 'navlink';
    a.href = url;
    a.rel = 'noopener noreferrer';
    a.textContent = label;
    item.append(a);
    list.append(item);
  }
}

import '../styles/site.css';
import { loadSiteConfig, showSiteLinks, type SiteConfig } from './config.js';
import { startMenu } from './menu.js';

/** Runs the shared page parts: the Menu button, the config fetch and the Site_Links. Pages await it to learn Public_Demo. */
export async function startShell(doc: Document = document, fetchFn: typeof fetch = fetch): Promise<SiteConfig> {
  startMenu(doc);
  const config = await loadSiteConfig(fetchFn);
  showSiteLinks(doc, config);
  return config;
}

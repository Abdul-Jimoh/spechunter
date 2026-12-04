import { cpSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { InlineConfig, Plugin } from 'vite';
import { OG_IMAGE_FILE, OG_IMAGE_SOURCE, PAGE_META, titleOf, withMeta } from './meta.js';
import { injectShell, pageOfEntry } from './shell.js';

/** The Site_Source root, `apps/site/`. */
export const SITE_ROOT = fileURLToPath(new URL('..', import.meta.url));

/** The Site_Assets folder `dist/site-assets/` that `src/site/static.ts` serves. */
export const DEFAULT_OUT_DIR = join(SITE_ROOT, '..', '..', 'dist', 'site-assets');

/**
 * One HTML entry per Site_Page, named as `pageEntry` in `src/site/static.ts` expects them in the Site_Assets:
 * `index.html`, `lab.html`, `autopsy.html`, `judges.html`, `docs/index.html` and `docs/<slug>.html`.
 */
export function pageInputs(root: string = SITE_ROOT): Record<string, string> {
  const inputs: Record<string, string> = {
    index: join(root, 'index.html'),
    lab: join(root, 'lab.html'),
    autopsy: join(root, 'autopsy.html'),
    judges: join(root, 'judges.html'),
    'docs/index': join(root, 'docs', 'index.html'),
  };
  const docsDir = join(root, 'docs');
  if (existsSync(docsDir)) {
    for (const name of readdirSync(docsDir).sort()) {
      if (name.endsWith('.html') && name !== 'index.html') inputs[`docs/${name.slice(0, -5)}`] = join(docsDir, name);
    }
  }
  return inputs;
}

function siteShell(root: string): Plugin {
  return {
    name: 'spechunter-site-shell',
    transformIndexHtml: {
      order: 'pre',
      handler: (html, ctx) => {
        const entry = relative(root, ctx.filename).split(sep).join('/');
        return withMeta(injectShell(html, entry), { ...PAGE_META[pageOfEntry(entry)], title: titleOf(html) });
      },
    },
  };
}

/** Copies the share image the Open Graph tags name to `<outDir>/og-image.png`, so it is served from the Site. */
function shareImage(root: string, outDir: string): Plugin {
  return {
    name: 'spechunter-site-share-image',
    apply: 'build',
    writeBundle() {
      cpSync(join(root, '..', '..', OG_IMAGE_SOURCE), join(outDir, OG_IMAGE_FILE));
    },
  };
}

/**
 * A font referenced by the CSS keeps its path under `fonts/`, unhashed, so that the file the page loads sits beside
 * its OFL.txt (interface 21.4).
 */
function fontFileName(root: string, originalFileNames: readonly string[]): string | undefined {
  const fontsDir = join(root, 'fonts');
  for (const name of originalFileNames) {
    const path = relative(fontsDir, isAbsolute(name) ? name : join(root, name));
    if (path !== '' && !path.startsWith('..') && !isAbsolute(path)) return `fonts/${path.split(sep).join('/')}`;
  }
  return undefined;
}

/** Copies `apps/site/fonts/` (font files, OFL.txt files, SOURCES.txt) to `<outDir>/fonts/` (interface 21.4). */
function vendoredFonts(root: string, outDir: string): Plugin {
  return {
    name: 'spechunter-site-fonts',
    apply: 'build',
    writeBundle() {
      cpSync(join(root, 'fonts'), join(outDir, 'fonts'), { recursive: true });
    },
  };
}

/** The Site_Facts file the facts step (`build/facts.ts`) writes before Vite runs; git-ignored under `dist/`. */
export const DEFAULT_FACTS_PATH = join(SITE_ROOT, '..', '..', 'dist', 'site-facts.json');
const FACTS_ID = 'virtual:site-facts';

/**
 * Serves the Site_Facts to the pages as `import facts from 'virtual:site-facts'` and writes them into the
 * Site_Assets as `site-facts.json` (interface 16.1). A page importing them fails the build when the step has not run.
 */
function siteFacts(factsPath: string): Plugin {
  return {
    name: 'spechunter-site-facts',
    resolveId: (id) => (id === FACTS_ID ? `\0${FACTS_ID}` : undefined),
    load(id) {
      if (id !== `\0${FACTS_ID}`) return undefined;
      if (!existsSync(factsPath)) throw new Error(`Site_Facts missing at ${factsPath}: run npm run build:site`);
      this.addWatchFile(factsPath);
      return `export default ${readFileSync(factsPath, 'utf8')};`;
    },
    generateBundle() {
      if (existsSync(factsPath)) this.emitFile({ type: 'asset', fileName: 'site-facts.json', source: readFileSync(factsPath, 'utf8') });
    },
  };
}

export function siteViteConfig(
  outDir: string = DEFAULT_OUT_DIR,
  root: string = SITE_ROOT,
  factsPath: string = DEFAULT_FACTS_PATH,
): InlineConfig {
  return {
    configFile: false,
    root,
    base: '/',
    publicDir: false,
    plugins: [siteShell(root), vendoredFonts(root, outDir), shareImage(root, outDir), siteFacts(factsPath)],
    build: {
      outDir,
      emptyOutDir: true,
      // External files only: the CSP allows no inline script or style (interface 1.7).
      assetsInlineLimit: 0,
      cssCodeSplit: true,
      modulePreload: { polyfill: false },
      rollupOptions: {
        input: pageInputs(root),
        output: { assetFileNames: (asset) => fontFileName(root, asset.originalFileNames) ?? 'assets/[name]-[hash][extname]' },
      },
    },
  };
}

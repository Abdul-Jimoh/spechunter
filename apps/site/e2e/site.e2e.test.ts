/**
 * The Site_Smoke_Test (interface 25.4 to 25.7), run by `npm run test:e2e:site` after building SpecHunter, the shop
 * and the Site. It starts the hunt server with the Site and Public_Demo on, the shop and the traffic generator on
 * free ports with temporary databases, then drives the Site in the system Google Chrome (see playwright.config.ts
 * for machines without Chrome).
 */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import AxeBuilder from '@axe-core/playwright';
import { devices, expect, test, type Browser, type BrowserContextOptions, type Page } from '@playwright/test';
import { buildChildSpecs, HOST, type ChildName, type ChildSpec } from '../../../demo/shop/scripts/demo.js';
import {
  type Child,
  repoDir,
  report,
  seconds,
  shopDir,
  startChild,
  stopChild,
  waitForLine,
} from '../../../demo/shop/e2e/harness.js';

const STARTUP_TIMEOUT_MS = 30_000;
/** Settle and lookback of 10 s each plus the 30-second error-rate window, with room for a loaded machine. */
const BROKEN_TIMEOUT_MS = 4 * 60_000;
const UI_TIMEOUT_MS = 15_000;
const PAGES = ['/', '/lab', '/autopsy', '/judges', '/docs', '/docs/quickstart'] as const;
const WCAG_AA = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const WIDTHS = [375, 1440] as const;

let tempDir: string | undefined;
const children: Child[] = [];
let baseUrl = '';
let shopUrl = '';
const adminToken = randomBytes(24).toString('hex');
const apiToken = randomBytes(24).toString('hex');
/** The Autopsy_Page reached from The Lab, checked by axe with the other pages. */
let autopsyPath: string | undefined;
const killAll = () => {
  for (const child of children) if (child.exitedWith === undefined) child.proc.kill('SIGKILL');
};

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, HOST, () => {
      const address = server.address();
      server.close(() => (typeof address === 'object' && address !== null ? resolve(address.port) : reject(new Error('no port'))));
    });
  });
}

async function setFaultOnShop(name: string, enabled: boolean): Promise<void> {
  await fetch(`${shopUrl}/admin/faults/${name}`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ enabled }),
  });
}

/**
 * Console errors and warnings the Site may show, each with its reason. Every other error or warning fails the test.
 * It is empty: no page has one in a clean Chrome profile. An entry needs a third-party cause that cannot be fixed.
 */
const CONSOLE_ALLOW: readonly { pattern: RegExp; reason: string }[] = [];

/** Opens `path` and collects every console error and warning and every uncaught page error from then on. */
async function open(page: Page, path: string): Promise<string[]> {
  const errors: string[] = [];
  page.on('console', (msg) => {
    const type = msg.type();
    if (type !== 'error' && type !== 'warning') return;
    const text = msg.text();
    if (CONSOLE_ALLOW.some(({ pattern }) => pattern.test(text))) return;
    const { url, lineNumber } = msg.location();
    errors.push(`console.${type}: ${text} (${url}:${lineNumber})`);
  });
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  const response = await page.goto(baseUrl + path, { waitUntil: 'networkidle' });
  expect(response?.status(), `${path} status`).toBe(200);
  return errors;
}

async function expectH1(page: Page, path: string): Promise<void> {
  const h1 = page.locator('h1');
  await expect(h1, `${path} has one h1`).toHaveCount(1);
  await expect(h1).toBeVisible();
  expect((await h1.innerText()).trim(), `${path} h1 text`).not.toBe('');
}

async function axeAt(browser: Browser, path: string, width: number): Promise<string[]> {
  // Reduced motion, so axe reads finished states rather than text caught half-way through a fade.
  const options: BrowserContextOptions =
    width < 768
      ? { viewport: { width, height: 812 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' }
      : { viewport: { width, height: 900 }, reducedMotion: 'reduce' };
  const context = await browser.newContext(options);
  try {
    const page = await context.newPage();
    await open(page, path);
    await expectH1(page, path);
    const result = await new AxeBuilder({ page }).withTags(WCAG_AA).analyze();
    return result.violations.map(
      (v) => `${path} @${width}px ${v.id} (${v.impact ?? 'n/a'}) x${v.nodes.length}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(', ')}`,
    );
  } finally {
    await context.close();
  }
}

/** Names of the entries of a ZIP file, read from its central directory. */
function zipEntries(zip: Buffer): Map<string, Buffer> {
  const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error('not a ZIP file');
  const count = zip.readUInt16LE(eocd + 10);
  let at = zip.readUInt32LE(eocd + 16);
  const entries = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error('bad central directory');
    const method = zip.readUInt16LE(at + 10);
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    const dataAt = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const raw = zip.subarray(dataAt, dataAt + size);
    entries.set(name, method === 8 ? inflateRawSync(raw) : Buffer.from(raw));
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

test.describe.serial('the Site, end to end', () => {
  test.beforeAll(async () => {
    test.setTimeout(2 * STARTUP_TIMEOUT_MS * 3);
    process.once('exit', killAll);
    tempDir = mkdtempSync(join(tmpdir(), 'spechunter-site-e2e-'));
    // The hunt server needs the shop's URL for the Fault_Proxy before the shop knows the hunt server's port.
    const shopPort = await freePort();
    shopUrl = `http://${HOST}:${shopPort}`;
    const parent = { ...process.env, SPECHUNTER_PUBLIC_DEMO: '1', SHOP_ADMIN_TOKEN: adminToken, SPECHUNTER_API_TOKEN: apiToken };
    const specs = new Map(buildChildSpecs(parent, { repoDir, shopDir }).map((spec) => [spec.name, spec]));
    const specFor = (name: ChildName, env: Record<string, string>): ChildSpec => {
      const spec = specs.get(name)!;
      return { ...spec, env: { ...spec.env, ...env } };
    };
    const hunt = startChild(
      specFor('hunt', {
        SPECHUNTER_PORT: '0',
        SPECHUNTER_DB_PATH: join(tempDir, 'hunt.db'),
        SPECHUNTER_SHOP_URL: shopUrl,
      }),
    );
    children.push(hunt);
    const [, , huntPort] = await waitForLine(hunt, /hunt listening on (\S+):(\d+)/, STARTUP_TIMEOUT_MS);
    baseUrl = `http://${HOST}:${huntPort}`;
    const shop = startChild(
      specFor('shop', {
        SHOP_PORT: String(shopPort),
        SHOP_DB_PATH: join(tempDir, 'shop.db'),
        OTEL_EXPORTER_OTLP_ENDPOINT: baseUrl,
      }),
    );
    children.push(shop);
    await waitForLine(shop, /shop listening on/, STARTUP_TIMEOUT_MS);
    children.push(startChild(specFor('traffic', { SHOP_URL: shopUrl })));
    await waitForLine(hunt, /start-up turn-off done/, STARTUP_TIMEOUT_MS);
    report(`hunt and Site on ${baseUrl}, shop on port ${shopPort}; traffic started`);
  });

  test.afterAll(async () => {
    process.off('exit', killAll);
    if (shopUrl !== '') await setFaultOnShop('payment-failure', false).catch(() => undefined);
    for (const name of ['traffic', 'shop', 'hunt'] as const) {
      const child = children.find((c) => c.name === name);
      if (child !== undefined) await stopChild(child);
    }
    if (tempDir !== undefined) rmSync(tempDir, { recursive: true, force: true });
  });

  test('each Site_Page shows its h1 with no console error or warning', async ({ page }) => {
    for (const path of PAGES) {
      const started = Date.now();
      const errors = await open(page, path);
      await expectH1(page, path);
      // Pages poll their views; give a late failure the time to show.
      await page.waitForTimeout(2500);
      expect(errors, `${path} console errors and warnings`).toEqual([]);
      page.removeAllListeners('console');
      page.removeAllListeners('pageerror');
      const heading = (await page.locator('h1').innerText()).replace(/\s+/g, ' ').trim();
      report(`${path}: h1 "${heading}" (${seconds(Date.now() - started)} s)`);
    }
  });

  test('on an iPhone 13 no page scrolls sideways, logs to the console or shows more than the brand and Menu in its header', async ({
    browser,
  }) => {
    const context = await browser.newContext({ ...devices['iPhone 13'] });
    try {
      for (const path of PAGES) {
        const page = await context.newPage();
        const errors = await open(page, path);
        await page.waitForTimeout(1500);
        const { scrollWidth, clientWidth, headerItems } = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
          headerItems: [...document.querySelectorAll('.site-header__inner > *')]
            .filter((e) => e.getClientRects().length > 0)
            .map((e) => e.classList[0]),
        }));
        expect(scrollWidth, `${path} scrollWidth ${scrollWidth} > clientWidth ${clientWidth}`).toBeLessThanOrEqual(clientWidth);
        expect(headerItems, `${path} header items`).toEqual(['brand', 'menu-button']);
        const menu = page.getByRole('button', { name: 'Menu' });
        await menu.click();
        await expect(page.locator('#site-menu .navlink').first(), `${path} first menu link`).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(menu).toBeFocused();
        expect(errors, `${path} console errors and warnings at 390 px`).toEqual([]);
        await page.close();
      }
    } finally {
      await context.close();
    }
  });

  test('payment-failure from For judges breaks 6.2 on The Lab, and its autopsy gives the Spec_Archive', async ({ page }) => {
    const errors = await open(page, '/judges');
    const toggle = page.locator('.fault-switch[data-fault="payment-failure"] [role="switch"]');
    await expect(toggle).toBeVisible({ timeout: UI_TIMEOUT_MS });
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await toggle.click();
    const switchedAt = Date.now();
    await expect(toggle).toHaveAttribute('aria-busy', 'false', { timeout: UI_TIMEOUT_MS });
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('#fault-payment-failure-state')).toHaveText(/^On/);
    report('payment-failure switched on from For judges');

    await open(page, '/lab').then((e) => errors.push(...e));
    const card = page.locator('.check-card').filter({ has: page.locator('.check-card__where', { hasText: /Requirement 6\.2\b/ }) });
    await expect(card).toHaveCount(1, { timeout: UI_TIMEOUT_MS });
    await expect(card).toHaveAttribute('data-state', 'broken', { timeout: BROKEN_TIMEOUT_MS });
    await expect(card.locator('.state')).toHaveText('Broken');
    report(`6.2 Broken on The Lab ${seconds(Date.now() - switchedAt)} s after the switch`);

    const link = card.locator('.check-card__autopsy');
    await expect(link).toBeVisible();
    await link.click();
    await expect(page).toHaveURL(/\/autopsy\/[1-9][0-9]*$/);
    autopsyPath = new URL(page.url()).pathname;
    await expectH1(page, autopsyPath);

    const write = page.locator('button[data-action="zip"]');
    await expect(write).toBeEnabled({ timeout: UI_TIMEOUT_MS });
    const [download] = await Promise.all([page.waitForEvent('download'), write.click()]);
    const zipPath = join(tempDir!, 'spec-archive.zip');
    await download.saveAs(zipPath);
    await download.delete();
    const entries = zipEntries(readFileSync(zipPath));
    const names = [...entries.keys()];
    const bugfix = names.find((n) => n.endsWith('/bugfix.md'));
    const config = names.find((n) => n.endsWith('/.config.kiro'));
    expect(bugfix, `archive entries ${names.join(', ')}`).toBeDefined();
    expect(config, `archive entries ${names.join(', ')}`).toBeDefined();
    expect(entries.get(bugfix!)!.toString('utf8')).toContain('6.2');
    expect(JSON.parse(entries.get(config!)!.toString('utf8'))).toMatchObject({ specType: 'bugfix' });
    report(`Spec_Archive ${download.suggestedFilename()} holds ${names.join(', ')}`);

    await open(page, '/judges').then((e) => errors.push(...e));
    await expect(toggle).toBeVisible({ timeout: UI_TIMEOUT_MS });
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-busy', 'false', { timeout: UI_TIMEOUT_MS });
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    report('payment-failure switched off from For judges');
    expect(errors, 'console errors and warnings during the fault walk-through').toEqual([]);
  });

  test('the Autopsy_Page of the violation shows no console error or warning', async ({ page }) => {
    test.skip(autopsyPath === undefined, 'the fault walk-through found no autopsy');
    const errors = await open(page, autopsyPath!);
    await expectH1(page, autopsyPath!);
    await page.waitForTimeout(2500);
    expect(errors, `${autopsyPath} console errors and warnings`).toEqual([]);
  });

  test('no WCAG AA violation at 375 px and 1440 px', async ({ browser }) => {
    const paths: string[] = [...PAGES, ...(autopsyPath === undefined ? [] : [autopsyPath])];
    const found: string[] = [];
    for (const path of paths) for (const width of WIDTHS) found.push(...(await axeAt(browser, path, width)));
    expect(found).toEqual([]);
    report(`axe: ${paths.length} pages at ${WIDTHS.join(' and ')} px, no violation`);
  });
});

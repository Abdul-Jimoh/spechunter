import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { SpanProcessor } from '@opentelemetry/sdk-trace';
import { createAdminHandler } from './admin.js';
import { createCatalog } from './catalog.js';
import { readShopConfig, type ShopConfig } from './config.js';
import { openShopDatabase, type ShopDatabase } from './db.js';
import { createEmailSimulator } from './email.js';
import { openFaultStore } from './faults.js';
import { consoleLogger, type Logger } from './logger.js';
import { createPaymentSimulator } from './payment.js';
import { createShopServer } from './server.js';
import { startTelemetry, type Telemetry } from './telemetry.js';

const PACKAGE_NAME = 'spechunter-demo-shop';
const DEFAULT_FLUSH_TIMEOUT_MS = 5000;

export interface StartShopDeps {
  logger?: Logger;
  /** Replaces the OTLP batch exporter (tests). */
  spanProcessor?: SpanProcessor;
  /** Upper bound on flushing spans at stop, so an unreachable Hunt_Server cannot hang shutdown. */
  flushTimeoutMs?: number;
}

export interface RunningShop {
  host: string;
  port: number;
  url: string;
  /** Stops listening, flushes spans (bounded) and closes the database. Safe to call more than once. */
  stop(): Promise<void>;
}

/** The `demo/shop` directory, found from this module whether it runs from `src/` or `dist/src/`. */
export function findPackageDir(fromUrl: string = import.meta.url): string {
  let dir = dirname(fileURLToPath(fromUrl));
  for (;;) {
    const manifest = join(dir, 'package.json');
    if (existsSync(manifest)) {
      const { name } = JSON.parse(readFileSync(manifest, 'utf8')) as { name?: unknown };
      if (name === PACKAGE_NAME) return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) throw new Error(`cannot find the ${PACKAGE_NAME} package directory`);
    dir = parent;
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function withTimeout(promise: Promise<void>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export async function startShop(config: ShopConfig, deps: StartShopDeps = {}): Promise<RunningShop> {
  const logger = deps.logger ?? consoleLogger;
  const flushTimeoutMs = deps.flushTimeoutMs ?? DEFAULT_FLUSH_TIMEOUT_MS;
  const telemetry: Telemetry = startTelemetry(deps.spanProcessor ? { spanProcessor: deps.spanProcessor } : {});
  let db: ShopDatabase | undefined;
  let server: Server | undefined;
  try {
    if (config.dbPath !== ':memory:') mkdirSync(dirname(config.dbPath), { recursive: true });
    db = openShopDatabase(config.dbPath, config.seedPath);
    const faults = openFaultStore(db);
    const shopDb = db;
    server = createShopServer({
      db: shopDb,
      catalog: createCatalog(shopDb, faults, sleep),
      payment: createPaymentSimulator({ faults }),
      email: createEmailSimulator({ faults, logger }),
      admin: createAdminHandler({ faults, token: config.adminToken, logger }),
      logger,
    });
    const listening = server;
    await new Promise<void>((resolve, reject) => {
      listening.once('error', reject);
      listening.listen(config.port, config.host, () => {
        listening.off('error', reject);
        resolve();
      });
    });
  } catch (err) {
    server?.close();
    db?.close();
    await withTimeout(telemetry.shutdown(), flushTimeoutMs).catch(() => undefined);
    throw err;
  }

  const { port } = server.address() as AddressInfo;
  logger.info(`shop listening on ${config.host}:${port}`);
  logger.info(`admin token: ${config.adminToken === undefined ? 'not set' : 'set'}`);

  const runningServer = server;
  const runningDb = db;
  let stopping: Promise<void> | undefined;
  return {
    host: config.host,
    port,
    url: `http://${config.host.includes(':') ? `[${config.host}]` : config.host}:${port}`,
    stop() {
      stopping ??= (async () => {
        const closed = new Promise<void>((resolve) => runningServer.close(() => resolve()));
        runningServer.closeIdleConnections();
        await closed;
        try {
          await withTimeout(telemetry.shutdown(), flushTimeoutMs);
        } catch (err) {
          logger.error(`span flush failed: ${err instanceof Error ? err.message : String(err)}`);
        }
        runningDb.close();
      })();
      return stopping;
    },
  };
}

async function main(): Promise<void> {
  let config: ShopConfig;
  try {
    config = readShopConfig(process.env, findPackageDir());
  } catch (err) {
    consoleLogger.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
    return;
  }
  let shop: RunningShop;
  try {
    shop = await startShop(config);
  } catch (err) {
    consoleLogger.error(`shop failed to start: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
    return;
  }
  const onSignal = (signal: NodeJS.Signals) => {
    consoleLogger.info(`${signal} received, stopping`);
    shop.stop().then(
      () => process.exit(0),
      (err: unknown) => {
        consoleLogger.error(`stop failed: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      },
    );
  };
  process.once('SIGTERM', onSignal);
  process.once('SIGINT', onSignal);
}

function isEntryPoint(): boolean {
  const script = process.argv[1];
  if (script === undefined) return false;
  try {
    return pathToFileURL(realpathSync(script)).href === import.meta.url;
  } catch {
    return false;
  }
}

if (isEntryPoint()) void main();

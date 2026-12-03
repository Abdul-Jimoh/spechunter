import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  HOST,
  HUNT_PORT,
  SHOP_PORT,
  buildChildSpecs,
  findDemoPaths,
  firstMissingScript,
  isEntryPoint,
  prefixLine,
  superviseChildren,
  type ChildSpec,
  type DemoPaths,
  type Env,
} from './demo.js';

/** The Fly_Secrets the Hosted_Launcher needs before it starts anything. */
export const FLY_SECRETS = ['SPECHUNTER_INGEST_TOKEN', 'SHOP_ADMIN_TOKEN', 'SPECHUNTER_API_TOKEN'] as const;
export type FlySecret = (typeof FLY_SECRETS)[number];

export const DATA_DIR = '/data';
/** Every address of the machine, so Fly's proxy reaches the hunt server at fly.toml's internal_port. */
export const PUBLIC_HOST = '0.0.0.0';
/**
 * Span retention on the one small machine (interface 26.16). The Lab chart shows 10 minutes, so 15 leaves a margin;
 * violation evidence is kept past it by the store's own rule.
 */
export const HOSTED_RETENTION_MS = 900_000;
export const HOSTED_PRUNE_INTERVAL_MS = 60_000;
/**
 * The lowest traffic that keeps every check judged (interface 26.17). The error-rate check needs 20 payment charges
 * in any 30 s window: at 60 buyers a minute, a 30 s window always holds the slots whose start lies in a 22.45 s
 * stretch (30 s less the 6.95 s spread of charge offsets and twice the 300 ms jitter), so at least 22 slots, of which
 * at most ceil(22 × 3%) + 1 = 2 decline and record no charge. 50 a minute would guarantee only 16.
 */
export const HOSTED_TRAFFIC = { checkoutsPerMinute: 60, browsersPerMinute: 10 } as const;

/** The Fly_Secrets that are unset or empty, in FLY_SECRETS order. */
export function missingSecrets(env: Env): FlySecret[] {
  return FLY_SECRETS.filter((name) => {
    const value = env[name];
    return value === undefined || value === '';
  });
}

/**
 * The OTEL_EXPORTER_OTLP_HEADERS value that makes the shop's exporter send `Authorization: Bearer <token>`. The SDK
 * splits the variable on `,` and `=` and then percent-decodes each value, so the token is percent-encoded here.
 */
export function ingestHeadersValue(token: string): string {
  return `Authorization=${encodeURIComponent(`Bearer ${token}`)}`;
}

function optional(env: Env, name: string): Record<string, string> {
  const value = env[name];
  return value === undefined || value === '' ? {} : { [name]: value };
}

/**
 * The three children for the one hosted container: the demo's specs with Public_Demo forced on, the hunt server
 * reachable from outside the machine, the shop and traffic generator on loopback, and the databases in `dataDir`.
 */
export function buildHostedChildSpecs(env: Env, paths: DemoPaths, dataDir: string = DATA_DIR): ChildSpec[] {
  const ingestToken = env.SPECHUNTER_INGEST_TOKEN;
  if (ingestToken === undefined || ingestToken === '') throw new Error('SPECHUNTER_INGEST_TOKEN is not set');
  return buildChildSpecs({ ...env, SPECHUNTER_PUBLIC_DEMO: '1' }, paths).map((spec): ChildSpec => {
    switch (spec.name) {
      case 'hunt':
        return {
          ...spec,
          env: {
            ...spec.env,
            SPECHUNTER_HOST: PUBLIC_HOST,
            SPECHUNTER_PORT: String(HUNT_PORT),
            SPECHUNTER_DB_PATH: join(dataDir, 'hunt.db'),
            SPECHUNTER_TRUST_PROXY: '1',
            SPECHUNTER_INGEST_TOKEN: ingestToken,
            SPECHUNTER_RETENTION_MS: String(HOSTED_RETENTION_MS),
            SPECHUNTER_PRUNE_INTERVAL_MS: String(HOSTED_PRUNE_INTERVAL_MS),
            ...optional(env, 'SPECHUNTER_SITE_GITHUB_URL'),
            ...optional(env, 'SPECHUNTER_SITE_VIDEO_URL'),
          },
        };
      case 'shop':
        return {
          ...spec,
          env: {
            ...spec.env,
            SHOP_HOST: HOST,
            SHOP_PORT: String(SHOP_PORT),
            SHOP_DB_PATH: join(dataDir, 'shop.db'),
            OTEL_EXPORTER_OTLP_ENDPOINT: `http://${HOST}:${HUNT_PORT}`,
            OTEL_EXPORTER_OTLP_HEADERS: ingestHeadersValue(ingestToken),
          },
        };
      case 'traffic':
        return {
          ...spec,
          env: {
            ...spec.env,
            SHOP_URL: `http://${HOST}:${SHOP_PORT}`,
            TRAFFIC_CHECKOUTS_PER_MINUTE: String(HOSTED_TRAFFIC.checkoutsPerMinute),
            TRAFFIC_BROWSERS_PER_MINUTE: String(HOSTED_TRAFFIC.browsersPerMinute),
          },
        };
    }
  });
}

/** Why the launcher must not start, or undefined. Names variables, never their values. */
export function refusal(env: Env, uid: number | undefined): string | undefined {
  const missing = missingSecrets(env);
  if (missing.length > 0) {
    const verb = missing.length === 1 ? 'is' : 'are';
    return `refusing to start: ${missing.join(', ')} ${verb} not set or empty; set ${missing.length === 1 ? 'it as a Fly secret' : 'them as Fly secrets'}`;
  }
  if (uid === 0) return 'refusing to start as root; run the launcher as the node user';
  return undefined;
}

/** What the launcher says before starting the children. Names the tokens, never their values. */
export function hostedStartupMessages(dataDir: string = DATA_DIR): string[] {
  return [
    `hunt server and site: http://${PUBLIC_HOST}:${HUNT_PORT}/ (database ${join(dataDir, 'hunt.db')})`,
    `shop: http://${HOST}:${SHOP_PORT} (database ${join(dataDir, 'shop.db')})`,
    'traffic generator: sending shopper sessions to the shop',
    `${FLY_SECRETS.join(', ')} are set`,
    'Public demo is on: the Site serves the fault switches, which turn themselves off after 2 minutes.',
  ];
}

function say(line: string): void {
  process.stdout.write(`${prefixLine('hosted', line)}\n`);
}

function main(): void {
  const refused = refusal(process.env, process.getuid?.());
  if (refused !== undefined) {
    say(refused);
    process.exitCode = 1;
    return;
  }
  const paths = findDemoPaths(import.meta.url);
  const specs = buildHostedChildSpecs(process.env, paths);
  const missing = firstMissingScript(specs);
  if (missing !== undefined) {
    say(`${missing} is missing; build SpecHunter, the Site and the shop first`);
    process.exitCode = 1;
    return;
  }
  mkdirSync(DATA_DIR, { recursive: true });
  for (const line of hostedStartupMessages()) say(line);
  superviseChildren(specs, { repoDir: paths.repoDir, say });
}

if (isEntryPoint(import.meta.url)) main();

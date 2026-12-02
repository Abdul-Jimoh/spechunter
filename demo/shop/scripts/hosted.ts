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
        return { ...spec, env: { ...spec.env, SHOP_URL: `http://${HOST}:${SHOP_PORT}` } };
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

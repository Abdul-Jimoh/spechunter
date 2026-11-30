import { Client } from '@modelcontextprotocol/client';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseRequirements } from '../../../src/ears/parser.js';
import { buildChildSpecs, HOST, type ChildName, type ChildSpec } from '../scripts/demo.js';
import {
  type Child,
  HuntDb,
  pollUntil,
  repoDir,
  report,
  seconds,
  shopDir,
  startChild,
  stopChild,
  waitForLine,
} from './harness.js';

// Demo_Hunt_Config windows, as buildChildSpecs sets them.
const SETTLE_MS = 10_000;
const LOOKBACK_MS = 10_000;
const ERROR_RATE_WINDOW_MS = 30_000;

const STARTUP_TIMEOUT_MS = 30_000;
const WARMUP_MIN_MS = SETTLE_MS + LOOKBACK_MS + ERROR_RATE_WINDOW_MS;
const WARMUP_TIMEOUT_MS = 5 * 60_000;
const OPEN_TIMEOUT_MS = 90_000;
const WARMUP_SPANS = ['GET /products/:id', 'payment.charge', 'order.place', 'email.send'] as const;

const SPEC_PATH = '.kiro/specs/demo-shop/requirements.md';
const CRITERION = '6.2';
/** The heading sequence of a Bugfix_Spec: the Kiro_Bugfix_Format, then the two Extra_Sections. */
const HEADINGS = [
  '# Bugfix Requirements Document',
  '## Introduction',
  '## Bug Analysis',
  '### Current Behavior (Defect)',
  '### Expected Behavior (Correct)',
  '### Unchanged Behavior (Regression Prevention)',
  '## Evidence',
  '## Suspected Area',
];

interface ToolResult {
  isError?: boolean;
  content: { type: string; text: string }[];
}
interface WriteResult {
  status: string;
  paths: string[];
  folderPath: string;
  bugfixFolder?: string;
  specName?: string;
  criterion?: string;
}

/** Headings outside fenced blocks, in order. */
function headings(markdown: string): string[] {
  const out: string[] = [];
  let fenced = false;
  for (const line of markdown.split('\n')) {
    if (line.startsWith('```')) fenced = !fenced;
    else if (!fenced && /^#{1,6} /.test(line)) out.push(line);
  }
  return out;
}

function criterionSourceText(criterion: string): string {
  const parsed = parseRequirements({ markdown: readFileSync(join(repoDir, SPEC_PATH), 'utf8'), filePath: SPEC_PATH });
  const text = parsed.requirements.find((r) => r.metadata.requirementNumber === criterion)?.metadata.sourceText;
  if (text === undefined) throw new Error(`criterion ${criterion} not found in ${SPEC_PATH}`);
  return text;
}

describe('demo shop bugfix spec through MCP, end to end', () => {
  let tempDir: string | undefined;
  const children: Child[] = [];
  let hunt: HuntDb | undefined;
  let huntUrl = '';
  let shopUrl = '';
  let client: Client | undefined;
  let faultOn = false;
  const adminToken = randomBytes(24).toString('hex');
  const apiToken = randomBytes(24).toString('hex');
  const checkIds = new Map<string, string>();

  const killAll = () => {
    for (const child of children) if (child.exitedWith === undefined) child.proc.kill('SIGKILL');
  };
  process.once('exit', killAll);

  async function setFault(name: string, enabled: boolean): Promise<void> {
    const res = await fetch(`${shopUrl}/admin/faults/${name}`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ enabled }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { faults: Record<string, boolean> };
    expect(body.faults[name]).toBe(enabled);
    faultOn = enabled;
  }

  async function cleanUpFaultAndClient(): Promise<void> {
    if (faultOn) await setFault('payment-failure', false).catch(() => undefined);
    // Closing the transport stops the MCP child.
    await client?.close().catch(() => undefined);
    client = undefined;
  }

  function allPassing(): boolean {
    const db = hunt!;
    return [...checkIds.values()].every((id) => db.latestStatus(id) === 'pass' && db.openViolationCount(id) === 0);
  }

  beforeAll(async () => {
    // The writer reports real paths, and tmpdir() can sit behind a symlink (/var on macOS).
    tempDir = realpathSync(mkdtempSync(join(tmpdir(), 'spechunter-bugfix-e2e-')));
    const huntDbPath = join(tempDir, 'hunt.db');
    const specs = new Map(
      buildChildSpecs({ ...process.env, SPECHUNTER_API_TOKEN: apiToken }, { repoDir, shopDir }).map((spec) => [
        spec.name,
        spec,
      ]),
    );
    const specFor = (name: ChildName, env: Record<string, string>): ChildSpec => {
      const spec = specs.get(name)!;
      return { ...spec, env: { ...spec.env, ...env } };
    };
    expect(specs.get('hunt')!.env.SPECHUNTER_API_TOKEN).toBe(apiToken);

    const huntChild = startChild(specFor('hunt', { SPECHUNTER_PORT: '0', SPECHUNTER_DB_PATH: huntDbPath }));
    children.push(huntChild);
    const [, , huntPort] = await waitForLine(huntChild, /hunt listening on (\S+):(\d+)/, STARTUP_TIMEOUT_MS);
    huntUrl = `http://${HOST}:${huntPort}`;

    const shopChild = startChild(
      specFor('shop', {
        SHOP_PORT: '0',
        SHOP_DB_PATH: join(tempDir, 'shop.db'),
        SHOP_ADMIN_TOKEN: adminToken,
        OTEL_EXPORTER_OTLP_ENDPOINT: huntUrl,
      }),
    );
    children.push(shopChild);
    const [, , shopPort] = await waitForLine(shopChild, /shop listening on (\S+):(\d+)/, STARTUP_TIMEOUT_MS);
    shopUrl = `http://${HOST}:${shopPort}`;

    const trafficChild = startChild(specFor('traffic', { SHOP_URL: shopUrl }));
    children.push(trafficChild);
    const trafficStart = Date.now();
    report(`hunt on port ${huntPort}, shop on port ${shopPort}; traffic started`);

    hunt = new HuntDb(huntDbPath);
    for (const check of hunt.checks()) checkIds.set(check.criterion!, check.id);
    expect([...checkIds.keys()].sort()).toEqual(['6.1', '6.2', '6.3']);

    const db = hunt;
    await pollUntil(children, 'all three checks to pass on real traffic', WARMUP_TIMEOUT_MS, () =>
      Date.now() - trafficStart >= WARMUP_MIN_MS && WARMUP_SPANS.every((name) => db.spanCount(name) > 0) && allPassing(),
    );
    report(`warm-up done after ${seconds(Date.now() - trafficStart)} s`);
  });

  afterAll(async () => {
    process.off('exit', killAll);
    await cleanUpFaultAndClient();
    for (const name of ['traffic', 'shop', 'hunt'] as const) {
      const child = children.find((c) => c.name === name);
      if (child !== undefined) await stopChild(child);
    }
    hunt?.close();
    if (tempDir !== undefined) rmSync(tempDir, { recursive: true, force: true });
  });

  it('writes a bugfix spec for the payment-failure violation of criterion 6.2 through write_bugfix_spec', async () => {
    const db = hunt!;
    const checkId = checkIds.get(CRITERION)!;
    const baseline = db.maxViolationId();
    const bugfixDir = join(tempDir!, 'bugfix-specs');

    const onAt = Date.now();
    await setFault('payment-failure', true);
    try {
      let violationId: number | undefined;
      await pollUntil(children, `an open violation on criterion ${CRITERION}`, OPEN_TIMEOUT_MS, () => {
        violationId = db.violationsAfter(baseline).find((v) => v.check_id === checkId && v.closed_at === null)?.id;
        return violationId !== undefined;
      });
      report(`violation ${violationId} opened ${seconds(Date.now() - onAt)} s after payment-failure went on`);

      let mcpStderr = '';
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [join(repoDir, 'dist', 'mcp', 'main.js')],
        env: {
          ...getDefaultEnvironment(),
          SPECHUNTER_URL: huntUrl,
          SPECHUNTER_API_TOKEN: apiToken,
          SPECHUNTER_BUGFIX_DIR: bugfixDir,
          SPECHUNTER_REPO_DIR: repoDir,
        },
        cwd: tempDir!,
        stderr: 'pipe',
      });
      transport.stderr?.on('data', (chunk: Buffer) => (mcpStderr += chunk.toString('utf8')));
      client = new Client({ name: 'bugfix-e2e', version: '1.0.0' });
      await client.connect(transport);

      const result = (await client.callTool({
        name: 'write_bugfix_spec',
        arguments: { violationId: violationId! },
      })) as ToolResult;
      expect(result.isError, result.content[0]?.text).not.toBe(true);
      const written = JSON.parse(result.content[0]!.text) as WriteResult;
      expect(written).toMatchObject({ status: 'written', specName: 'demo-shop', criterion: CRITERION });
      const bugfixPath = written.paths.find((p) => p.endsWith(`${sep}bugfix.md`));
      expect(bugfixPath, 'bugfix.md among the written paths').toBeDefined();
      expect(relative(bugfixDir, bugfixPath!).startsWith('..'), 'bugfix.md under the temporary Bugfix_Dir').toBe(false);
      report(`write_bugfix_spec wrote ${relative(tempDir!, written.folderPath)}`);

      const bugfix = readFileSync(bugfixPath!, 'utf8');
      expect(bugfix).toContain(CRITERION);
      expect(bugfix).toContain(SPEC_PATH);
      expect(bugfix).toContain(criterionSourceText(CRITERION));
      expect(headings(bugfix)).toEqual(HEADINGS);

      const exported = db.evidenceTraceIdsWithSpans(violationId!);
      expect(exported.length, 'evidence traces the shop exported').toBeGreaterThan(0);
      expect(
        exported.some((traceId) => bugfix.includes(`"${traceId}"`)),
        'bugfix.md names an evidence trace with spans in the hunt database',
      ).toBe(true);

      // SPECHUNTER_REPO_DIR was set, so the Suspected Area lists matches from the shop's source.
      const suspectedArea = bugfix.slice(bugfix.indexOf('## Suspected Area'));
      expect(suspectedArea).toContain('demo/shop/src/');

      await client.close();
      client = undefined;
      expect(mcpStderr).not.toContain(apiToken);
      for (const child of children) expect(child.lines.join('\n')).not.toContain(apiToken);
    } finally {
      await cleanUpFaultAndClient();
    }
  });
});

import { builtinModules } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { CheckDetail, SpanView } from '../../src/api/types.js';
import { bugfixFolderName } from '../../src/bugfix/folder.js';
import type { AreaResult, ViolationReport } from '../../src/bugfix/report.js';
import { TEMPLATE } from '../../src/bugfix/template.js';
import { renderBugfixSpec } from '../../src/bugfix/writer.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const goldenDir = join(root, 'test/fixtures/bugfix-golden');

const SPEC_PATH = '.kiro/specs/demo-shop/requirements.md';
const T0 = Date.UTC(2026, 10, 28, 21, 4, 0);

const otherDemoChecks = {
  latency: { criterion: '6.1', checkId: 'req-95', requirementText: 'WHEN a shopper opens the product page, THE system SHALL respond within 2 seconds' },
  errorRate: {
    criterion: '6.2',
    checkId: 'req-96',
    requirementText: 'THE payment gateway SHALL keep the failure rate of payment gateway calls below 5% over any 30-second window',
  },
  sequence: {
    criterion: '6.3',
    checkId: 'req-97',
    requirementText: 'WHEN an order is placed, THE system SHALL send a confirmation email within 30 seconds',
  },
};

function hex(n: number, width: number): string {
  return n.toString(16).padStart(width, '0');
}

function span(i: number, spanName: string, start: number, durationMs: number, extra: Partial<SpanView> = {}): SpanView {
  return {
    traceId: hex(0xa000 + i, 32),
    spanId: hex(0xb000 + i, 16),
    spanName,
    startTime: start,
    endTime: start + durationMs,
    durationMs,
    status: 'OK',
    attributes: [],
    ...extra,
  };
}

function report(
  check: CheckDetail,
  violation: Partial<ViolationReport['violation']> & { reason: ViolationReport['violation']['reason'] },
  rest: Partial<ViolationReport> & { evidenceSpans: SpanView[]; area: AreaResult },
): ViolationReport {
  return {
    violation: {
      violationId: 7,
      checkId: check.checkId,
      ...(check.specName !== undefined && { specName: check.specName }),
      ...(check.criterion !== undefined && { criterion: check.criterion }),
      openedAt: T0,
      evidenceTraceCount: rest.evidenceSpans.length,
      evidenceSpanCount: rest.evidenceSpans.length,
      ...violation,
    },
    check,
    evidenceSpanTotal: rest.evidenceSpans.length,
    evidenceTraceIds: [...new Set(rest.evidenceSpans.map((s) => s.traceId as string))],
    missingSpanKeys: [],
    otherChecks: [],
    ...rest,
  };
}

const latencyCheck: CheckDetail = {
  checkId: 'req-95',
  shape: 'latency',
  specName: 'demo-shop',
  specPath: SPEC_PATH,
  criterion: '6.1',
  requirementText: otherDemoChecks.latency.requirementText,
  held: true,
  threshold: { shape: 'latency', maxMs: 2000, text: 'within 2 seconds' },
  bindings: [{ role: 'span', spanName: 'GET /products/:id', attributes: [] }],
  lineNumber: 95,
};

const latencyReport = report(
  latencyCheck,
  { violationId: 5, reason: '2 "GET /products/:id" span(s) exceeded 2 s; slowest took 3.4 s' },
  {
    evidenceSpans: [
      span(1, 'GET /products/:id', T0 - 9000, 2600, {
        attributes: [
          { key: 'http.response.status_code', value: 200 },
          { key: 'http.route', value: '/products/:id' },
        ],
      }),
      span(2, 'GET /products/:id', T0 - 7000, 3400),
    ],
    otherChecks: [otherDemoChecks.errorRate, otherDemoChecks.sequence],
    area: {
      kind: 'searched',
      terms: ['GET /products/:id', '/products/:id', 'products'],
      files: [{ path: 'demo/shop/src/server.ts', matches: [{ line: 88, term: '/products/:id' }] }],
      stoppedAtLimit: false,
    },
  },
);

const errorRateCheck: CheckDetail = {
  checkId: 'req-96',
  shape: 'error-rate',
  specName: 'demo-shop',
  specPath: SPEC_PATH,
  criterion: '6.2',
  requirementText: otherDemoChecks.errorRate.requirementText,
  held: true,
  threshold: { shape: 'error-rate', ceilingPercent: 5, windowMs: 30000, minRequestCount: 20, text: 'below 5% over 30-second' },
  bindings: [{ role: 'span', spanName: 'payment.charge', attributes: [] }],
  lineNumber: 96,
};

const errorRateSpans = Array.from({ length: 25 }, (_, i) =>
  span(i + 1, 'payment.charge', T0 - 30000 + i * 1000, 41, { status: i % 2 === 0 ? 'ERROR' : 'OK' }),
);

const errorRateReport = report(
  errorRateCheck,
  {
    closedAt: T0 + 60000,
    reason: `13 of 25 "payment.charge" spans failed (52%) in a 30 s window covering span ends ${new Date(T0 - 29959).toISOString()} to ${new Date(T0 - 5959).toISOString()}, above the 5% ceiling`,
  },
  {
    evidenceSpans: errorRateSpans,
    otherChecks: [otherDemoChecks.latency, otherDemoChecks.sequence],
    area: { kind: 'no-repo-dir', terms: ['payment.charge'] },
  },
);

const sequenceCheck: CheckDetail = {
  checkId: 'req-97',
  shape: 'sequence',
  specName: 'demo-shop',
  specPath: SPEC_PATH,
  criterion: '6.3',
  requirementText: otherDemoChecks.sequence.requirementText,
  held: true,
  threshold: { shape: 'sequence', windowMs: 30000, correlationAttribute: 'order.id', text: 'within 30 seconds' },
  bindings: [
    { role: 'trigger', spanName: 'order.place', attributes: [], correlationAttribute: 'order.id' },
    {
      role: 'response',
      spanName: 'email.send',
      attributes: [{ key: 'email.template', value: 'order-confirmation' }],
      correlationAttribute: 'order.id',
    },
  ],
  lineNumber: 97,
};

const sequenceReport = report(
  sequenceCheck,
  { violationId: 9, reason: '2 "order.place" span(s) had no "email.send" span within 30 s sharing order.id' },
  {
    evidenceSpans: [
      span(1, 'order.place', T0 - 40000, 12, { attributes: [{ key: 'order.id', value: 'ord-1' }] }),
      span(2, 'order.place', T0 - 35000, 15),
    ],
    evidenceSpanTotal: 2,
    missingSpanKeys: [{ traceId: hex(0xa001, 32), spanId: hex(0xc001, 16) }, { traceId: hex(0xa003, 32), spanId: hex(0xc003, 16) }],
    otherChecks: [otherDemoChecks.latency, otherDemoChecks.errorRate],
    area: { kind: 'searched', terms: ['order.place', 'email.send'], files: [], stoppedAtLimit: false },
  },
);

function file(rendered: ReturnType<typeof renderBugfixSpec>, name: 'bugfix.md' | '.config.kiro'): string {
  const found = rendered.files.find((f) => f.name === name);
  if (found === undefined) throw new Error(`no ${name}`);
  return found.content;
}

function golden(name: string, fileName: string): string {
  return readFileSync(join(goldenDir, name, fileName), 'utf8');
}

describe('renderBugfixSpec golden files', () => {
  const cases = [
    ['latency', latencyReport, 'fix-demo-shop-6-1-violation-5'],
    ['error-rate', errorRateReport, 'fix-demo-shop-6-2-violation-7'],
    ['sequence', sequenceReport, 'fix-demo-shop-6-3-violation-9'],
  ] as const;

  for (const [name, input, folder] of cases) {
    it(`renders the ${name} report`, () => {
      const rendered = renderBugfixSpec(input);
      expect(rendered.folder).toBe(folder);
      expect(file(rendered, 'bugfix.md')).toBe(golden(name, 'bugfix.md'));
      expect(file(rendered, '.config.kiro')).toBe(golden(name, '.config.kiro'));
    });
  }

  it('writes exactly bugfix.md and .config.kiro, never design.md or tasks.md', () => {
    for (const [, input] of cases) {
      expect(renderBugfixSpec(input).files.map((f) => f.name)).toEqual(['bugfix.md', '.config.kiro']);
    }
  });

  it('uses \\n line endings and ends with exactly one newline', () => {
    for (const [, input] of cases) {
      for (const { content } of renderBugfixSpec(input).files) {
        expect(content).not.toContain('\r');
        expect(content.endsWith('\n')).toBe(true);
        expect(content.endsWith('\n\n')).toBe(false);
      }
    }
  });
});

describe('renderBugfixSpec sections', () => {
  it('states an open violation with its opening time', () => {
    expect(file(renderBugfixSpec(latencyReport), 'bugfix.md')).toContain(
      'It opened at 2026-11-28T21:04:00.000Z and was open when this spec was written.',
    );
  });

  it('states a closed violation with its opening and closing times', () => {
    expect(file(renderBugfixSpec(errorRateReport), 'bugfix.md')).toContain(
      'It opened at 2026-11-28T21:04:00.000Z and closed at 2026-11-28T21:05:00.000Z, before this spec was written.',
    );
  });

  it('says the area is unknown when no source directory is configured', () => {
    const md = file(renderBugfixSpec(errorRateReport), 'bugfix.md');
    expect(md).toContain(TEMPLATE.area.noRepoDir);
    expect(md).not.toContain(TEMPLATE.area.noMatch);
  });

  it('says the area is unknown when the source directory has no match', () => {
    const md = file(renderBugfixSpec(sequenceReport), 'bugfix.md');
    expect(md).toContain(TEMPLATE.area.noMatch);
    expect(md).not.toContain(TEMPLATE.area.noRepoDir);
  });

  it('writes the single fallback Unchanged line when the spec has no other check', () => {
    const md = file(renderBugfixSpec({ ...latencyReport, otherChecks: [] }), 'bugfix.md');
    expect(md).toContain(
      '3.1 WHEN any other requirement of the demo-shop spec applies THEN the system SHALL CONTINUE TO meet it',
    );
    expect(md).not.toContain('3.2 ');
  });

  it('gives the same prose when the reason does not parse, with measured null', () => {
    const plain = file(renderBugfixSpec(latencyReport), 'bugfix.md');
    const odd = file(renderBugfixSpec({ ...latencyReport, violation: { ...latencyReport.violation, reason: 'edited' } }), 'bugfix.md');
    const prose = (md: string) => md.slice(0, md.indexOf(TEMPLATE.evidenceLabel));
    expect(prose(odd)).toBe(prose(plain));
    expect(odd).toContain('"measured": null');
  });
});

describe('bugfixFolderName', () => {
  it('builds the folder from Spec_Name, criterion and Violation_Id', () => {
    expect(bugfixFolderName('demo-shop', '6.2', 7)).toBe('fix-demo-shop-6-2-violation-7');
  });

  it('reduces the Spec_Name to lowercase letters, digits and hyphens', () => {
    expect(bugfixFolderName('Team A/Shop_v2', '1.10', 3)).toBe('fix-team-a-shop-v2-1-10-violation-3');
    expect(bugfixFolderName('--x--', '1.1', 1)).toBe('fix-x-1-1-violation-1');
  });

  it('cuts the Spec_Name to 64 characters without a trailing hyphen', () => {
    const name = 'a'.repeat(63) + '-b' + 'c'.repeat(10);
    expect(bugfixFolderName(name, '1.1', 1)).toBe(`fix-${'a'.repeat(63)}-1-1-violation-1`);
  });

  it('uses spec for an empty or missing Spec_Name', () => {
    expect(bugfixFolderName('', '6.2', 7)).toBe('fix-spec-6-2-violation-7');
    expect(bugfixFolderName('///', '6.2', 7)).toBe('fix-spec-6-2-violation-7');
    expect(bugfixFolderName(undefined, '6.2', 7)).toBe('fix-spec-6-2-violation-7');
  });

  it('uses unnumbered for a missing criterion', () => {
    expect(bugfixFolderName('demo-shop', undefined, 7)).toBe('fix-demo-shop-unnumbered-violation-7');
  });
});

describe('renderer import graph', () => {
  const IMPORT = /^\s*(?:import|export)\s(?:type\s)?[^'"]*?from\s+['"]([^'"]+)['"]|^\s*import\s+['"]([^'"]+)['"]/gm;
  const builtins = new Set(builtinModules);

  function runtimeImports(path: string): string[] {
    const source = readFileSync(path, 'utf8');
    const out: string[] = [];
    for (const m of source.matchAll(IMPORT)) {
      // Type-only imports are erased and load nothing.
      if (/^\s*(?:import|export)\s+type\s/.test(m[0])) continue;
      out.push((m[1] ?? m[2]) as string);
    }
    return out;
  }

  it('reaches no node module except node:crypto from spec-id.ts', () => {
    const seen = new Set<string>();
    const nodeImports: string[] = [];
    const stack = ['src/bugfix/writer.ts', 'src/bugfix/template.ts', 'src/bugfix/folder.ts'].map((p) => join(root, p));
    while (stack.length > 0) {
      const path = stack.pop() as string;
      if (seen.has(path)) continue;
      seen.add(path);
      for (const spec of runtimeImports(path)) {
        if (spec.startsWith('.')) {
          const target = resolve(dirname(path), spec.replace(/\.js$/, '.ts'));
          expect(existsSync(target), `${spec} from ${path}`).toBe(true);
          stack.push(target);
        } else if (spec.startsWith('node:') || builtins.has(spec)) {
          nodeImports.push(`${relative(root, path)} -> ${spec}`);
        }
      }
    }
    expect(seen.has(join(root, 'src/bugfix/spec-id.ts'))).toBe(true);
    expect(nodeImports).toEqual(['src/bugfix/spec-id.ts -> node:crypto']);
  });
});

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { handleApiRequest, type ApiDeps } from '../../src/api/handler.js';
import type { BindingView, SpanView, TelemetryString, TelemetryValue, ViolationDetail } from '../../src/api/types.js';
import { buildViolationReport } from '../../src/bugfix/report.js';
import { SPAN_LISTING_LIMIT, TEMPLATE } from '../../src/bugfix/template.js';
import { renderBugfixSpec } from '../../src/bugfix/writer.js';
import type { AttributeValue, CompiledCheck, SpanBinding } from '../../src/checks/types.js';
import type { TraceSpan } from '../../src/evaluator/types.js';
import { INJECTION_MARKER_PATTERN, seedPlanArb, seedStore } from './arbitraries.js';

// Feature: bugfix-and-mcp, Property 10: Only allow-listed attributes leave SpecHunter, capped
// **Validates: Requirements 8.2, 9.1, 9.2, 9.5, 9.8**

const TOKEN = 'allowlist-token';
const CAP = 256;
const FIXED_KEYS = ['http.route', 'http.response.status_code'];

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const keyOf = (k: { traceId: string; spanId: string }): string => `${k.traceId}/${k.spanId}`;
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The Value_Cap as the glossary states it, written independently of the guard. */
function expectedCap(value: string): TelemetryString {
  const points = Array.from(value);
  return points.length <= CAP ? value : { truncated: true, value: points.slice(0, CAP).join(''), originalLength: points.length };
}

function expectedValue(value: AttributeValue): TelemetryValue {
  return typeof value === 'string' ? expectedCap(value) : value;
}

function addBindingKeys(binding: SpanBinding, into: Set<string>): void {
  for (const filter of binding.attributes ?? []) into.add(filter.key);
  if (binding.errorCondition) into.add(binding.errorCondition.attribute);
  if (binding.correlationAttribute !== undefined) into.add(binding.correlationAttribute);
}

/** Allowed_Attributes of one check, from the glossary: binding keys plus the two fixed keys. */
function allowedOf(check: CompiledCheck): Set<string> {
  const allowed = new Set(FIXED_KEYS);
  if (check.type === 'sequence') {
    addBindingKeys(check.triggerEvent, allowed);
    addBindingKeys(check.responseEvent, allowed);
  } else {
    addBindingKeys(check.spanBinding, allowed);
    if (check.type === 'error-rate' && check.errorCondition) allowed.add(check.errorCondition.attribute);
  }
  return allowed;
}

/** What the report can know from the served binding views (decision of task 9.7). */
function allowedOfViews(bindings: readonly BindingView[]): Set<string> {
  const allowed = new Set(FIXED_KEYS);
  for (const b of bindings) {
    for (const f of b.attributes) allowed.add(f.key);
    if (b.errorCondition) allowed.add(b.errorCondition.attribute);
    if (b.correlationAttribute !== undefined) allowed.add(b.correlationAttribute);
  }
  return allowed;
}

/** The span as it should be served under `allowed`. */
function expectedView(span: TraceSpan, allowed: ReadonlySet<string>): Pick<SpanView, 'spanName' | 'status' | 'attributes'> {
  const keys = Object.keys(span.attributes).filter((k) => allowed.has(k)).sort(compareText);
  return {
    spanName: expectedCap(span.spanName),
    status: expectedCap(span.status ?? 'UNSET'),
    attributes: keys.map((key) => ({ key: expectedCap(key), value: expectedValue(span.attributes[key]!) })),
  };
}

/** Every string is within the Value_Cap and every truncation marker is well formed. */
function expectCapped(value: unknown, stats: { truncated: number }): void {
  if (typeof value === 'string') {
    expect(Array.from(value).length).toBeLessThanOrEqual(CAP);
    return;
  }
  if (Array.isArray(value)) {
    for (const v of value) expectCapped(v, stats);
    return;
  }
  if (value !== null && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if ('truncated' in obj) {
      expect(Object.keys(obj)).toEqual(['truncated', 'value', 'originalLength']);
      expect(obj.truncated).toBe(true);
      expect(Array.from(obj.value as string).length).toBe(CAP);
      expect(obj.originalLength).toBeGreaterThan(CAP);
      stats.truncated++;
      return;
    }
    for (const v of Object.values(obj)) expectCapped(v, stats);
  }
}

/** Every attribute key in a list of served spans is an allowed key, written in full. */
function expectAllowedKeys(spans: readonly { attributes: readonly { key: unknown }[] }[], allowed: ReadonlySet<string>): void {
  for (const span of spans) {
    for (const { key } of span.attributes) {
      expect(typeof key).toBe('string');
      expect(allowed.has(key as string)).toBe(true);
    }
  }
}

/** Markers of the attribute keys and values `allowed` drops from these spans. */
function droppedMarkers(spans: readonly TraceSpan[], allowed: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const span of spans) {
    for (const [key, value] of Object.entries(span.attributes)) {
      if (allowed.has(key)) continue;
      for (const text of [key, typeof value === 'string' ? value : '']) {
        const m = INJECTION_MARKER_PATTERN.exec(text);
        if (m !== null && m.index === 0) out.push(m[0]);
      }
    }
  }
  return out;
}

function evidenceBlock(md: string): Record<string, Json> {
  const lines = md.split('\n');
  const label = lines.indexOf(TEMPLATE.evidenceLabel);
  expect(label).toBeGreaterThan(-1);
  const open = lines.indexOf(TEMPLATE.fenceOpen, label);
  const close = lines.indexOf(TEMPLATE.fenceClose, open + 1);
  return JSON.parse(lines.slice(open + 1, close).join('\n')) as Record<string, Json>;
}

const planArb = seedPlanArb({ adversarial: true, maxSpans: 25, maxEvidencePerStep: 8 });

describe('Property 10: only allow-listed attributes leave SpecHunter, capped', () => {
  it('holds for the violation detail, the trace page, the Violation_Report and the rendered Bugfix_Spec', () => {
    const stats = { truncated: 0, dropped: 0, kept: 0, reportStricter: 0, details: 0, traces: 0 };
    fc.assert(
      fc.property(planArb, (plan) => {
        const seeded = seedStore(plan);
        try {
          const deps: ApiDeps = {
            reader: seeded.store.reader,
            heldChecks: () => seeded.heldChecks,
            apiToken: TOKEN,
            cwd: '/abs/repo',
            log: { info: () => {}, error: () => {} },
          };
          const get = (url: string) => handleApiRequest({ method: 'GET', url, authorization: `Bearer ${TOKEN}` }, deps);
          // Compared with what the store holds, which writes a lone surrogate back as U+FFFD.
          const traceIds = [...new Set(plan.spans.map((s) => s.traceId))];
          const held = traceIds.flatMap((t) => seeded.store.reader.traceSpansPage(t, undefined, 10_000));
          expect(held).toHaveLength(plan.spans.length);
          const stored = new Map(held.map((s) => [keyOf(s), s]));
          const checks = new Map(plan.checks.map((c) => [c.id, c]));

          for (const violation of seeded.violations()) {
            const response = get(`/api/v1/violations/${violation.id}`);
            expect(response.status).toBe(200);
            const detail = JSON.parse(response.body) as ViolationDetail;
            stats.details++;
            const check = checks.get(violation.checkId)!;
            const allowed = allowedOf(check);
            const evidence = violation.evidenceSpanKeys.filter((k) => stored.has(keyOf(k))).map((k) => stored.get(keyOf(k))!);

            // Violation detail: allowed keys only, every value as stored or cut with its length.
            expectCapped(detail, stats);
            expectAllowedKeys(detail.evidenceSpans, allowed);
            expect(detail.violation.reason).toEqual(expectedCap(violation.reason));
            for (const span of detail.evidenceSpans) {
              const src = stored.get(keyOf(span as { traceId: string; spanId: string }))!;
              expect(src).toBeDefined();
              expect({ spanName: span.spanName, status: span.status, attributes: span.attributes }).toEqual(expectedView(src, allowed));
              stats.kept += span.attributes.length;
            }
            const leaked = droppedMarkers(evidence, allowed);
            stats.dropped += leaked.length;
            for (const marker of leaked) expect(response.body).not.toContain(marker);

            // Violation_Report: re-guarded from the detail; may drop more than the API, never less.
            const report = buildViolationReport(detail, [], { kind: 'no-repo-dir', terms: [] });
            expectCapped(report, stats);
            expectAllowedKeys(report.evidenceSpans, allowed);
            expect(report.evidenceSpans).toHaveLength(detail.evidenceSpans.length);
            // Every seeded check is saved, so the detail always describes it.
            if (!('bindings' in detail.check)) throw new Error(`check ${violation.checkId} not described`);
            const viewAllowed = allowedOfViews(detail.check.bindings);
            report.evidenceSpans.forEach((span, i) => {
              const served = detail.evidenceSpans[i]!;
              expect(span.attributes).toEqual(served.attributes.filter((a) => viewAllowed.has(a.key as string)));
              if (span.attributes.length < served.attributes.length) stats.reportStricter++;
            });

            // Rendered Bugfix_Spec: the evidence block lists exactly the report's attributes.
            const md = renderBugfixSpec(report).files.find((f) => f.name === 'bugfix.md')!.content;
            const block = evidenceBlock(md);
            expectCapped(block, stats);
            const listed = block.spans as { attributes: { key: Json; value: Json }[] }[];
            expect(listed).toHaveLength(Math.min(SPAN_LISTING_LIMIT, report.evidenceSpans.length));
            expectAllowedKeys(listed, allowed);
            listed.forEach((span, i) => expect(span.attributes).toEqual(report.evidenceSpans[i]!.attributes));
            for (const marker of leaked) expect(md).not.toContain(marker);
          }

          // Trace page: attributes reduced to the union over the Held_Checks.
          const traceAllowed = new Set<string>();
          for (const c of seeded.heldChecks) for (const k of allowedOf(c)) traceAllowed.add(k);
          for (const traceId of traceIds) {
            const response = get(`/api/v1/traces/${traceId}?limit=500`);
            expect(response.status).toBe(200);
            const page = JSON.parse(response.body) as { items: SpanView[]; nextCursor?: string };
            stats.traces++;
            const inTrace = held.filter((s) => s.traceId === traceId);
            expect(page.items).toHaveLength(inTrace.length);
            expectCapped(page, stats);
            expectAllowedKeys(page.items, traceAllowed);
            for (const span of page.items) {
              const src = stored.get(keyOf(span as { traceId: string; spanId: string }))!;
              expect({ spanName: span.spanName, status: span.status, attributes: span.attributes }).toEqual(
                expectedView(src, traceAllowed),
              );
            }
            for (const marker of droppedMarkers(inTrace, traceAllowed)) expect(response.body).not.toContain(marker);
          }
        } finally {
          seeded.store.close();
        }
      }),
      { numRuns: 100 },
    );
    // The runs reached the cases the property is about.
    expect(stats.details).toBeGreaterThan(0);
    expect(stats.traces).toBeGreaterThan(0);
    expect(stats.truncated).toBeGreaterThan(0);
    expect(stats.dropped).toBeGreaterThan(0);
    expect(stats.kept).toBeGreaterThan(0);
  });
});

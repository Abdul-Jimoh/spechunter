import type { CheckDetail, SpanView, TelemetryString, TelemetryValue } from '../api/types.js';
import { parseRequirementStatement } from '../ears/parser.js';
import type { RequirementClauses } from '../ears/types.js';
import { formatDuration } from '../evaluator/reference.js';
import { capValue } from '../evidence/guard.js';
import { evidenceJson, type EvidenceValue } from '../evidence/literal.js';
import { bugfixFolderName } from './folder.js';
import { parseReason } from './reason.js';
import type { AreaResult, ViolationReport } from './report.js';
import { specIdFor } from './spec-id.js';
import { SPAN_LISTING_LIMIT, TEMPLATE } from './template.js';

export interface RenderedBugfixSpec {
  /** The Bugfix_Folder. */
  folder: string;
  files: { name: 'bugfix.md' | '.config.kiro'; content: string }[];
}

type Parsed = { clauses: RequirementClauses } | undefined;

function parse(text: string, lineNumber: number | undefined): Parsed {
  const result = parseRequirementStatement(text, lineNumber ?? 1);
  return 'clauses' in result ? { clauses: result.clauses } : undefined;
}

function firstCondition(clauses: RequirementClauses): string | undefined {
  return clauses.when ?? clauses.if ?? clauses.while ?? clauses.where;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

/** The condition of the violated check's Criterion_Lines. */
function violatedCondition(check: CheckDetail, parsed: Parsed): string {
  if (parsed === undefined) return TEMPLATE.conditions.unparsed;
  const condition = firstCondition(parsed.clauses);
  if (condition !== undefined) return condition;
  const { system } = parsed.clauses;
  switch (check.shape) {
    case 'latency':
      return TEMPLATE.conditions.latencyUbiquitous(system);
    case 'error-rate':
      return TEMPLATE.conditions.errorRateUbiquitous(system);
    case 'sequence':
      return TEMPLATE.conditions.sequenceUbiquitous;
  }
}

function introduction(report: ViolationReport, parsed: Parsed, condition: string): string[] {
  const { violation, check } = report;
  const state =
    violation.closedAt === undefined
      ? TEMPLATE.intro.openState(iso(violation.openedAt))
      : TEMPLATE.intro.closedState(iso(violation.openedAt), iso(violation.closedAt));
  const response = parsed?.clauses.response ?? check.requirementText;
  const system = parsed?.clauses.system ?? 'system';
  const t = check.threshold;
  let bugCondition: string;
  let unchanged: string;
  switch (t.shape) {
    case 'latency':
      bugCondition = TEMPLATE.bugCondition.latency(condition, formatDuration(t.maxMs));
      unchanged = TEMPLATE.bugCondition.unchangedCase;
      break;
    case 'error-rate':
      bugCondition = TEMPLATE.bugCondition.errorRate(system, t.minRequestCount, formatDuration(t.windowMs), t.ceilingPercent);
      unchanged = TEMPLATE.bugCondition.unchangedWindow;
      break;
    case 'sequence':
      bugCondition = TEMPLATE.bugCondition.sequence(condition, formatDuration(t.windowMs), response);
      unchanged = TEMPLATE.bugCondition.unchangedCase;
      break;
  }
  return [
    TEMPLATE.headings.introduction,
    [
      TEMPLATE.intro.recorded(violation.violationId, check.criterion, check.specName),
      state,
      TEMPLATE.intro.evidencePointer,
    ].join(' '),
    TEMPLATE.intro.violatedRequirement(check.criterion, check.specPath, check.lineNumber),
    TEMPLATE.intro.quote(check.requirementText),
    `${TEMPLATE.bugConditionPrefix} ${bugCondition} ${unchanged}`,
  ];
}

function currentLine(check: CheckDetail, condition: string, listed: number): string {
  const t = check.threshold;
  let observed: string;
  switch (t.shape) {
    case 'latency':
      observed = TEMPLATE.observed.latency(formatDuration(t.maxMs), listed);
      break;
    case 'error-rate':
      observed = TEMPLATE.observed.errorRate(t.ceilingPercent, formatDuration(t.windowMs), listed);
      break;
    case 'sequence':
      observed = TEMPLATE.observed.sequence(formatDuration(t.windowMs), listed);
      break;
  }
  return TEMPLATE.lineForms.current(1, condition, observed);
}

function unchangedLines(report: ViolationReport): string[] {
  if (report.otherChecks.length === 0) {
    return [
      TEMPLATE.lineForms.unchanged(
        1,
        TEMPLATE.unchanged.fallbackCondition(report.check.specName),
        TEMPLATE.unchanged.fallbackResponse,
      ),
    ];
  }
  return report.otherChecks.map((other, i) => {
    const parsed = parse(other.requirementText, undefined);
    const condition =
      parsed === undefined
        ? TEMPLATE.conditions.unparsed
        : (firstCondition(parsed.clauses) ?? TEMPLATE.conditions.otherUbiquitous(parsed.clauses.system));
    const response = parsed?.clauses.response ?? other.requirementText;
    return TEMPLATE.lineForms.unchanged(i + 1, condition, `${response} ${TEMPLATE.unchanged.criterionSuffix(other.criterion)}`);
  });
}

// Capped values compare by their written form, so a cut value and its marker count as one identity.
function identity(value: TelemetryString): string {
  return evidenceJson(value);
}

function sameKey(a: TelemetryString, b: TelemetryString): boolean {
  return identity(a) === identity(b);
}

function correlationOf(span: SpanView, key: string): EvidenceValue {
  const capped = capValue(key);
  const attr = span.attributes.find((a) => sameKey(a.key, capped));
  return { key, value: attr === undefined ? null : (attr.value as TelemetryValue) };
}

function thresholdBlock(check: CheckDetail): EvidenceValue {
  const t = check.threshold;
  switch (t.shape) {
    case 'latency':
      return { maxMs: t.maxMs };
    case 'error-rate':
      return { ceilingPercent: t.ceilingPercent, windowMs: t.windowMs, minRequestCount: t.minRequestCount };
    case 'sequence':
      return { windowMs: t.windowMs, correlationAttribute: t.correlationAttribute };
  }
}

function measuredBlock(report: ViolationReport): EvidenceValue {
  const { reason } = report.violation;
  // A cut reason is not the evaluator's text any more, so no number is read from it.
  if (typeof reason !== 'string') return null;
  const parsed = parseReason(reason, report.check.shape);
  if (parsed.shape === 'unknown') return null;
  const { shape: _shape, ...measured } = parsed;
  return measured;
}

function evidenceSection(report: ViolationReport, listedSpans: SpanView[]): string[] {
  const { check } = report;
  const t = check.threshold;

  const traceLabels = new Map<string, string>();
  const traces: EvidenceValue[] = [];
  const traceLabel = (traceId: TelemetryString): string => {
    const id = identity(traceId);
    let label = traceLabels.get(id);
    if (label === undefined) {
      label = `trace ${traceLabels.size + 1}`;
      traceLabels.set(id, label);
      traces.push({ label, traceId });
    }
    return label;
  };

  const spans = listedSpans.map((span, i): EvidenceValue => {
    const trace = traceLabel(span.traceId);
    return {
      label: `span ${i + 1}`,
      trace,
      traceId: span.traceId,
      spanId: span.spanId,
      spanName: span.spanName,
      startTime: span.startTime,
      endTime: span.endTime,
      durationMs: span.durationMs,
      ...(t.shape === 'latency' && { thresholdMs: t.maxMs }),
      ...(t.shape === 'sequence' && { windowMs: t.windowMs }),
      ...(t.shape === 'sequence' &&
        t.correlationAttribute !== undefined && { correlation: correlationOf(span, t.correlationAttribute) }),
      status: span.status,
      attributes: span.attributes.map((a) => ({ key: a.key, value: a.value })),
    };
  });
  const missingSpanKeys = report.missingSpanKeys.map(
    (key): EvidenceValue => ({ trace: traceLabel(key.traceId), traceId: key.traceId, spanId: key.spanId }),
  );

  const block: EvidenceValue = {
    threshold: thresholdBlock(check),
    measured: measuredBlock(report),
    reason: report.violation.reason,
    traces,
    spans,
    missingSpanKeys,
  };

  let thresholdLine: string;
  switch (t.shape) {
    case 'latency':
      thresholdLine = TEMPLATE.evidence.threshold.latency(formatDuration(t.maxMs));
      break;
    case 'error-rate':
      thresholdLine = TEMPLATE.evidence.threshold.errorRate(t.ceilingPercent, formatDuration(t.windowMs), t.minRequestCount);
      break;
    case 'sequence':
      thresholdLine = TEMPLATE.evidence.threshold.sequence(formatDuration(t.windowMs), t.correlationAttribute !== undefined);
      break;
  }

  const listed = listedSpans.length;
  const total = Math.max(report.evidenceSpanTotal, listed);
  let countLine: string =
    listed === 0
      ? TEMPLATE.evidence.listingNone
      : listed === total
        ? TEMPLATE.evidence.listingAll(total)
        : TEMPLATE.evidence.listingSome(listed, total);
  if (report.missingSpanKeys.length > 0) countLine += ' ' + TEMPLATE.evidence.missing(report.missingSpanKeys.length);

  return [TEMPLATE.headings.evidence, thresholdLine, countLine, fenced(TEMPLATE.evidenceLabel, block)];
}

function fenced(label: string, value: EvidenceValue): string {
  return [label, '', TEMPLATE.fenceOpen, evidenceJson(value, 2), TEMPLATE.fenceClose].join('\n');
}

function areaSection(area: AreaResult): string[] {
  const out: string[] = [TEMPLATE.headings.suspectedArea];
  if (area.kind === 'no-repo-dir') {
    out.push(TEMPLATE.area.noRepoDir, fenced(TEMPLATE.areaLabel, { terms: area.terms }));
    return out;
  }
  let sentence: string = area.files.length === 0 ? TEMPLATE.area.noMatch : TEMPLATE.area.searched;
  if (area.stoppedAtLimit) sentence += ' ' + TEMPLATE.area.stoppedAtLimit;
  out.push(
    sentence,
    fenced(TEMPLATE.areaLabel, {
      terms: area.terms,
      files: area.files.map((file) => ({
        path: file.path,
        matches: file.matches.map((m) => ({ line: m.line, term: m.term })),
      })),
      stoppedAtLimit: area.stoppedAtLimit,
    }),
  );
  return out;
}

/** Renders a Violation_Report into the files of a Bugfix_Spec. Pure: reads only its argument (10.6). */
export function renderBugfixSpec(report: ViolationReport): RenderedBugfixSpec {
  const { check, violation } = report;
  const parsed = parse(check.requirementText, check.lineNumber);
  const condition = violatedCondition(check, parsed);
  const listedSpans = report.evidenceSpans.slice(0, SPAN_LISTING_LIMIT);
  const expectedResponse = parsed?.clauses.response ?? check.requirementText;

  const blocks = [
    TEMPLATE.headings.title,
    ...introduction(report, parsed, condition),
    TEMPLATE.headings.analysis,
    TEMPLATE.headings.current,
    currentLine(check, condition, listedSpans.length),
    TEMPLATE.headings.expected,
    TEMPLATE.lineForms.expected(1, condition, expectedResponse),
    TEMPLATE.headings.unchanged,
    ...unchangedLines(report),
    ...evidenceSection(report, listedSpans),
    ...areaSection(report.area),
  ];
  const bugfixMd = blocks.join('\n\n') + '\n';

  const config =
    `{"specId": "${specIdFor(violation.violationId, check.checkId)}", ` +
    `"workflowType": "${TEMPLATE.config.workflowType}", "specType": "${TEMPLATE.config.specType}"}\n`;

  return {
    folder: bugfixFolderName(check.specName, check.criterion, violation.violationId),
    files: [
      { name: 'bugfix.md', content: bugfixMd },
      { name: '.config.kiro', content: config },
    ],
  };
}

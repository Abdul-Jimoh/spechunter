import type { CheckDetail, CheckItem, ViolationDetail } from '../api/types.js';
import { searchArea } from './area-search.js';
import { buildViolationReport, UnknownCheckError } from './report.js';
import { searchTerms } from './terms.js';
import { writeBugfixFiles, type WriteOutcome } from './write-files.js';
import { renderBugfixSpec, type RenderedBugfixSpec } from './writer.js';

/** Where the Violation and its sibling checks are read from: the HuntApiClient, or the API views in process. */
export interface ReportSource {
  violationDetail(id: number): Promise<ViolationDetail>;
  /** Every check of the Spec_Name, following `nextCursor` to the end. */
  checksOfSpec(specName: string): Promise<CheckItem[]>;
}

export type GenerateOutcome = WriteOutcome & { folder?: string; specName?: string; criterion?: string };

/**
 * Reads the Violation, searches the suspected area and renders the Bugfix_Spec, writing no file. The Site's
 * Rendered_Spec and `generateBugfixSpec` both go through here, so they build the same Violation_Report.
 *
 * Throws `UnknownCheckError` when the Violation's check has no stored definition, before any search.
 */
export async function renderBugfixFor(
  violationId: number,
  source: ReportSource,
  repoDir: string | undefined,
): Promise<{ rendered: RenderedBugfixSpec; check: CheckDetail }> {
  const detail = await source.violationDetail(violationId);
  const check = detail.check;
  if (!('bindings' in check)) throw new UnknownCheckError(check.checkId);
  const specChecks = check.specName === undefined ? [] : await source.checksOfSpec(check.specName);
  const area = await searchArea(repoDir, searchTerms(check));
  return { rendered: renderBugfixSpec(buildViolationReport(detail, specChecks, area)), check };
}

/**
 * Reads the Violation, searches the suspected area, renders the Bugfix_Spec and writes it.
 *
 * Throws `UnknownCheckError` when the Violation's check has no stored definition, before any search or write,
 * so callers can report "check <id> has no stored definition" as a failure of that Violation. Errors from the
 * source and from writing propagate unchanged.
 */
export async function generateBugfixSpec(
  violationId: number,
  source: ReportSource,
  options: { bugfixDir: string; repoDir?: string; overwrite: boolean; spechunterRoot: string },
): Promise<GenerateOutcome> {
  const { rendered, check } = await renderBugfixFor(violationId, source, options.repoDir);
  const outcome = await writeBugfixFiles(rendered, {
    bugfixDir: options.bugfixDir,
    overwrite: options.overwrite,
    spechunterRoot: options.spechunterRoot,
  });
  return {
    ...outcome,
    folder: rendered.folder,
    ...(check.specName !== undefined && { specName: check.specName }),
    ...(check.criterion !== undefined && { criterion: check.criterion }),
  };
}

import type { ReportSource } from '../bugfix/generate.js';
import type { CompiledCheck } from '../checks/types.js';
import type { CheckItem } from './types.js';
import { checkItem, checkOrderKey, compareChecks, violationDetail, type ViewContext } from './views.js';

/**
 * A ReportSource over the API view functions in process, so Auto_Bugfix and the Site's Rendered_Spec read what
 * the Hunt_API would serve.
 */
export function viewReportSource(context: () => ViewContext & { checks: readonly CompiledCheck[] }): ReportSource {
  return {
    async violationDetail(id) {
      const ctx = context();
      const row = ctx.reader.violation(id);
      if (row === undefined) throw new Error(`violation ${id} not found`);
      return violationDetail(row, ctx);
    },
    async checksOfSpec(specName) {
      const ctx = context();
      return ctx.checks
        .map((check) => ({ check, key: checkOrderKey(check) }))
        .filter(({ key }) => key.specName === specName)
        .sort((a, b) => compareChecks(a.key, b.key))
        .map(({ check }): CheckItem => checkItem(check, ctx.reader, ctx.cwd));
    },
  };
}

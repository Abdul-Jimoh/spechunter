import type { CheckDetail } from '../api/types.js';
import type { SpanBinding } from '../checks/types.js';

const METHOD_FORM = /^[A-Z]+ (\/.*)$/s;
const PLACEHOLDER_START = new Set([':', '{', '[', '*']);

/** The Route_Binding of a binding: its `http.route` filter value, else the path of a `<METHOD> /path` span name. */
export function routeBinding(binding: Pick<SpanBinding, 'spanName' | 'attributes'>): string | undefined {
  const filter = binding.attributes?.find((f) => f.key === 'http.route' && typeof f.value === 'string');
  // An empty route would match every line of every file, so it is no route at all.
  if (typeof filter?.value === 'string' && filter.value !== '') return filter.value;
  return METHOD_FORM.exec(binding.spanName)?.[1];
}

/** The Route_Segment of a route: its last non-empty segment that is not a placeholder. */
export function routeSegment(route: string): string | undefined {
  const segments = route.split('/').filter((s) => s !== '' && !PLACEHOLDER_START.has(s[0] as string));
  return segments.at(-1);
}

/** The Search_Terms of a check: bound span names, then Route_Bindings, then Route_Segments, without duplicates. */
export function searchTerms(check: Pick<CheckDetail, 'bindings'>): string[] {
  const names = check.bindings.map((b) => b.spanName);
  const routes = check.bindings.map(routeBinding).filter((r): r is string => r !== undefined);
  const segments = routes.map(routeSegment).filter((s): s is string => s !== undefined);
  return [...new Set([...names, ...routes, ...segments])];
}

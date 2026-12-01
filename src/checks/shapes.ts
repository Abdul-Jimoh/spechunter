import type { CompiledCheck } from './types.js';

// A Record so that adding a shape to CompiledCheck without listing it here fails to compile.
const SHAPES: Record<CompiledCheck['type'], true> = { latency: true, 'error-rate': true, sequence: true };

/** Every check shape the compiler produces. The Site_Build reads this list for the Site_Facts (interface 16.3). */
export const CHECK_SHAPES: readonly CompiledCheck['type'][] = Object.freeze(
  Object.keys(SHAPES) as CompiledCheck['type'][],
);

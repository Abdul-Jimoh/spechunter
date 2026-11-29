/** Fitting one page of items under the Response_Cap (design.md section 9). Pure. */

export interface FitInput<T> {
  /** Up to `limit + 1` items in endpoint order, already guarded. */
  candidates: readonly T[];
  limit: number;
  /**
   * Wraps the comma-joined, pre-serialised items and the optional cursor into the body. It must insert
   * `items` verbatim, so the body size is the envelope's own size plus the items' size.
   */
  envelope: (items: string, nextCursor: string | undefined) => string;
  serialise: (item: T) => string;
  cursorFor: (item: T) => string;
  /** Largest body in bytes. */
  cap: number;
}

export interface FitResult {
  items: string[];
  nextCursor?: string;
  /** `envelope(items.join(','), nextCursor)`, checked against the computed size. */
  body: string;
}

export function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    else if (unit >= 0xd800 && unit <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

/**
 * Takes the longest prefix of the candidates, at most `limit` long, whose body fits the cap. A first item
 * that alone exceeds the cap is returned alone (4.17). `nextCursor` is set exactly when a candidate follows
 * the page (4.13, 4.14, 4.16).
 */
export function fitPage<T>(input: FitInput<T>): FitResult {
  const { candidates, limit, envelope, serialise, cursorFor, cap } = input;
  const bareSize = utf8Length(envelope('', undefined));
  const usable = Math.min(Math.max(limit, 0), candidates.length);
  const serialised: string[] = [];
  let sum = 0;
  let taken = 0;
  let size = bareSize;

  for (let i = 0; i < usable; i++) {
    const text = serialise(candidates[i] as T);
    const itemsSize = sum + utf8Length(text) + i;
    const follows = i + 1 < candidates.length;
    const pageSize = follows
      ? utf8Length(envelope('', cursorFor(candidates[i] as T))) + itemsSize
      : bareSize + itemsSize;
    if (pageSize > cap && i > 0) break;
    serialised.push(text);
    sum += utf8Length(text);
    taken = i + 1;
    size = pageSize;
    if (pageSize > cap) break;
  }

  const nextCursor = taken < candidates.length && taken > 0 ? cursorFor(candidates[taken - 1] as T) : undefined;
  const body = envelope(serialised.join(','), nextCursor);
  if (utf8Length(body) !== size) {
    throw new Error(`page size mismatch: computed ${size} bytes, built ${utf8Length(body)} bytes`);
  }
  return nextCursor === undefined ? { items: serialised, body } : { items: serialised, nextCursor, body };
}

import { createHash, timingSafeEqual } from 'node:crypto';

// UTF-16LE keeps every code unit, lone surrogates included; UTF-8 would turn each lone surrogate into
// U+FFFD, so two different strings could hash the same.
function sha256(text: string): Buffer {
  return createHash('sha256').update(Buffer.from(text, 'utf16le')).digest();
}

/**
 * True when the `Authorization` header is exactly `Bearer <token>`. Both sides are hashed first, so
 * the comparison is over two 32-byte digests and its time does not depend on the presented value's
 * length or content (5.4). A missing header is hashed as the empty string.
 */
export function tokenMatches(header: string | undefined, token: string): boolean {
  return timingSafeEqual(sha256(header ?? ''), sha256(`Bearer ${token}`));
}

import { createHash } from 'node:crypto';

// Changing this would give every existing Bugfix_Spec a new specId.
export const SPEC_ID_NAMESPACE = '1523e4e2-49ef-474d-ae76-ec5a4001adf7';

const NAMESPACE_BYTES = Buffer.from(SPEC_ID_NAMESPACE.replace(/-/g, ''), 'hex');

export function specIdName(violationId: number, checkId: string): string {
  return `${violationId}:${checkId}`;
}

/** Version 5 UUID (RFC 9562, section 5.5) of `specIdName` under `SPEC_ID_NAMESPACE`. */
export function specIdFor(violationId: number, checkId: string): string {
  const digest = createHash('sha1')
    .update(NAMESPACE_BYTES)
    .update(specIdName(violationId, checkId), 'utf8')
    .digest();
  const bytes = digest.subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

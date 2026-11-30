export type EvidenceValue =
  | string
  | number
  | boolean
  | null
  | readonly EvidenceValue[]
  | { readonly [key: string]: EvidenceValue | undefined };

function hex4(code: number): string {
  return '\\u' + code.toString(16).padStart(4, '0');
}

/**
 * The Evidence_Literal of one string: a JSON string literal holding only printable ASCII, with no
 * backtick, `<`, `>` or `&`, so it cannot close a code fence, open an HTML tag or break a line.
 * Works per UTF-16 code unit, so lone surrogates survive a `JSON.parse` round trip.
 */
export function evidenceString(value: string): string {
  let out = '"';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code === 0x22) out += '\\"';
    else if (code === 0x5c) out += '\\\\';
    else if (code === 0x60 || code === 0x3c || code === 0x3e || code === 0x26) out += hex4(code);
    else if (code >= 0x20 && code <= 0x7e) out += value[i];
    else out += hex4(code);
  }
  return out + '"';
}

function numberText(n: number): string {
  if (!Number.isFinite(n)) throw new RangeError(`evidenceJson: non-finite number ${String(n)}`);
  return Object.is(n, -0) ? '0' : String(n);
}

const CUT_MARKER_KEYS = ['truncated', 'value', 'originalLength'];

/** A cut Telemetry_Value (`capValue`'s object form): exactly these three keys, with these types. */
function isCutMarker(
  value: { readonly [key: string]: EvidenceValue | undefined },
): value is { truncated: true; value: string; originalLength: number } {
  const keys = Object.keys(value);
  return (
    keys.length === 3 &&
    CUT_MARKER_KEYS.every((key) => keys.includes(key)) &&
    value['truncated'] === true &&
    typeof value['value'] === 'string' &&
    typeof value['originalLength'] === 'number'
  );
}

function write(value: EvidenceValue, indent: 0 | 2, depth: number): string {
  if (value === null) return 'null';
  if (typeof value === 'string') return evidenceString(value);
  if (typeof value === 'number') return numberText(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';

  const pad = indent === 2 ? '\n' + '  '.repeat(depth + 1) : '';
  const close = indent === 2 ? '\n' + '  '.repeat(depth) : '';
  if (Array.isArray(value)) {
    const items = (value as readonly EvidenceValue[]).map((item) => pad + write(item, indent, depth + 1));
    return items.length === 0 ? '[]' : '[' + items.join(',') + close + ']';
  }

  const separator = indent === 2 ? ': ' : ':';
  const members: string[] = [];
  const record = value as { readonly [key: string]: EvidenceValue | undefined };
  const entries = isCutMarker(record)
    ? ([
        ['truncated', record.truncated],
        ['value', record.value],
        ['originalLength', record.originalLength],
      ] as const)
    : Object.entries(record);
  for (const [key, member] of entries) {
    // Optional fields left unset are omitted, as JSON.stringify does.
    if (member === undefined) continue;
    members.push(pad + evidenceString(key) + separator + write(member, indent, depth + 1));
  }
  return members.length === 0 ? '{}' : '{' + members.join(',') + close + '}';
}

/**
 * The only JSON writer for API bodies, MCP results and Evidence_Blocks. Every string, keys included,
 * is an Evidence_Literal. Keys keep insertion order, except that a cut-value marker is always
 * written as `truncated`, `value`, `originalLength`, so equal markers give equal bytes. Indent 2 puts one member or element per line,
 * matching `JSON.stringify(value, null, 2)` layout.
 */
export function evidenceJson(value: EvidenceValue, indent: 0 | 2 = 0): string {
  return write(value, indent, 0);
}

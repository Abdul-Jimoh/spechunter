// Both OTLP encodings (JSON and protobuf) decode into this form, so the Span_Mapper has one input type.

export interface DecodedExport {
  resourceSpans: DecodedResourceSpans[];
}

export interface DecodedResourceSpans {
  resourceAttributes: DecodedKeyValue[];
  scopeSpans: DecodedScopeSpans[];
}

export interface DecodedScopeSpans {
  spans: DecodedSpan[];
}

export interface DecodedSpan {
  // Raw id bytes; the Span_Mapper checks their length.
  traceId: Uint8Array;
  spanId: Uint8Array;
  // Empty when the span has no parent.
  parentSpanId: Uint8Array;
  name: string;
  startTimeUnixNano: bigint;
  endTimeUnixNano: bigint;
  attributes: DecodedKeyValue[];
  // Undefined when the span has no status.
  statusCode?: number;
}

export interface DecodedKeyValue {
  key: string;
  value: DecodedAnyValue;
}

export type DecodedAnyValue =
  | { kind: 'string'; value: string }
  | { kind: 'bool'; value: boolean }
  | { kind: 'int'; value: bigint }
  | { kind: 'double'; value: number }
  | { kind: 'bytes'; value: Uint8Array }
  | { kind: 'array'; values: DecodedAnyValue[] }
  | { kind: 'kvlist'; values: DecodedKeyValue[] }
  | { kind: 'empty' };

export interface DecodeError {
  type: 'decode';
  message: string;
}

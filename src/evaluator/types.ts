import type { CompiledCheck } from '../checks/types.js';

export interface TraceSpan {
  spanId: string;
  traceId: string;
  spanName: string;
  startTime: number;
  endTime: number;
  attributes: Record<string, string | number | boolean>;
  parentSpanId?: string;
  // OpenTelemetry span status code; absent means UNSET.
  status?: 'UNSET' | 'OK' | 'ERROR';
}

export interface ViolationEvidence {
  violatingSpans: TraceSpan[];
  reason: string;
  timestamp: number;
}

export interface EvaluationResult {
  check: CompiledCheck;
  status: 'pass' | 'violation';
  evidence?: ViolationEvidence;
}

export interface EvaluateInput {
  check: CompiledCheck;
  traces: TraceSpan[];
}

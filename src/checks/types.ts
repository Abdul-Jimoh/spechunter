import type { Requirement, TimingConstraint } from '../ears/types.js';

export interface AttributeFilter {
  key: string;
  value?: string | number;
}

export interface SpanBinding {
  spanName: string;
  attributes?: AttributeFilter[];
  errorCondition?: string;
  correlationAttribute?: string;
}

export interface BindingMap {
  [phraseName: string]: SpanBinding;
}

export interface BindingFile {
  version: string;
  bindings: BindingMap;
  completionVerbs?: string[];
}

export type BindingResolution =
  | { status: 'bound'; key: string; binding: SpanBinding }
  | { status: 'missing' }
  | { status: 'ambiguous'; keys: string[] };

export interface BindingError {
  type: 'binding';
  message: string;
  lineNumber?: number;
}

export interface CheckMetadata {
  requirementId: string;
  requirementText: string;
  filePath?: string;
  lineNumber?: number;
  requirementNumber?: string;
  criterionNumber?: string;
}

export interface LatencyCheck {
  type: 'latency';
  id: string;
  threshold: TimingConstraint;
  spanBinding: SpanBinding;
  metadata: CheckMetadata;
}

export interface ErrorRateCheck {
  type: 'error-rate';
  id: string;
  thresholdPercentage: number;
  timeWindow: TimingConstraint;
  minRequestCount: number;
  spanBinding: SpanBinding;
  errorCondition: string;
  metadata: CheckMetadata;
}

export interface SequenceCheck {
  type: 'sequence';
  id: string;
  triggerEvent: SpanBinding;
  responseEvent: SpanBinding;
  timeWindow: TimingConstraint;
  metadata: CheckMetadata;
}

export type CompiledCheck = LatencyCheck | ErrorRateCheck | SequenceCheck;

export interface UnobservableRequirement {
  requirement: Requirement;
  reason: string;
}

export interface UnboundRequirement {
  requirement: Requirement;
  missingBindings: string[];
}

export type CompileError =
  | { type: 'compile'; requirementId: string; message: string };

export interface CompileResult {
  checks: CompiledCheck[];
  unobservable: UnobservableRequirement[];
  unbound: UnboundRequirement[];
  errors: CompileError[];
}

export interface CompileInput {
  requirements: Requirement[];
  bindings: BindingFile;
}

import { context, trace, type Tracer } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchSpanProcessor, TracerProvider, type SpanProcessor } from '@opentelemetry/sdk-trace';

export const SERVICE_NAME = 'spechunter-demo-shop';

export interface Telemetry {
  tracer: Tracer;
  /** Flushes pending spans, then unregisters the global provider and context manager. */
  shutdown(): Promise<void>;
}

export interface TelemetryOptions {
  /** Replaces the OTLP batch exporter, so tests can record spans in memory. */
  spanProcessor?: SpanProcessor;
}

/**
 * Registers the global tracer provider and context manager. The OTLP exporter is built with no options,
 * so its endpoint and headers come only from the standard OTEL_EXPORTER_OTLP_* environment variables.
 */
export function startTelemetry(options: TelemetryOptions = {}): Telemetry {
  const spanProcessor = options.spanProcessor ?? new BatchSpanProcessor({ exporter: new OTLPTraceExporter() });
  const provider = new TracerProvider({
    resource: resourceFromAttributes({ 'service.name': SERVICE_NAME }),
    spanProcessors: [spanProcessor],
  });
  const contextManager = new AsyncLocalStorageContextManager().enable();
  context.setGlobalContextManager(contextManager);
  trace.setGlobalTracerProvider(provider);
  return {
    tracer: trace.getTracer('demo-shop'),
    async shutdown() {
      try {
        await provider.shutdown();
      } finally {
        // Unregistering lets a later startTelemetry in the same process (tests) register again.
        trace.disable();
        context.disable();
      }
    },
  };
}

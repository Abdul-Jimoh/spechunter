import { context, trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace';
import { describe, expect, it } from 'vitest';
import { SERVICE_NAME, startTelemetry } from '../src/telemetry.js';

describe('startTelemetry', () => {
  it('records spans through the injected processor with the shop service name and async context', async () => {
    const exporter = new InMemorySpanExporter();
    const telemetry = startTelemetry({ spanProcessor: new SimpleSpanProcessor({ exporter }) });
    try {
      const parent = telemetry.tracer.startSpan('parent');
      await context.with(trace.setSpan(context.active(), parent), async () => {
        await new Promise((resolve) => setTimeout(resolve, 1));
        trace.getTracer('other').startSpan('child').end();
      });
      parent.end();
      const spans = exporter.getFinishedSpans();
      expect(spans.map((s) => s.name)).toEqual(['child', 'parent']);
      expect(spans[0]?.parentSpanContext?.spanId).toBe(parent.spanContext().spanId);
      expect(spans[1]?.resource.attributes['service.name']).toBe(SERVICE_NAME);
    } finally {
      await telemetry.shutdown();
    }
  });

  it('can start again after shutdown', async () => {
    const exporter = new InMemorySpanExporter();
    const telemetry = startTelemetry({ spanProcessor: new SimpleSpanProcessor({ exporter }) });
    telemetry.tracer.startSpan('again').end();
    expect(exporter.getFinishedSpans().map((s) => s.name)).toEqual(['again']);
    await telemetry.shutdown();
  });

  it('builds the OTLP exporter from the environment when no processor is injected', async () => {
    const telemetry = startTelemetry();
    await telemetry.shutdown();
  });
});

import { describe, expect, it } from 'vitest';
import { trace } from '@opentelemetry/api';
import { TracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace';

describe('demo shop workspace', () => {
  it('resolves the shop OpenTelemetry dependencies and records a span', async () => {
    const exporter = new InMemorySpanExporter();
    const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
    provider.getTracer('workspace-test').startSpan('workspace.check').end();
    await provider.forceFlush();
    expect(exporter.getFinishedSpans().map((s) => s.name)).toEqual(['workspace.check']);
    expect(typeof trace.getTracer).toBe('function');
    await provider.shutdown();
  });
});

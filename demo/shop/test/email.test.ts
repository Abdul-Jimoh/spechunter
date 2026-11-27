import { context, SpanStatusCode, trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { beforeEach, describe, expect, it } from 'vitest';
import { createEmailSimulator, type EmailOptions } from '../src/email.js';
import type { FaultName } from '../src/faults.js';
import type { Logger } from '../src/logger.js';

describe('Email_Simulator', () => {
  let exporter: InMemorySpanExporter;
  let provider: TracerProvider;
  let on: Set<FaultName>;
  let sleeps: number[];
  let lines: { level: 'info' | 'error'; message: string }[];
  let logger: Logger;

  beforeEach(() => {
    exporter = new InMemorySpanExporter();
    provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
    on = new Set();
    sleeps = [];
    lines = [];
    logger = {
      info: (message) => lines.push({ level: 'info', message }),
      error: (message) => lines.push({ level: 'error', message }),
    };
  });

  function simulator(overrides: Partial<EmailOptions> = {}) {
    return createEmailSimulator({
      faults: { isOn: (name) => on.has(name) },
      logger,
      tracer: provider.getTracer('test'),
      random: () => 0.5,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      ...overrides,
    });
  }

  it('records an email.send span with the order id and template, and logs the order id', async () => {
    await simulator().sendOrderConfirmation('order-1');
    const spans = exporter.getFinishedSpans();
    expect(spans).toHaveLength(1);
    expect(spans[0]?.name).toBe('email.send');
    expect(spans[0]?.attributes).toEqual({ 'order.id': 'order-1', 'email.template': 'order-confirmation' });
    expect(lines).toEqual([{ level: 'info', message: 'confirmation email for order order-1' }]);
  });

  it('schedules the send after a 200-2000 ms delay as a child of the checkout span', async () => {
    const parent = provider.getTracer('test').startSpan('POST /checkout');
    const parentContext = trace.setSpan(context.active(), parent);
    parent.end();
    await simulator({ random: () => 0 }).scheduleConfirmation('order-2', parentContext);
    await simulator({ random: () => 0.999999 }).scheduleConfirmation('order-3', parentContext);
    expect(sleeps).toEqual([200, 2000]);
    const sends = exporter.getFinishedSpans().filter((s) => s.name === 'email.send');
    expect(sends).toHaveLength(2);
    for (const span of sends) {
      expect(span.spanContext().traceId).toBe(parent.spanContext().traceId);
      expect(span.parentSpanContext?.spanId).toBe(parent.spanContext().spanId);
    }
  });

  it('records no span and logs the skip while skip-email is on', async () => {
    on.add('skip-email');
    await simulator().scheduleConfirmation('order-4', context.active());
    expect(exporter.getFinishedSpans()).toHaveLength(0);
    expect(sleeps).toEqual([]);
    expect(lines).toEqual([{ level: 'info', message: 'confirmation email skipped for order order-4' }]);
  });

  it('logs a throwing sender and does not reject', async () => {
    const email = simulator({
      deliver: () => {
        throw new Error('provider down');
      },
    });
    await expect(email.scheduleConfirmation('order-5', context.active())).resolves.toBeUndefined();
    expect(lines).toEqual([{ level: 'error', message: 'confirmation email failed for order order-5: provider down' }]);
    const [span] = exporter.getFinishedSpans();
    expect(span?.status.code).toBe(SpanStatusCode.ERROR);
  });
});

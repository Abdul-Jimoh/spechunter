import { SpanStatusCode } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { beforeEach, describe, expect, it } from 'vitest';
import type { FaultName, FaultReader } from '../src/faults.js';
import { createPaymentSimulator, DECLINING_TEST_CARDS, type PaymentSimulator } from '../src/payment.js';

describe('Payment_Simulator', () => {
  let exporter: InMemorySpanExporter;
  let on: Set<FaultName>;
  let sleeps: number[];
  let payments: PaymentSimulator;

  beforeEach(() => {
    exporter = new InMemorySpanExporter();
    const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
    on = new Set();
    const faults: FaultReader = { isOn: (name) => on.has(name) };
    sleeps = [];
    payments = createPaymentSimulator({
      faults,
      tracer: provider.getTracer('test'),
      random: () => 0.5,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
  });

  it('declines exactly the declining test cards, with or without spaces', async () => {
    expect(DECLINING_TEST_CARDS).toEqual(['4000000000000002']);
    expect(await payments.authorize('4000000000000002', 199)).toEqual({ approved: false });
    expect(await payments.authorize('4000 0000 0000 0002', 199)).toEqual({ approved: false });
    expect(await payments.authorize('4242424242424242', 199)).toEqual({ approved: true });
    expect(await payments.authorize('4000000000000003', 199)).toEqual({ approved: true });
    const results = exporter.getFinishedSpans().map((s) => [s.name, s.attributes['payment.result']]);
    expect(results).toEqual([
      ['payment.authorize', 'declined'],
      ['payment.authorize', 'declined'],
      ['payment.authorize', 'approved'],
      ['payment.authorize', 'approved'],
    ]);
  });

  it('records the amount but never the card number', async () => {
    await payments.authorize('4242 4242 4242 4242', 349);
    const [span] = exporter.getFinishedSpans();
    expect(span?.attributes).toEqual({ 'payment.amount_cents': 349, 'payment.result': 'approved' });
    expect(JSON.stringify(span?.attributes)).not.toContain('4242');
  });

  it('charges successfully while payment-failure is off', async () => {
    expect(await payments.charge(199)).toEqual({ ok: true });
    const [span] = exporter.getFinishedSpans();
    expect(span?.name).toBe('payment.charge');
    expect(span?.status.code).not.toBe(SpanStatusCode.ERROR);
  });

  it('fails every charge with status ERROR while payment-failure is on', async () => {
    on.add('payment-failure');
    expect(await payments.charge(199)).toEqual({ ok: false });
    expect(await payments.charge(250)).toEqual({ ok: false });
    for (const span of exporter.getFinishedSpans()) {
      expect(span.name).toBe('payment.charge');
      expect(span.status.code).toBe(SpanStatusCode.ERROR);
      expect(span.attributes['payment.result']).toBe('failed');
    }
    // Authorization is not affected by the fault.
    expect(await payments.authorize('4242424242424242', 199)).toEqual({ approved: true });
  });

  it('waits between 20 and 60 ms on each call', async () => {
    const at = (r: number) =>
      createPaymentSimulator({
        faults: { isOn: () => false },
        random: () => r,
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      });
    sleeps = [];
    await at(0).charge(1);
    await at(0.999999).authorize('4242424242424242', 1);
    expect(sleeps).toEqual([20, 60]);
  });
});

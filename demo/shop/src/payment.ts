import { SpanStatusCode, trace, type Tracer } from '@opentelemetry/api';
import type { FaultReader } from './faults.js';

/** Card numbers the Payment_Simulator declines; documented in the README. */
export const DECLINING_TEST_CARDS = ['4000000000000002'] as const;

export interface PaymentSimulator {
  authorize(cardNumber: string, amountCents: number): Promise<{ approved: boolean }>;
  charge(amountCents: number): Promise<{ ok: boolean }>;
}

export interface PaymentOptions {
  faults: FaultReader;
  sleep?: (ms: number) => Promise<void>;
  /** Uniform in [0, 1), used for the simulated network delay. */
  random?: () => number;
  tracer?: Tracer;
}

const MIN_DELAY_MS = 20;
const MAX_DELAY_MS = 60;

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function isDecliningTestCard(cardNumber: string): boolean {
  const digits = cardNumber.replace(/\s+/g, '');
  return (DECLINING_TEST_CARDS as readonly string[]).includes(digits);
}

/** Authorizes and charges in-process. The card number never reaches a span, a log line or the database. */
export function createPaymentSimulator(options: PaymentOptions): PaymentSimulator {
  const { faults } = options;
  const sleep = options.sleep ?? defaultSleep;
  const random = options.random ?? Math.random;
  const tracer = options.tracer ?? trace.getTracer('demo-shop');
  const delay = () => sleep(MIN_DELAY_MS + Math.floor(random() * (MAX_DELAY_MS - MIN_DELAY_MS + 1)));

  return {
    authorize(cardNumber, amountCents) {
      return tracer.startActiveSpan(
        'payment.authorize',
        { attributes: { 'payment.amount_cents': amountCents } },
        async (span) => {
          try {
            await delay();
            const approved = !isDecliningTestCard(cardNumber);
            span.setAttribute('payment.result', approved ? 'approved' : 'declined');
            return { approved };
          } finally {
            span.end();
          }
        },
      );
    },
    charge(amountCents) {
      return tracer.startActiveSpan(
        'payment.charge',
        { attributes: { 'payment.amount_cents': amountCents } },
        async (span) => {
          try {
            await delay();
            if (faults.isOn('payment-failure')) {
              span.setAttribute('payment.result', 'failed');
              span.setStatus({ code: SpanStatusCode.ERROR, message: 'payment gateway failure' });
              return { ok: false };
            }
            span.setAttribute('payment.result', 'succeeded');
            return { ok: true };
          } finally {
            span.end();
          }
        },
      );
    },
  };
}

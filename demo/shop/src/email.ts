import { SpanStatusCode, trace, type Context, type Tracer } from '@opentelemetry/api';
import type { FaultReader } from './faults.js';
import type { Logger } from './logger.js';

export const CONFIRMATION_TEMPLATE = 'order-confirmation';

export interface EmailSimulator {
  /** Records an `email.send` span and logs the order id; sends no network traffic. Rejects if delivery throws. */
  sendOrderConfirmation(orderId: string, parentContext?: Context): Promise<void>;
  /**
   * Sends the confirmation after a 200-2000 ms delay, or skips it while `skip-email` is on.
   * Never rejects: errors are logged so serving continues.
   */
  scheduleConfirmation(orderId: string, parentContext: Context): Promise<void>;
}

export interface EmailOptions {
  faults: FaultReader;
  logger: Logger;
  sleep?: (ms: number) => Promise<void>;
  /** Uniform in [0, 1), used for the send delay. */
  random?: () => number;
  tracer?: Tracer;
  /** Stand-in for the email provider call; does nothing by default. */
  deliver?: (orderId: string) => void | Promise<void>;
}

const MIN_DELAY_MS = 200;
const MAX_DELAY_MS = 2000;

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function createEmailSimulator(options: EmailOptions): EmailSimulator {
  const { faults, logger } = options;
  const sleep = options.sleep ?? defaultSleep;
  const random = options.random ?? Math.random;
  const tracer = options.tracer ?? trace.getTracer('demo-shop');
  const deliver = options.deliver ?? (() => undefined);

  async function sendOrderConfirmation(orderId: string, parentContext?: Context): Promise<void> {
    const span = tracer.startSpan(
      'email.send',
      { attributes: { 'order.id': orderId, 'email.template': CONFIRMATION_TEMPLATE } },
      parentContext,
    );
    try {
      await deliver(orderId);
      logger.info(`confirmation email for order ${orderId}`);
    } catch (err) {
      span.recordException(err instanceof Error ? err : String(err));
      span.setStatus({ code: SpanStatusCode.ERROR });
      throw err;
    } finally {
      span.end();
    }
  }

  return {
    sendOrderConfirmation,
    async scheduleConfirmation(orderId, parentContext) {
      if (faults.isOn('skip-email')) {
        logger.info(`confirmation email skipped for order ${orderId}`);
        return;
      }
      try {
        await sleep(MIN_DELAY_MS + Math.floor(random() * (MAX_DELAY_MS - MIN_DELAY_MS + 1)));
        await sendOrderConfirmation(orderId, parentContext);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logger.error(`confirmation email failed for order ${orderId}: ${message}`);
      }
    },
  };
}

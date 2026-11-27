import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { context, SpanKind, SpanStatusCode, trace, type Span, type Tracer } from '@opentelemetry/api';
import {
  adminRequestFromHttp,
  isAdminPath,
  readLimitedBody,
  writeAdminResponse,
  type AdminHandler,
} from './admin.js';
import type { Catalog } from './catalog.js';
import type { ShopDatabase } from './db.js';
import type { EmailSimulator } from './email.js';
import type { Logger } from './logger.js';
import {
  renderDeclinedPage,
  renderErrorPage,
  renderHomePage,
  renderOrderPage,
  renderPaymentFailedPage,
  renderProductPage,
  renderSearchPage,
  soldQuantityLabel,
  type OrderView,
} from './pages.js';
import type { PaymentSimulator } from './payment.js';

export const MAX_CHECKOUT_BODY_BYTES = 4096;

export interface ShopServerDeps {
  db: ShopDatabase;
  catalog: Catalog;
  payment: PaymentSimulator;
  email: EmailSimulator;
  admin: AdminHandler;
  logger: Logger;
  tracer?: Tracer;
  now?: () => number;
}

type RouteTemplate =
  | '/'
  | '/products/:id'
  | '/search'
  | '/checkout'
  | '/orders/:id'
  | '/admin/faults'
  | '/admin/faults/:name';

interface RouteMatch {
  template: RouteTemplate;
  /** Methods the route serves; admin routes check their own methods. */
  methods: readonly string[] | 'any';
  param?: string;
}

const KNOWN_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS', 'CONNECT', 'TRACE']);

/** Returns undefined for paths the shop does not serve, including undecodable ids. */
export function matchRoute(path: string): RouteMatch | undefined {
  if (path === '/') return { template: '/', methods: ['GET'] };
  if (path === '/search') return { template: '/search', methods: ['GET'] };
  if (path === '/checkout') return { template: '/checkout', methods: ['POST'] };
  if (isAdminPath(path)) {
    return path === '/admin/faults'
      ? { template: '/admin/faults', methods: 'any' }
      : { template: '/admin/faults/:name', methods: 'any' };
  }
  const m = /^\/(products|orders)\/([^/]+)$/.exec(path);
  if (m === null) return undefined;
  let param: string;
  try {
    param = decodeURIComponent(m[2] as string);
  } catch {
    return undefined;
  }
  return { template: m[1] === 'products' ? '/products/:id' : '/orders/:id', methods: ['GET'], param };
}

function sendHtml(res: ServerResponse, status: number, html: string, headers: Record<string, string> = {}): void {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': Buffer.byteLength(html),
    ...headers,
  });
  res.end(html);
}

function sendError(res: ServerResponse, status: number, message: string, headers: Record<string, string> = {}): void {
  sendHtml(res, status, renderErrorPage(status, message), headers);
}

/** 12-19 digits once spaces are removed; the digits themselves are never logged or stored. */
function validCardNumber(value: string | null): string | undefined {
  if (value === null) return undefined;
  const digits = value.replace(/\s+/g, '');
  return /^\d{12,19}$/.test(digits) ? digits : undefined;
}

interface OrderRow {
  id: string;
  product_name: string;
  quantity_label: string;
  amount_cents: number;
  currency: string;
}

export function createShopServer(deps: ShopServerDeps): Server {
  const { db, catalog, payment, email, admin, logger } = deps;
  const tracer = deps.tracer ?? trace.getTracer('demo-shop');
  const now = deps.now ?? Date.now;

  const insertOrder = db.prepare(
    `INSERT INTO orders (id, product_id, quantity_label, amount_cents, currency, placed_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const orderById = db.prepare(
    `SELECT o.id, p.name AS product_name, o.quantity_label, o.amount_cents, o.currency
     FROM orders o JOIN products p ON p.id = o.product_id WHERE o.id = ?`,
  );

  async function checkout(req: IncomingMessage, res: ServerResponse, serverSpan: Span): Promise<void> {
    const body = await readLimitedBody(req, MAX_CHECKOUT_BODY_BYTES);
    if (!body.ok) {
      return body.reason === 'too-large'
        ? sendError(res, 413, 'The request body is too large.')
        : sendError(res, 400, 'The request body is malformed.');
    }
    const form = new URLSearchParams(body.text);
    const productId = form.get('productId');
    const cardNumber = validCardNumber(form.get('cardNumber'));
    if (productId === null || productId === '') return sendError(res, 400, 'No product was given.');
    if (cardNumber === undefined) return sendError(res, 400, 'The card number must have 12 to 19 digits.');

    const product = await catalog.get(productId);
    if (product === undefined) return sendError(res, 400, 'No such product.');

    const amountCents = product.priceCents;
    const { approved } = await payment.authorize(cardNumber, amountCents);
    if (!approved) return sendHtml(res, 402, renderDeclinedPage(product));

    const { ok } = await payment.charge(amountCents);
    if (!ok) return sendHtml(res, 502, renderPaymentFailedPage(product));

    const orderId = randomUUID();
    tracer.startActiveSpan('order.place', { attributes: { 'order.id': orderId } }, (span) => {
      try {
        insertOrder.run(orderId, product.id, soldQuantityLabel(product.unit), amountCents, product.currency, now());
      } catch (err) {
        span.recordException(err instanceof Error ? err : String(err));
        span.setStatus({ code: SpanStatusCode.ERROR });
        throw err;
      } finally {
        span.end();
      }
    });

    const parentContext = trace.setSpan(context.active(), serverSpan);
    // Sent only once the response is out, so the email is a separate asynchronous step (Requirement 4.1).
    res.once('finish', () => void email.scheduleConfirmation(orderId, parentContext));
    res.writeHead(303, { location: `/orders/${encodeURIComponent(orderId)}`, 'content-length': 0 });
    res.end();
  }

  async function handle(req: IncomingMessage, res: ServerResponse, route: RouteMatch, span: Span): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://shop.invalid');
    const method = req.method ?? 'GET';

    if (route.template === '/admin/faults' || route.template === '/admin/faults/:name') {
      return writeAdminResponse(res, await admin(adminRequestFromHttp(req, url.pathname)));
    }
    if (route.methods !== 'any' && !route.methods.includes(method)) {
      return sendError(res, 405, 'Method not allowed.', { allow: route.methods.join(', ') });
    }

    switch (route.template) {
      case '/':
        return sendHtml(res, 200, renderHomePage(await catalog.list()));
      case '/search': {
        const q = url.searchParams.get('q') ?? '';
        return sendHtml(res, 200, renderSearchPage(q, await catalog.search(q)));
      }
      case '/products/:id': {
        const product = await catalog.get(route.param as string);
        return product === undefined
          ? sendError(res, 404, 'No such product.')
          : sendHtml(res, 200, renderProductPage(product));
      }
      case '/orders/:id': {
        const row = orderById.get(route.param as string) as OrderRow | undefined;
        if (row === undefined) return sendError(res, 404, 'No such order.');
        const view: OrderView = {
          id: row.id,
          productName: row.product_name,
          quantityLabel: row.quantity_label,
          amountCents: row.amount_cents,
          currency: row.currency,
        };
        return sendHtml(res, 200, renderOrderPage(view));
      }
      case '/checkout':
        return checkout(req, res, span);
    }
  }

  return createServer((req, res) => {
    const rawMethod = req.method ?? 'GET';
    const method = KNOWN_METHODS.has(rawMethod) ? rawMethod : '_OTHER';
    let path: string;
    try {
      path = new URL(req.url ?? '/', 'http://shop.invalid').pathname;
    } catch {
      path = '';
    }
    const route = matchRoute(path);
    const attributes: Record<string, string> = { 'http.request.method': method };
    if (route !== undefined) attributes['http.route'] = route.template;

    const span = tracer.startSpan(route === undefined ? method : `${method} ${route.template}`, {
      kind: SpanKind.SERVER,
      attributes,
    });
    let ended = false;
    const endSpan = () => {
      if (ended) return;
      ended = true;
      span.setAttribute('http.response.status_code', res.statusCode);
      if (res.statusCode >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
      span.end();
    };
    // Registered before any handler listener, so the span ends before the confirmation email is scheduled.
    res.once('finish', endSpan);
    res.once('close', endSpan);

    context.with(trace.setSpan(context.active(), span), async () => {
      try {
        if (route === undefined) return sendError(res, 404, 'Not found.');
        await handle(req, res, route, span);
      } catch (err) {
        // The request body may hold a card number, so only the error message is logged.
        const message = err instanceof Error ? err.message : String(err);
        logger.error(`request ${method} ${route?.template ?? path} failed: ${message}`);
        span.recordException(err instanceof Error ? err : String(err));
        if (!res.headersSent) sendError(res, 500, 'Something went wrong.');
        else res.destroy();
      }
    });
  });
}

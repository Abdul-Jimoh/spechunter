import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http';
import { gunzipSync } from 'node:zlib';
import type { TraceSpan } from '../evaluator/types.js';
import type { DecodeError, DecodedExport } from './decoded.js';
import { decodeJsonExport, encodeJsonResponse, encodeJsonStatus } from './json.js';
import { mapExport } from './mapper.js';
import { decodeProtobufExport, encodeProtobufResponse, encodeProtobufStatus } from './protobuf.js';

export interface Logger {
  info(message: string): void;
  error(message: string): void;
}

// Minimal stand-in for Pick<HuntStore, 'insertSpans'> until the Hunt_Store exists.
export interface SpanSink {
  insertSpans(spans: TraceSpan[]): void;
}

export interface ReceiverOptions {
  store: SpanSink;
  onStored: (spanNames: ReadonlySet<string>) => void;
  maxBodySize?: number;
  ingestToken?: string;
  log?: Logger;
}

export const DEFAULT_MAX_BODY_SIZE = 4_194_304;

const TRACES_PATH = '/v1/traces';
const JSON_TYPE = 'application/json';
const PROTOBUF_TYPE = 'application/x-protobuf';

// google.rpc.Code values
const INVALID_ARGUMENT = 3;
const RESOURCE_EXHAUSTED = 8;

type Encoding = 'json' | 'protobuf';

export function parseMediaType(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  const mediaType = header.split(';', 1)[0]!.trim().toLowerCase();
  return mediaType === '' ? undefined : mediaType;
}

export function isAuthorized(header: string | undefined, token: string | undefined): boolean {
  if (token === undefined) return true;
  if (header === undefined) return false;
  const expected = Buffer.from(`Bearer ${token}`, 'utf8');
  const actual = Buffer.from(header, 'utf8');
  // timingSafeEqual throws on unequal lengths; the length itself is not secret.
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function createReceiver(options: ReceiverOptions): RequestListener {
  const maxBodySize = options.maxBodySize ?? DEFAULT_MAX_BODY_SIZE;
  const log = options.log ?? console;

  return (req, res) => {
    handle(req, res).catch((err: unknown) => {
      log.error(`500 unexpected error: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
      if (res.headersSent) {
        res.destroy();
        return;
      }
      sendText(res, 500, 'internal error');
    });
  };

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = (req.url ?? '').split('?', 1)[0];
    if (path !== TRACES_PATH) {
      return reject(404, `no route for ${path}`, () => sendText(res, 404, 'not found'));
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return reject(405, `method ${req.method ?? ''} not allowed`, () =>
        sendText(res, 405, 'method not allowed'),
      );
    }
    if (!isAuthorized(req.headers.authorization, options.ingestToken)) {
      return reject(401, 'missing or wrong ingest token', () => sendText(res, 401, 'unauthorized'));
    }

    const mediaType = parseMediaType(req.headers['content-type']);
    if (mediaType !== JSON_TYPE && mediaType !== PROTOBUF_TYPE) {
      return rejectWithStatus(res, 'json', 415, INVALID_ARGUMENT, `unsupported content type: ${mediaType ?? 'none'}`);
    }
    const encoding: Encoding = mediaType === PROTOBUF_TYPE ? 'protobuf' : 'json';

    const contentEncoding = (req.headers['content-encoding'] ?? 'identity').trim().toLowerCase();
    if (contentEncoding !== 'identity' && contentEncoding !== 'gzip') {
      return rejectWithStatus(res, encoding, 415, INVALID_ARGUMENT, `unsupported content encoding: ${contentEncoding}`);
    }

    const declaredLength = req.headers['content-length'];
    if (declaredLength !== undefined && Number(declaredLength) > maxBodySize) {
      return rejectTooLarge(req, res, encoding, `body exceeds ${maxBodySize} bytes`);
    }

    const raw = await readBody(req, maxBodySize);
    if (raw === 'too-large') return rejectTooLarge(req, res, encoding, `body exceeds ${maxBodySize} bytes`);
    if (raw === 'aborted') return;

    let body: Buffer;
    if (contentEncoding === 'gzip') {
      try {
        body = gunzipSync(raw, { maxOutputLength: maxBodySize });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') {
          return rejectWithStatus(res, encoding, 413, RESOURCE_EXHAUSTED, `decompressed body exceeds ${maxBodySize} bytes`);
        }
        return rejectWithStatus(res, encoding, 400, INVALID_ARGUMENT, `invalid gzip body: ${(err as Error).message}`);
      }
    } else {
      body = raw;
    }

    const decoded = decode(body, encoding);
    if ('type' in decoded) {
      return rejectWithStatus(res, encoding, 400, INVALID_ARGUMENT, `cannot decode request: ${decoded.message}`);
    }

    const mapped = mapExport(decoded);
    try {
      options.store.insertSpans(mapped.spans);
    } catch (err) {
      res.setHeader('Retry-After', '1');
      return reject(503, `store failed: ${(err as Error).message}`, () =>
        sendText(res, 503, 'store unavailable'),
      );
    }

    const errorMessage = mapped.firstRejection ?? '';
    const responseBody =
      encoding === 'protobuf'
        ? encodeProtobufResponse(mapped.rejected, errorMessage)
        : encodeJsonResponse(mapped.rejected, errorMessage);
    send(res, 200, mediaType, responseBody);

    if (mapped.spans.length > 0) {
      const names: ReadonlySet<string> = new Set(mapped.spans.map((span) => span.spanName));
      setImmediate(() => {
        try {
          options.onStored(names);
        } catch (err) {
          log.error(`onStored failed: ${(err as Error).message}`);
        }
      });
    }
  }

  function reject(status: number, reason: string, respond: () => void): void {
    log.info(`${status} ${reason}`);
    respond();
  }

  function rejectWithStatus(
    res: ServerResponse,
    encoding: Encoding,
    status: number,
    code: number,
    message: string,
  ): void {
    reject(status, message, () => sendStatus(res, encoding, status, code, message));
  }

  function rejectTooLarge(req: IncomingMessage, res: ServerResponse, encoding: Encoding, message: string): void {
    res.setHeader('Connection', 'close');
    res.on('finish', () => req.socket.destroy());
    rejectWithStatus(res, encoding, 413, RESOURCE_EXHAUSTED, message);
  }
}

function decode(body: Buffer, encoding: Encoding): DecodedExport | DecodeError {
  if (encoding === 'protobuf') return decodeProtobufExport(body);
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(body);
  } catch {
    return { type: 'decode', message: 'body is not valid UTF-8' };
  }
  return decodeJsonExport(text);
}

function readBody(req: IncomingMessage, maxBodySize: number): Promise<Buffer | 'too-large' | 'aborted'> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const cleanup = (): void => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
    };
    const onData = (chunk: Buffer): void => {
      size += chunk.length;
      if (size > maxBodySize) {
        cleanup();
        req.pause();
        resolve('too-large');
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = (): void => {
      cleanup();
      resolve(Buffer.concat(chunks, size));
    };
    const onError = (): void => {
      cleanup();
      resolve('aborted');
    };
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
  });
}

function sendStatus(res: ServerResponse, encoding: Encoding, status: number, code: number, message: string): void {
  if (encoding === 'protobuf') send(res, status, PROTOBUF_TYPE, encodeProtobufStatus(code, message));
  else send(res, status, JSON_TYPE, encodeJsonStatus(code, message));
}

function sendText(res: ServerResponse, status: number, text: string): void {
  send(res, status, 'text/plain; charset=utf-8', text);
}

function send(res: ServerResponse, status: number, contentType: string, body: string | Uint8Array): void {
  res.statusCode = status;
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Length', typeof body === 'string' ? Buffer.byteLength(body) : body.byteLength);
  res.end(body);
}

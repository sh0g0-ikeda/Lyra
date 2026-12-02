import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  ORIHIME_COMPOSED_PDF_MAX_BYTES,
  ORIHIME_SCENARIO_PNG_MAX_BYTES,
  ORIHIME_SOURCE_PDF_MAX_BYTES,
  appendOrihimeScenarioPage,
  decodeOrihimeScenarioPng,
} from './pdfAppendix.js';

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_JWT_BYTES = 8192;
const MAX_UPSTREAM_BYTES = 8192;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{22}$/u;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const UUID_SOURCE = '[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const SIGNATURE_PATTERN = /^[0-9a-f]{64}$/iu;
const createSchema = z.object({
  job_id: z.string().regex(UUID_PATTERN),
  scenario_page: z.string().max(Math.ceil(ORIHIME_SCENARIO_PNG_MAX_BYTES / 3) * 4).optional(),
}).strict();
const resolveSchema = z.object({ receipt_token: z.string().regex(TOKEN_PATTERN) }).strict();
const upstreamSchema = z.object({
  status: z.literal('completed'),
  format: z.literal('pdf'),
  download_url: z.string().url(),
}).passthrough();

export interface ReceiptRecord {
  downloadUrl: string;
  expiresAt: string;
  hasScenario?: boolean;
}

export interface ReceiptStore {
  put(token: string, record: ReceiptRecord): Promise<boolean>;
  get(token: string): Promise<ReceiptRecord | null>;
  putPdf?(token: string, pdf: Uint8Array): Promise<void>;
  signPdf?(token: string, expiresAt: Date): Promise<string>;
}

export interface FunctionUrlEvent {
  rawPath?: string;
  requestContext: { http: { method: string } };
  headers?: Record<string, string | undefined>;
  body?: string;
  isBase64Encoded?: boolean;
}

export interface FunctionUrlResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

export interface ReceiptRelayDependencies {
  store: ReceiptStore;
  fetch: typeof fetch;
  now?: () => Date;
  randomBytes?: (size: number) => Uint8Array;
  trustedExportHosts: readonly string[];
  apiOrigin: string;
  publicOrigin: string;
}

export function createReceiptHandler(
  dependencies: ReceiptRelayDependencies,
): (event: FunctionUrlEvent) => Promise<FunctionUrlResponse> {
  const now = dependencies.now ?? (() => new Date());
  const randomBytes = dependencies.randomBytes ?? secureRandomBytes;
  const apiOrigin = parseApiOrigin(dependencies.apiOrigin);
  const publicOrigin = parseFixedHttpsOrigin(dependencies.publicOrigin);
  const hosts = new Set(
    dependencies.trustedExportHosts
      .map((host) => host.trim().toLowerCase())
      .filter((host) => host.length > 0),
  );
  if (hosts.size === 0) throw new Error('Trusted export hosts are required');

  return async (event): Promise<FunctionUrlResponse> => {
    const method = event.requestContext.http.method.toUpperCase();
    const path = event.rawPath ?? '';
    if (method === 'GET' && path.startsWith('/orihime-receipts/download/')) {
      return download(path, dependencies.store, now, hosts);
    }
    if (method !== 'POST') {
      return response(405, { error: 'method_not_allowed' }, { Allow: 'POST' });
    }
    const origin = header(event, 'origin');
    if (origin !== undefined && origin !== publicOrigin.origin) {
      return response(403, { error: 'forbidden' });
    }
    if (!hasValidBodyHash(event)) return response(400, { error: 'invalid_request' });
    if (path === '/orihime-receipts') {
      return create(event, dependencies, now, randomBytes, apiOrigin, hosts);
    }
    if (path === '/orihime-receipts/resolve') {
      return resolve(event, dependencies.store, now, publicOrigin, hosts);
    }
    return response(404, { error: 'not_found' });
  };
}

async function create(
  event: FunctionUrlEvent,
  dependencies: ReceiptRelayDependencies,
  now: () => Date,
  randomBytes: (size: number) => Uint8Array,
  apiOrigin: URL,
  hosts: ReadonlySet<string>,
): Promise<FunctionUrlResponse> {
  const authorization = header(event, 'x-orihime-authorization');
  if (!isBearerAuthorization(authorization)) return response(401, { error: 'unauthorized' });
  const parsed = parseBody(event, createSchema);
  if ('error' in parsed) {
    return response(parsed.error, {
      error: parsed.error === 413 ? 'payload_too_large' : 'invalid_request',
    });
  }

  const scenarioPage = parsed.value.scenario_page;
  if (scenarioPage !== undefined && dependencies.store.putPdf === undefined) {
    return response(503, { error: 'receipt_unavailable' });
  }

  const statusResponse = await fetchExportStatus(
    dependencies.fetch,
    apiOrigin,
    parsed.value.job_id,
    authorization,
  );
  if ('error' in statusResponse) return statusResponse.error;
  const expiresAt = signedUrlExpiry(statusResponse.status.download_url, hosts, now());
  if (expiresAt === null) return response(422, { error: 'export_not_ready' });
  const capped = new Date(Math.min(expiresAt.getTime(), now().getTime() + 5 * 60_000));
  if (capped.getTime() <= now().getTime()) return response(422, { error: 'export_not_ready' });

  let scenarioPng: Uint8Array | undefined;
  if (scenarioPage !== undefined) {
    try {
      scenarioPng = decodeOrihimeScenarioPng(scenarioPage);
    } catch {
      return response(400, { error: 'invalid_request' });
    }
  }

  let composedPdf: Uint8Array | undefined;
  if (scenarioPng !== undefined) {
    const source = await fetchSourcePdf(
      dependencies.fetch,
      statusResponse.status.download_url,
      hosts,
      now(),
    );
    if ('error' in source) return source.error;
    try {
      composedPdf = await appendOrihimeScenarioPage(source.bytes, scenarioPng);
    } catch {
      return response(502, { error: 'export_unavailable' });
    }
    if (composedPdf.byteLength > ORIHIME_COMPOSED_PDF_MAX_BYTES) {
      return response(502, { error: 'export_unavailable' });
    }
  }

  const record: ReceiptRecord = {
    downloadUrl: statusResponse.status.download_url,
    expiresAt: capped.toISOString(),
    ...(composedPdf === undefined ? {} : { hasScenario: true }),
  };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const token = base64url(randomBytes(16));
    if (!TOKEN_PATTERN.test(token)) return response(503, { error: 'receipt_unavailable' });
    try {
      if (composedPdf !== undefined) await dependencies.store.putPdf?.(token, composedPdf);
      if (await dependencies.store.put(token, record)) {
        return response(201, { receipt_token: token, expires_at: record.expiresAt });
      }
    } catch {
      return response(503, { error: 'receipt_unavailable' });
    }
  }
  return response(503, { error: 'receipt_unavailable' });
}

async function fetchExportStatus(
  fetcher: typeof fetch,
  apiOrigin: URL,
  jobId: string,
  authorization: string,
): Promise<{ status: z.infer<typeof upstreamSchema> } | { error: FunctionUrlResponse }> {
  let upstream: Response;
  try {
    upstream = await fetcher(new URL(`/api/web/exports/${jobId}`, apiOrigin), {
      method: 'GET',
      redirect: 'error',
      headers: { Authorization: authorization, Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return { error: response(502, { error: 'export_unavailable' }) };
  }
  if (upstream.status === 401 || upstream.status === 403 || upstream.status === 404) {
    return {
      error: response(upstream.status, {
        error: upstream.status === 404 ? 'not_found' : 'unauthorized',
      }),
    };
  }
  if (!upstream.ok) return { error: response(502, { error: 'export_unavailable' }) };
  const upstreamBody = await boundedResponseText(upstream, MAX_UPSTREAM_BYTES);
  if (upstreamBody === null) return { error: response(502, { error: 'export_unavailable' }) };
  try {
    return { status: upstreamSchema.parse(JSON.parse(upstreamBody)) };
  } catch {
    return { error: response(422, { error: 'export_not_ready' }) };
  }
}

async function fetchSourcePdf(
  fetcher: typeof fetch,
  sourceUrl: string,
  hosts: ReadonlySet<string>,
  current: Date,
): Promise<{ bytes: Uint8Array } | { error: FunctionUrlResponse }> {
  if (signedUrlExpiry(sourceUrl, hosts, current) === null) {
    return { error: response(422, { error: 'export_not_ready' }) };
  }
  let source: Response;
  try {
    source = await fetcher(sourceUrl, {
      method: 'GET',
      redirect: 'error',
      headers: { Accept: 'application/pdf' },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return { error: response(502, { error: 'export_unavailable' }) };
  }
  if (!source.ok || !isPdfContentType(source.headers.get('content-type'))) {
    return { error: response(502, { error: 'export_unavailable' }) };
  }
  const bytes = await boundedResponseBytes(source, ORIHIME_SOURCE_PDF_MAX_BYTES);
  return bytes === null
    ? { error: response(502, { error: 'export_unavailable' }) }
    : { bytes };
}

async function resolve(
  event: FunctionUrlEvent,
  store: ReceiptStore,
  now: () => Date,
  publicOrigin: URL,
  hosts: ReadonlySet<string>,
): Promise<FunctionUrlResponse> {
  const parsed = parseBody(event, resolveSchema);
  if ('error' in parsed) {
    return response(parsed.error, {
      error: parsed.error === 413 ? 'payload_too_large' : 'invalid_request',
    });
  }
  const loaded = await loadFreshRecord(store, parsed.value.receipt_token, now, hosts);
  if ('error' in loaded) return loaded.error;
  const downloadUrl = loaded.record.hasScenario === true
    ? new URL(`/orihime-receipts/download/${parsed.value.receipt_token}`, publicOrigin).toString()
    : loaded.record.downloadUrl;
  return response(200, {
    download_url: downloadUrl,
    expires_at: loaded.record.expiresAt,
  });
}

async function download(
  path: string,
  store: ReceiptStore,
  now: () => Date,
  hosts: ReadonlySet<string>,
): Promise<FunctionUrlResponse> {
  const match = /^\/orihime-receipts\/download\/([A-Za-z0-9_-]{22})$/u.exec(path);
  if (match?.[1] === undefined) return response(404, { error: 'not_found' });
  const loaded = await loadFreshRecord(store, match[1], now, hosts);
  if ('error' in loaded) return loaded.error;
  if (loaded.record.hasScenario !== true || store.signPdf === undefined) {
    return response(404, { error: 'not_found' });
  }
  let signed: string;
  try {
    signed = await store.signPdf(match[1], loaded.expires);
  } catch {
    return response(503, { error: 'receipt_unavailable' });
  }
  if (!isSafeHttpsUrl(signed)) return response(503, { error: 'receipt_unavailable' });
  return {
    statusCode: 302,
    headers: standardHeaders({ location: signed }),
    body: '',
  };
}

async function loadFreshRecord(
  store: ReceiptStore,
  token: string,
  now: () => Date,
  hosts: ReadonlySet<string>,
): Promise<{ record: ReceiptRecord; expires: Date } | { error: FunctionUrlResponse }> {
  let record: ReceiptRecord | null;
  try {
    record = await store.get(token);
  } catch {
    return { error: response(503, { error: 'receipt_unavailable' }) };
  }
  if (record === null) return { error: response(404, { error: 'not_found' }) };
  const expires = new Date(record.expiresAt);
  if (!Number.isFinite(expires.getTime()) || expires.getTime() <= now().getTime()) {
    return { error: response(410, { error: 'expired' }) };
  }
  const signedExpiry = signedUrlExpiry(record.downloadUrl, hosts, now());
  if (signedExpiry === null || signedExpiry.getTime() < expires.getTime()) {
    return { error: response(410, { error: 'expired' }) };
  }
  return { record, expires };
}

function parseBody<T extends z.ZodType>(
  event: FunctionUrlEvent,
  schema: T,
): { value: z.infer<T> } | { error: 400 | 413 } {
  if (event.isBase64Encoded || event.body === undefined) return { error: 400 };
  if (byteLength(event.body) > MAX_BODY_BYTES) return { error: 413 };
  try {
    const result = schema.safeParse(JSON.parse(event.body));
    return result.success ? { value: result.data } : { error: 400 };
  } catch {
    return { error: 400 };
  }
}

function isBearerAuthorization(value: string | undefined): value is string {
  return value !== undefined
    && value.length <= MAX_JWT_BYTES + 7
    && /^Bearer [^\s]+$/u.test(value);
}

function hasValidBodyHash(event: FunctionUrlEvent): boolean {
  const body = event.body;
  const provided = header(event, 'x-amz-content-sha256');
  return body !== undefined
    && provided !== undefined
    && /^[0-9a-f]{64}$/iu.test(provided)
    && createHash('sha256').update(body).digest('hex') === provided.toLowerCase();
}

function header(event: FunctionUrlEvent, name: string): string | undefined {
  const headers = event.headers ?? {};
  const key = Object.keys(headers).find((candidate) => candidate.toLowerCase() === name);
  return key === undefined ? undefined : headers[key];
}

function response(
  statusCode: number,
  payload: Record<string, string>,
  extra: Record<string, string> = {},
): FunctionUrlResponse {
  return { statusCode, headers: standardHeaders(extra), body: JSON.stringify(payload) };
}

function standardHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    ...extra,
  };
}

function signedUrlExpiry(
  value: string,
  hosts: ReadonlySet<string>,
  current: Date,
): Date | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    url.protocol !== 'https:'
    || url.username !== ''
    || url.password !== ''
    || url.port !== ''
    || !hosts.has(url.hostname.toLowerCase())
  ) return null;
  if (!(new RegExp(`^/exports/${UUID_SOURCE}/episodes/${UUID_SOURCE}/${UUID_SOURCE}\\.pdf$`, 'iu')).test(url.pathname)) {
    return null;
  }
  const date = url.searchParams.get('X-Amz-Date');
  const seconds = url.searchParams.get('X-Amz-Expires');
  const signature = url.searchParams.get('X-Amz-Signature');
  if (
    date === null
    || seconds === null
    || signature === null
    || !SIGNATURE_PATTERN.test(signature)
    || !/^\d{8}T\d{6}Z$/u.test(date)
    || !/^\d+$/u.test(seconds)
  ) return null;
  const issued = new Date(
    `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${date.slice(9, 11)}:${date.slice(11, 13)}:${date.slice(13, 15)}Z`,
  );
  const ttl = Number(seconds);
  if (!Number.isSafeInteger(ttl) || ttl < 1 || ttl > 604800 || !Number.isFinite(issued.getTime())) {
    return null;
  }
  const expiry = new Date(issued.getTime() + ttl * 1000);
  return expiry.getTime() > current.getTime() ? expiry : null;
}

async function boundedResponseText(responseValue: Response, maximum: number): Promise<string | null> {
  const bytes = await boundedResponseBytes(responseValue, maximum);
  return bytes === null ? null : new TextDecoder().decode(bytes);
}

async function boundedResponseBytes(responseValue: Response, maximum: number): Promise<Uint8Array | null> {
  const length = responseValue.headers.get('content-length');
  if (length !== null && (!/^\d+$/u.test(length) || Number(length) > maximum)) return null;
  const body = responseValue.body;
  if (body === null) return new Uint8Array();
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > maximum) {
        await reader.cancel();
        return null;
      }
      chunks.push(part.value);
    }
    return concat(chunks, total);
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

function concat(chunks: readonly Uint8Array[], total: number): Uint8Array {
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

function isPdfContentType(value: string | null): boolean {
  return value?.split(';', 1)[0]?.trim().toLowerCase() === 'application/pdf';
}

function isSafeHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.username === '' && url.password === '';
  } catch {
    return false;
  }
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function parseFixedHttpsOrigin(value: string): URL {
  const url = new URL(value);
  if (
    url.protocol !== 'https:'
    || url.pathname !== '/'
    || url.search
    || url.hash
    || url.username
    || url.password
    || url.port
  ) throw new Error('Configured origin must be an HTTPS origin');
  return url;
}

function parseApiOrigin(value: string): URL {
  const url = parseFixedHttpsOrigin(value);
  if (url.origin !== 'https://app.lyra-editor.com') throw new Error('API origin is not allowed');
  return url;
}

function base64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url');
}

function secureRandomBytes(size: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(size));
}

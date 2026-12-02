const tokenPattern = /^[A-Za-z0-9_-]{22}$/u;
const jobPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const requestTimeoutMs = 45_000;
const maxScenarioBase64Length = 2_000_000;

export class ReceiptError extends Error {
  public readonly kind: 'expired' | 'invalid' | 'unavailable';
  public constructor(kind: 'expired' | 'invalid' | 'unavailable') {
    super(kind === 'expired' ? '受取リンクの有効期限が切れています。展示端末で新しいQRを表示してください。' : kind === 'invalid' ? '受取リンクを確認できません。QRコードをもう一度読み取ってください。' : '受取リンクを準備できませんでした。もう一度お試しください。');
    this.name = 'ReceiptError';
    this.kind = kind;
  }
}

export type ReceiptLocation = { type: 'short'; token: string } | { type: 'legacy'; url: string } | { type: 'invalid' };
export interface ShortReceipt { receipt_token: string; expires_at: string }
export interface ResolvedReceipt { download_url: string; expires_at: string }

export function buildReceiptLandingUrl(origin: string, token: string): string {
  if (!tokenPattern.test(token)) throw new ReceiptError('invalid');
  const landing = new URL('/', origin);
  landing.searchParams.set('receive', '1');
  landing.hash = new URLSearchParams({ r: token }).toString();
  return landing.toString();
}

export function parseReceiptLocation(hash: string): ReceiptLocation {
  const params = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
  if (Array.from(params.keys()).length !== 1) return { type: 'invalid' };
  const token = params.get('r');
  if (token !== null) return tokenPattern.test(token) ? { type: 'short', token } : { type: 'invalid' };
  const url = params.get('url');
  return url !== null && url.length > 0 && url.length <= 6000 ? { type: 'legacy', url } : { type: 'invalid' };
}

export async function createShortReceipt(authToken: string, jobId: string, signal?: AbortSignal, scenarioPage?: string): Promise<ShortReceipt> {
  if (!jobPattern.test(jobId) || authToken.length === 0 || authToken.length > 8192) throw new ReceiptError('invalid');
  if (scenarioPage !== undefined && (scenarioPage.length === 0 || scenarioPage.length > maxScenarioBase64Length)) throw new ReceiptError('invalid');
  const payload: Record<string, string> = { job_id: jobId };
  if (scenarioPage !== undefined) payload.scenario_page = scenarioPage;
  const record = await postReceiptJson('/orihime-receipts', payload, authToken, signal);
  if (!isRecord(record) || typeof record.receipt_token !== 'string' || !tokenPattern.test(record.receipt_token) || !isExpiry(record.expires_at)) throw new ReceiptError('unavailable');
  return { receipt_token: record.receipt_token, expires_at: record.expires_at };
}

export async function resolveShortReceipt(token: string, signal?: AbortSignal): Promise<ResolvedReceipt> {
  if (!tokenPattern.test(token)) throw new ReceiptError('invalid');
  const record = await postReceiptJson('/orihime-receipts/resolve', { receipt_token: token }, undefined, signal);
  if (!isRecord(record) || typeof record.download_url !== 'string' || record.download_url.length === 0 || record.download_url.length > 6000 || !isExpiry(record.expires_at)) throw new ReceiptError('invalid');
  return { download_url: record.download_url, expires_at: record.expires_at };
}

async function postReceiptJson(path: string, value: Record<string, string>, token?: string, signal?: AbortSignal): Promise<unknown> {
  const body = JSON.stringify(value);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body));
  const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  if (signal?.aborted) throw new DOMException('受取を中止しました。', 'AbortError');
  const request = new AbortController();
  const abort = (): void => request.abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(abort, requestTimeoutMs);
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', 'x-amz-content-sha256': hash };
    if (token !== undefined) headers['X-Orihime-Authorization'] = `Bearer ${token}`;
    const response = await fetch(path, { method: 'POST', headers, body, signal: request.signal, referrerPolicy: 'no-referrer', credentials: 'omit', cache: 'no-store' });
    if (!response.ok) throw new ReceiptError(response.status === 410 ? 'expired' : response.status === 404 ? 'invalid' : 'unavailable');
    const text = await response.text();
    if (text.length > 16_384) throw new ReceiptError('invalid');
    return JSON.parse(text) as unknown;
  } catch (error: unknown) {
    if (signal?.aborted) throw new DOMException('受取を中止しました。', 'AbortError');
    if (error instanceof ReceiptError) throw error;
    throw new ReceiptError('unavailable');
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
function isExpiry(value: unknown): value is string { return typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value)); }

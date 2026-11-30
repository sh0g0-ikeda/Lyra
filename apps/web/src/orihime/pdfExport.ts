const PREFIX = 'orihime.pdf-export.';
const ACTIVE_CONFLICT = 'An equivalent episode export is already active';
const MAX_RESPONSE_BYTES = 16 * 1024;

type StoragePort = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export interface OrihimePdfExportPage { id: string; generated_image: unknown; }
export interface OrihimePdfExportRequest {
  token: string;
  episodeId: string;
  organizationId?: string | null;
  filename: string;
  pages: readonly OrihimePdfExportPage[];
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
}
export interface OrihimePdfExporterOptions {
  storage?: StoragePort;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  maxPolls?: number;
  pollMs?: number;
  baseUrl?: string;
  requestTimeoutMs?: number;
}
interface Attempt { fingerprint: string; idempotencyKey: string; jobId?: string; }
interface JsonResponse { status: number; ok: boolean; body: unknown; }

/** Saves only opaque admission state; credentials and signed download URLs never enter storage. */
export class OrihimePdfExporter {
  private readonly storage: StoragePort | undefined;
  private readonly fetcher: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly maxPolls: number;
  private readonly pollMs: number;
  private readonly baseUrl: string;
  private readonly requestTimeoutMs: number;
  private readonly active = new Map<string, { fingerprint: string; promise: Promise<string> }>();

  public constructor(options: OrihimePdfExporterOptions = {}) {
    this.storage = options.storage ?? (typeof sessionStorage === 'undefined' ? undefined : sessionStorage);
    this.fetcher = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.maxPolls = positive(options.maxPolls, 900);
    this.pollMs = positive(options.pollMs, 1_000);
    this.baseUrl = options.baseUrl ?? '';
    this.requestTimeoutMs = positive(options.requestTimeoutMs, 20_000);
  }

  public prepare(input: OrihimePdfExportRequest): Promise<string> {
    validateInput(input);
    const key = cacheKey(input.episodeId);
    const fingerprint = fingerprintOf(input);
    const running = this.active.get(key);
    if (running !== undefined) {
      return running.fingerprint === fingerprint ? running.promise : Promise.reject(new Error('PDF出力の準備中です。完了後にもう一度お試しください。'));
    }
    const promise = this.run(input, key, fingerprint).finally(() => { this.active.delete(key); });
    this.active.set(key, { fingerprint, promise });
    return promise;
  }

  private async run(input: OrihimePdfExportRequest, key: string, fingerprint: string): Promise<string> {
    let attempt = this.read(key);
    if (attempt?.fingerprint !== fingerprint) {
      if (attempt !== undefined) this.remove(key, input.signal);
      attempt = undefined;
    }
    if (attempt === undefined) {
      attempt = { fingerprint, idempotencyKey: newKey() };
      this.write(key, attempt, input.signal);
    }
    if (attempt.jobId === undefined) attempt = await this.admit(input, key, attempt);
    return this.poll(input, key, attempt);
  }

  private async admit(input: OrihimePdfExportRequest, key: string, attempt: Attempt): Promise<Attempt> {
    for (let retries = 0; ; retries += 1) {
      this.progress(input, 'PDF出力を開始しています。');
      const response = await this.post(input, attempt.idempotencyKey);
      const body = response.body;
      this.abortIfNeeded(input.signal);
      if (response.status === 202) {
        const jobId = readJobId(body);
        if (jobId === null) throw new Error('PDF出力を開始できませんでした。もう一度お試しください。');
        const accepted = { ...attempt, jobId };
        this.write(key, accepted, input.signal);
        return accepted;
      }
      if (isActiveConflict(response.status, body) && retries + 1 < this.maxPolls) {
        this.progress(input, 'ほかのPDF出力の完了を待っています。');
        await this.wait(input.signal);
        continue;
      }
      throw admissionError(response.status);
    }
  }

  private async poll(input: OrihimePdfExportRequest, key: string, attempt: Attempt): Promise<string> {
    if (attempt.jobId === undefined) throw new Error('PDF出力を開始できませんでした。もう一度お試しください。');
    for (let index = 0; index < this.maxPolls; index += 1) {
      this.progress(input, 'PDF出力を準備しています。');
      const response = await this.status(input, attempt.jobId);
      const body = response.body;
      this.abortIfNeeded(input.signal);
      if (!response.ok) throw statusError(response.status);
      const state = readStatus(body);
      if (state === null) throw new Error('PDF出力の状態を確認できませんでした。もう一度お試しください。');
      if (expired(body)) { this.remove(key, input.signal); throw new Error('PDF出力の有効期限が切れました。もう一度お試しください。'); }
      if (state === 'failed' || state === 'canceled' || state === 'cancelled') {
        this.remove(key, input.signal);
        throw new Error(state === 'failed' ? 'PDF出力に失敗しました。' : 'PDF出力は取り消されました。');
      }
      if (state === 'completed') {
        if (!readyDownload(body)) { this.remove(key, input.signal); throw new Error('PDF出力を完了できませんでした。'); }
        return attempt.jobId;
      }
      this.progress(input, state === 'queued' ? 'PDFを作成する順番を待っています。この画面を開いたままお待ちください。' : 'PDFを作成しています。この画面を開いたままお待ちください。');
      if (index + 1 < this.maxPolls) await this.wait(input.signal);
    }
    throw new Error('PDF出力の確認がタイムアウトしました。もう一度お試しください。');
  }

  private async post(input: OrihimePdfExportRequest, idempotencyKey: string): Promise<JsonResponse> {
    try {
      return await this.requestJson(input, `/api/web/episodes/${encodeURIComponent(input.episodeId)}/exports${query(input.organizationId)}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${input.token}`, 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({ format: 'pdf', page_ids: input.pages.map((page) => page.id), filename: input.filename }),
      });
    } catch {
      this.abortIfNeeded(input.signal);
      throw new Error('PDF出力を開始できませんでした。もう一度お試しください。');
    }
  }

  private async status(input: OrihimePdfExportRequest, jobId: string): Promise<JsonResponse> {
    try {
      return await this.requestJson(input, `/api/web/exports/${encodeURIComponent(jobId)}${query(input.organizationId, { export_contract: 'v1' })}`, {
        headers: { Authorization: `Bearer ${input.token}` },
      });
    } catch {
      this.abortIfNeeded(input.signal);
      throw new Error('PDF出力の状態を確認できませんでした。もう一度お試しください。');
    }
  }

  private async requestJson(input: OrihimePdfExportRequest, path: string, init: RequestInit): Promise<JsonResponse> {
    this.abortIfNeeded(input.signal);
    const controller = new AbortController();
    const abort = (): void => { controller.abort(); };
    input.signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, this.requestTimeoutMs);
    try {
      const response = await this.fetcher(this.url(path), { ...init, signal: controller.signal, cache: 'no-store', redirect: 'error' });
      const body = await readJson(response);
      this.abortIfNeeded(input.signal);
      return { status: response.status, ok: response.ok, body };
    } finally {
      clearTimeout(timer);
      input.signal?.removeEventListener('abort', abort);
    }
  }

  private async wait(signal: AbortSignal | undefined): Promise<void> {
    this.abortIfNeeded(signal);
    await this.sleep(this.pollMs);
    this.abortIfNeeded(signal);
  }
  private url(path: string): string { return `${this.baseUrl.replace(/\/$/u, '')}${path}`; }
  private progress(input: OrihimePdfExportRequest, message: string): void { if (!input.signal?.aborted) input.onProgress?.(message); }
  private abortIfNeeded(signal: AbortSignal | undefined): void { if (signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError'); }
  private read(key: string): Attempt | undefined {
    const raw = this.storage?.getItem(key);
    if (raw === null || raw === undefined) return undefined;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!validAttempt(parsed)) throw new Error('invalid');
      return parsed;
    } catch { this.storage?.removeItem(key); return undefined; }
  }
  private write(key: string, attempt: Attempt, signal: AbortSignal | undefined): void { this.abortIfNeeded(signal); this.storage?.setItem(key, JSON.stringify(attempt)); }
  private remove(key: string, signal: AbortSignal | undefined): void { this.abortIfNeeded(signal); this.storage?.removeItem(key); }
}

function validateInput(input: OrihimePdfExportRequest): void {
  if (!input.token || !input.episodeId || !input.filename || input.pages.length === 0 || input.pages.some((page) => !page.id)) throw new Error('PDF出力の内容を確認してください。');
}
function fingerprintOf(input: OrihimePdfExportRequest): string {
  return JSON.stringify({ episodeId: input.episodeId, organizationId: input.organizationId ?? null, filename: input.filename,
    pages: input.pages.map((page) => ({ id: page.id, image: imageIdentity(page.generated_image) })) });
}
function imageIdentity(value: unknown): Record<string, string> {
  if (!record(value)) return {};
  const aliases: Record<string, string> = {
    s3_key: 's3_key', s3Key: 's3_key', object_key: 'object_key', objectKey: 'object_key', image_id: 'image_id', imageId: 'image_id', id: 'image_id',
    generation_id: 'generation_id', generationId: 'generation_id', generated_at: 'generated_at', generatedAt: 'generated_at', content_hash: 'content_hash', contentHash: 'content_hash',
    sha256: 'sha256', checksum: 'checksum', etag: 'etag', e_tag: 'etag', cdn_url: 'url', cdnUrl: 'url', url: 'url',
  };
  const result: Record<string, string> = {};
  for (const [source, target] of Object.entries(aliases)) {
    const raw = value[source];
    if (typeof raw === 'string' && raw.length > 0 && result[target] === undefined) result[target] = target === 'url' ? stableUrl(raw) : raw;
  }
  return Object.fromEntries(Object.entries(result).sort(([left], [right]) => left.localeCompare(right)));
}
function stableUrl(value: string): string { try { const url = new URL(value); url.search = ''; url.hash = ''; return url.toString(); } catch { return value; } }
function query(organizationId: string | null | undefined, extra: Record<string, string> = {}): string {
  const values = new URLSearchParams(extra); if (organizationId) values.set('organization_id', organizationId); const text = values.toString(); return text ? `?${text}` : '';
}
async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.length > MAX_RESPONSE_BYTES) throw new Error('PDF出力の応答を確認できませんでした。');
  try { return text.length === 0 ? null : JSON.parse(text); } catch { return null; }
}
function readJobId(value: unknown): string | null { return record(value) && typeof value.job_id === 'string' && value.job_id.length > 0 ? value.job_id : null; }
function readStatus(value: unknown): string | null { return record(value) && typeof value.status === 'string' ? value.status : null; }
function expired(value: unknown): boolean {
  if (!record(value) || typeof value.expires_at !== 'string') return false;
  const timestamp = Date.parse(value.expires_at); return Number.isFinite(timestamp) && timestamp <= Date.now();
}
function readyDownload(value: unknown): boolean {
  if (!record(value) || typeof value.download_url !== 'string' || !https(value.download_url)) return false;
  if (typeof value.expires_at !== 'string') return true;
  const timestamp = Date.parse(value.expires_at); return Number.isFinite(timestamp) && timestamp > Date.now();
}
function https(value: string): boolean { try { return new URL(value).protocol === 'https:'; } catch { return false; } }
function isActiveConflict(status: number, value: unknown): boolean {
  if (status !== 409 || !record(value) || !record(value.error)) return false;
  return value.error.code === 'CONFLICT' && value.error.message === ACTIVE_CONFLICT;
}
function admissionError(status: number): Error {
  if (status === 401) return new Error('ログインの有効期限が切れました。再度ログインしてください。');
  if (status === 403) return new Error('PDF出力の権限がありません。');
  if (status === 413 || status === 422) return new Error('PDF出力の内容を確認してください。');
  return new Error('PDF出力を開始できませんでした。');
}
function statusError(status: number): Error {
  if (status === 401) return new Error('ログインの有効期限が切れました。再度ログインしてください。');
  if (status === 403) return new Error('PDF出力の権限がありません。');
  return new Error('PDF出力の状態を確認できませんでした。もう一度お試しください。');
}
function cacheKey(episodeId: string): string { return `${PREFIX}${episodeId}`; }
function validAttempt(value: unknown): value is Attempt {
  return record(value) && typeof value.fingerprint === 'string' && value.fingerprint.length > 0
    && typeof value.idempotencyKey === 'string' && /^[\x21-\x7e]{8,128}$/u.test(value.idempotencyKey)
    && (value.jobId === undefined || typeof value.jobId === 'string');
}
function newKey(): string {
  if (typeof crypto?.randomUUID !== 'function') throw new Error('PDF出力を開始できませんでした。');
  return `orihime-${crypto.randomUUID()}`;
}
function positive(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 1) throw new Error('PDF出力の設定が不正です。');
  return value;
}
function record(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }

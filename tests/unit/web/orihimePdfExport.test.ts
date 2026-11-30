import { describe, expect, it } from 'vitest';
import { OrihimePdfExporter } from '../../../apps/web/src/orihime/pdfExport.js';

const episodeId = '33333333-3333-4333-8333-333333333333';
const pageIds = [
  '55555555-5555-4555-8555-555555555555',
  '66666666-6666-4666-8666-666666666666',
];

describe('OrihimePdfExporter', () => {
  it('標準fetchをブラウザのグローバルオブジェクトに結び付けて呼び出す', async () => {
    const originalFetch = globalThis.fetch;
    const scripted = scriptedFetch([accepted('job-1'), completed()]);
    globalThis.fetch = function(this: unknown, input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      if (this !== globalThis) throw new TypeError('Illegal invocation');
      return scripted.fetch(input, init);
    };
    try {
      const subject = new OrihimePdfExporter({ storage: new MemoryStorage(), sleep: async () => undefined, maxPolls: 3 });
      await expect(subject.prepare(request())).resolves.toBe('job-1');
    } finally { globalThis.fetch = originalFetch; }
  });

  it('POST前に受付キーを保存し、再読込後は受付済みjobを再開する', async () => {
    const storage = new MemoryStorage();
    const firstFetch = scriptedFetch([
      accepted('job-1'),
      completed(),
    ]);
    const first = exporter(storage, firstFetch);

    await expect(first.prepare(request())).resolves.toBe('job-1');
    const firstPost = firstFetch.calls[0]!;
    expect(firstPost.url).toContain(`/api/web/episodes/${episodeId}/exports`);
    const key = firstPost.headers.get('Idempotency-Key');
    expect(key).toMatch(/^orihime-[\w-]+$/u);
    expect(JSON.parse(storage.getItem(cacheKey()) ?? '{}')).toMatchObject({
      idempotencyKey: key,
      jobId: 'job-1',
    });

    const resumedFetch = scriptedFetch([completed()]);
    const resumed = exporter(storage, resumedFetch);
    await expect(resumed.prepare(request())).resolves.toBe('job-1');
    expect(resumedFetch.calls).toHaveLength(1);
    expect(resumedFetch.calls[0]!.url).toContain('/api/web/exports/job-1');
    expect(resumedFetch.calls[0]!.headers.get('Authorization')).toBe('Bearer token');
  });

  it('同一リクエストの同時実行は1回の受付とポーリングにまとめる', async () => {
    const storage = new MemoryStorage();
    let releaseAdmission: (() => void) | undefined;
    const admission = new Promise<Response>((resolve) => { releaseAdmission = () => resolve(accepted('job-1')); });
    const fetcher = scriptedFetch([admission, completed()]);
    const subject = exporter(storage, fetcher);

    const first = subject.prepare(request());
    const second = subject.prepare(request());
    expect(first).toBe(second);
    releaseAdmission?.();
    await expect(first).resolves.toBe('job-1');
    expect(fetcher.calls).toHaveLength(2);
  });

  it('旧クライアント由来のactive export競合だけを同じキーで待機して再受付する', async () => {
    const storage = new MemoryStorage();
    const fetcher = scriptedFetch([
      conflict('An equivalent episode export is already active'),
      accepted('job-2'),
      completed(),
    ]);
    const sleeper = new SleepSpy();

    await expect(exporter(storage, fetcher, sleeper).prepare(request())).resolves.toBe('job-2');
    expect(sleeper.calls).toEqual([1]);
    const posts = fetcher.calls.filter((call) => call.url.includes('/episodes/'));
    expect(posts).toHaveLength(2);
    expect(posts[0]!.headers.get('Idempotency-Key')).toBe(posts[1]!.headers.get('Idempotency-Key'));
  });

  it('関係のない競合は繰り返さずサーバー文言を表示しない', async () => {
    const storage = new MemoryStorage();
    const fetcher = scriptedFetch([conflict('Idempotency-Key is already used for a different export request')]);

    await expect(exporter(storage, fetcher).prepare(request())).rejects.toThrow('PDF出力を開始できませんでした。');
    expect(fetcher.calls).toHaveLength(1);
  });

  it('先行PDFが3回以上の確認で待機中でも同じ受付キーで完了を待つ', async () => {
    const storage = new MemoryStorage();
    const fetcher = scriptedFetch([
      ...Array.from({ length: 4 }, () => conflict('An equivalent episode export is already active')),
      accepted('job-1'), completed(),
    ]);
    const subject = new OrihimePdfExporter({ storage, fetch: fetcher.fetch, sleep: async () => undefined, maxPolls: 6, pollMs: 1 });
    await expect(subject.prepare(request())).resolves.toBe('job-1');
    const posts = fetcher.calls.filter(call => call.url.includes('/episodes/'));
    expect(posts).toHaveLength(5);
    expect(new Set(posts.map(call => call.headers.get('Idempotency-Key'))).size).toBe(1);
  });

  it('受付応答を失ってもPOST前に保存した同じキーで受付を再確認する', async () => {
    const storage = new MemoryStorage();
    let firstKey: string | null = null;
    const lostResponse: typeof fetch = async (_url, init) => {
      firstKey = new Headers(init?.headers).get('Idempotency-Key');
      expect(JSON.parse(storage.getItem(cacheKey()) ?? '{}').idempotencyKey).toBe(firstKey);
      throw new TypeError('connection interrupted');
    };
    await expect(new OrihimePdfExporter({ storage, fetch: lostResponse }).prepare(request())).rejects.toThrow('PDF出力を開始できませんでした。');
    const resumed = scriptedFetch([accepted('job-1'), completed()]);
    await expect(exporter(storage, resumed).prepare(request())).resolves.toBe('job-1');
    expect(resumed.calls[0]!.headers.get('Idempotency-Key')).toBe(firstKey);
  });

  it('応答が来ない要求を期限で中断し、次回の再開に必要な受付記録を残す', async () => {
    const storage = new MemoryStorage();
    const stalled: typeof fetch = async (_url, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
    });
    const subject = new OrihimePdfExporter({ storage, fetch: stalled, requestTimeoutMs: 1 });
    await expect(subject.prepare(request())).rejects.toThrow('PDF出力を開始できませんでした。');
    expect(JSON.parse(storage.getItem(cacheKey()) ?? '{}').idempotencyKey).toBeTruthy();
  });

  it('生成画像の安定した識別子が変われば新しい試行を作る', async () => {
    const storage = new MemoryStorage();
    const firstFetcher = scriptedFetch([accepted('job-old'), completed()]);
    await expect(exporter(storage, firstFetcher).prepare(request())).resolves.toBe('job-old');
    const firstKey = firstFetcher.calls[0]!.headers.get('Idempotency-Key');

    const secondFetcher = scriptedFetch([accepted('job-new'), completed()]);
    await expect(exporter(storage, secondFetcher).prepare(request({ imageId: 'image-v2' }))).resolves.toBe('job-new');
    expect(secondFetcher.calls[0]!.headers.get('Idempotency-Key')).not.toBe(firstKey);
  });

  it('一時的な状態取得失敗では試行を残し、次回はPOSTせず再開する', async () => {
    const storage = new MemoryStorage();
    const failing = scriptedFetch([accepted('job-1'), new Response('', { status: 503 })]);
    await expect(exporter(storage, failing).prepare(request())).rejects.toThrow('PDF出力の状態を確認できませんでした。もう一度お試しください。');

    const retry = scriptedFetch([completed()]);
    await expect(exporter(storage, retry).prepare(request())).resolves.toBe('job-1');
    expect(retry.calls).toHaveLength(1);
    expect(retry.calls[0]!.url).toContain('/api/web/exports/job-1');
  });

  it('終了またはダウンロード不完全な完了では試行を削除して再実行可能にする', async () => {
    const storage = new MemoryStorage();
    const failed = scriptedFetch([accepted('job-1'), status({ status: 'failed' })]);
    await expect(exporter(storage, failed).prepare(request())).rejects.toThrow('PDF出力に失敗しました。');
    expect(storage.getItem(cacheKey())).toBeNull();

    const incomplete = scriptedFetch([accepted('job-2'), status({ status: 'completed' })]);
    await expect(exporter(storage, incomplete).prepare(request())).rejects.toThrow('PDF出力を完了できませんでした。');
    expect(storage.getItem(cacheKey())).toBeNull();
  });

  it('受付とすべての状態取得に組織スコープを付ける', async () => {
    const storage = new MemoryStorage();
    const fetcher = scriptedFetch([accepted('job-1'), completed()]);
    await expect(exporter(storage, fetcher).prepare(request({ organizationId: '22222222-2222-4222-8222-222222222222' }))).resolves.toBe('job-1');
    for (const call of fetcher.calls) expect(call.url).toContain('organization_id=22222222-2222-4222-8222-222222222222');
    expect(fetcher.calls[1]!.url).toContain('export_contract=v1');
  });

  it('中断後に遅れて届いた受付結果で保存やポーリングを再開しない', async () => {
    const storage = new MemoryStorage();
    let resolveAdmission: ((response: Response) => void) | undefined;
    const delayedAdmission = new Promise<Response>((resolve) => { resolveAdmission = resolve; });
    const fetcher = scriptedFetch([delayedAdmission]);
    const controller = new AbortController();
    const preparation = exporter(storage, fetcher).prepare({ ...request(), signal: controller.signal });
    expect(storage.getItem(cacheKey())).not.toBeNull();
    controller.abort();
    storage.removeItem(cacheKey());
    resolveAdmission?.(accepted('job-late'));
    await expect(preparation).rejects.toMatchObject({ name: 'AbortError' });
    expect(storage.getItem(cacheKey())).toBeNull();
    expect(fetcher.calls).toHaveLength(1);
  });
});

function exporter(storage: MemoryStorage, fetcher: FetchSpy, sleeper = new SleepSpy()): OrihimePdfExporter {
  return new OrihimePdfExporter({ storage, fetch: fetcher.fetch, sleep: sleeper.sleep, maxPolls: 3, pollMs: 1, baseUrl: 'https://api.lyra.test' });
}

function request(overrides: { imageId?: string; organizationId?: string } = {}) {
  return {
    token: 'token', episodeId, organizationId: overrides.organizationId ?? null, filename: 'comic.pdf',
    pages: pageIds.map((id, index) => ({ id, generated_image: { s3_key: `saved/${id}/${overrides.imageId ?? `image-${index + 1}`}.png`, generated_at: '2026-11-29T00:00:00.000Z' } })),
  };
}

function cacheKey(): string { return `orihime.pdf-export.${episodeId}`; }
function accepted(jobId: string): Response { return json({ job_id: jobId, status: 'queued' }, 202); }
function conflict(message: string): Response { return json({ error: { code: 'CONFLICT', message } }, 409); }
function completed(): Response { return status({ status: 'completed', download_url: 'https://downloads.lyra.test/export.pdf', expires_at: '2099-01-01T00:00:00.000Z' }); }
function status(value: Record<string, unknown>): Response { return json({ id: 'job', status: 'queued', expires_at: '2099-01-01T00:00:00.000Z', ...value }); }
function json(value: unknown, statusCode = 200): Response { return new Response(JSON.stringify(value), { status: statusCode, headers: { 'content-type': 'application/json' } }); }

class MemoryStorage {
  private readonly values = new Map<string, string>();
  public getItem(key: string): string | null { return this.values.get(key) ?? null; }
  public setItem(key: string, value: string): void { this.values.set(key, value); }
  public removeItem(key: string): void { this.values.delete(key); }
}

interface RecordedCall { url: string; headers: Headers; }
class FetchSpy {
  public readonly calls: RecordedCall[] = [];
  public constructor(private readonly responses: Array<Response | Promise<Response>>) {}
  public readonly fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    this.calls.push({ url: String(input), headers: new Headers(init?.headers) });
    const response = this.responses.shift();
    if (response === undefined) throw new Error('Unexpected fetch');
    return response;
  };
}
function scriptedFetch(responses: Array<Response | Promise<Response>>): FetchSpy { return new FetchSpy(responses); }
class SleepSpy {
  public readonly calls: number[] = [];
  public readonly sleep = async (ms: number): Promise<void> => { this.calls.push(ms); };
}

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { buildReceiptLandingUrl, createShortReceipt, parseReceiptLocation, ReceiptError, resolveShortReceipt } from '../../../apps/web/src/orihime/receipt.js';

const token = 'a'.repeat(22);
const jobId = '55555555-5555-4555-8555-555555555555';
const expires = '2099-01-01T00:00:00.000Z';
const originalFetch = globalThis.fetch;
const stubFetch = (fetcher: unknown) => { globalThis.fetch = fetcher as typeof fetch; };
afterEach(() => { globalThis.fetch = originalFetch; });

describe('Orihime short receipt', () => {
  it('QRには100文字未満の受取番号だけを入れ、署名URLや認証情報を含めない', () => {
    const link = buildReceiptLandingUrl('https://df7vyg7vsoo4d.cloudfront.net', token);
    expect(link.length).toBeLessThan(100);
    expect(new URL(link).hash).toBe('#r=' + token);
    expect(new URL(link).search).toBe('?receive=1');
    expect(link).not.toMatch(/X-Amz|Bearer|signature|download_url/u);
    expect(() => buildReceiptLandingUrl('https://example.test', '../bad')).toThrow(ReceiptError);
  });

  it('新しい短いリンクと従来の受取リンクを読み分け、重複した指定を拒否する', () => {
    expect(parseReceiptLocation('#r=' + token)).toEqual({ type: 'short', token });
    const url = 'https://downloads.example.test/comic.pdf?signature=test';
    expect(parseReceiptLocation('#' + new URLSearchParams({ url }).toString())).toEqual({ type: 'legacy', url });
    for (const hash of ['', '#r=bad', '#r=' + token + '&r=' + token, '#r=' + token + '&url=x']) expect(parseReceiptLocation(hash)).toEqual({ type: 'invalid' });
  });

  it('受取番号の作成ではジョブIDだけを送り、認証と本文ハッシュを別のヘッダーに入れる', async () => {
    const fetcher = vi.fn(async (_path: string, request: RequestInit) => {
      expect(_path).toBe('/orihime-receipts');
      expect(request.method).toBe('POST');
      expect(JSON.parse(String(request.body))).toEqual({ job_id: jobId });
      const headers = new Headers(request.headers);
      expect(headers.get('x-orihime-authorization')).toBe('Bearer operator-token');
      expect(headers.get('authorization')).toBeNull();
      expect(headers.get('x-amz-content-sha256')).toBe(createHash('sha256').update(String(request.body)).digest('hex'));
      return new Response(JSON.stringify({ receipt_token: token, expires_at: expires }), { status: 201 });
    });
    stubFetch(fetcher);
    await expect(createShortReceipt('operator-token', jobId)).resolves.toEqual({ receipt_token: token, expires_at: expires });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('スマホの受取では展示アカウントの認証情報を送らない', async () => {
    stubFetch(vi.fn(async (path: string, request: RequestInit) => {
      expect(path).toBe('/orihime-receipts/resolve');
      expect(JSON.parse(String(request.body))).toEqual({ receipt_token: token });
      const headers = new Headers(request.headers);
      expect(headers.get('x-orihime-authorization')).toBeNull();
      expect(headers.get('authorization')).toBeNull();
      return new Response(JSON.stringify({ download_url: 'https://downloads.example.test/comic.pdf', expires_at: expires }));
    }));
    await expect(resolveShortReceipt(token)).resolves.toEqual({ download_url: 'https://downloads.example.test/comic.pdf', expires_at: expires });
  });

  it('シナリオ画像を指定した場合にジョブIDと一緒に認証付きで送り、QRには本文を載せない', async () => {
    stubFetch(vi.fn(async (_path: string, request: RequestInit) => {
      expect(JSON.parse(String(request.body))).toEqual({ job_id: jobId, scenario_page: 'iVBORw0KGgo=valid-fixture' });
      return new Response(JSON.stringify({ receipt_token: token, expires_at: expires }), { status: 201 });
    }));
    await expect(createShortReceipt('operator-token', jobId, undefined, 'iVBORw0KGgo=valid-fixture')).resolves.toEqual({ receipt_token: token, expires_at: expires });
    expect(buildReceiptLandingUrl('https://example.test', token)).not.toContain('scenario');
  });

  it('大きすぎるシナリオ画像や中止済みの場合に送信しない', async () => {
    const fetcher = vi.fn(); stubFetch(fetcher);
    await expect(createShortReceipt('operator-token', jobId, undefined, 'x'.repeat(2_000_001))).rejects.toBeInstanceOf(ReceiptError);
    const controller = new AbortController(); controller.abort();
    await expect(createShortReceipt('operator-token', jobId, controller.signal, 'iVBORw0KGgo=')).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('期限切れや不正な応答を安全な受取エラーにする', async () => {
    stubFetch(vi.fn(async () => new Response('{}', { status: 410 })));
    await expect(resolveShortReceipt(token)).rejects.toMatchObject({ kind: 'expired' });
    stubFetch(vi.fn(async () => new Response(JSON.stringify({ download_url: 42, expires_at: expires }))));
    await expect(resolveShortReceipt(token)).rejects.toMatchObject({ kind: 'invalid' });
  });
});

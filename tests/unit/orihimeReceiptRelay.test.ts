import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { PDFDocument } from 'pdf-lib';
import { PNG } from 'pngjs';
import { createReceiptHandler, type ReceiptRecord, type ReceiptStore } from '../../ops/orihime-receipts/relay.js';
import { ORIHIME_SCENARIO_PNG_HEIGHT, ORIHIME_SCENARIO_PNG_WIDTH } from '../../ops/orihime-receipts/pdfAppendix.js';

const now = new Date('2026-11-29T00:00:00.000Z');
const jobId = '11111111-1111-4111-8111-111111111111';
const token = 'AAAAAAAAAAAAAAAAAAAAAA';
const url = `https://private-pdf.example.test/exports/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/episodes/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/${jobId}.pdf?X-Amz-Date=20261129T000000Z&X-Amz-Expires=300&X-Amz-Signature=${'a'.repeat(64)}`;

class MemoryStore implements ReceiptStore {
  public readonly records = new Map<string, ReceiptRecord>();
  public readonly pdfs = new Map<string, Uint8Array>();
  public failPut = false;
  public signedUrl: string | null = null;
  public async put(tokenValue: string, record: ReceiptRecord): Promise<boolean> { if (this.failPut) throw new Error('storage'); if (this.records.has(tokenValue)) return false; this.records.set(tokenValue, record); return true; }
  public async get(tokenValue: string): Promise<ReceiptRecord | null> { return this.records.get(tokenValue) ?? null; }
  public async putPdf(tokenValue: string, pdf: Uint8Array): Promise<void> { this.pdfs.set(tokenValue, pdf); }
  public async signPdf(tokenValue: string): Promise<string> { return this.signedUrl ?? `https://receipt-artifacts.example.test/receipts/${tokenValue}/manga.pdf?signature=test`; }
}

function handler(store = new MemoryStore(), upstream: Response = new Response(JSON.stringify({ status: 'completed', format: 'pdf', download_url: url }), { status: 200 })) {
  return { store, run: createReceiptHandler({ store, fetch: async () => upstream, now: () => now, randomBytes: () => new Uint8Array(16), trustedExportHosts: ['private-pdf.example.test'], apiOrigin: 'https://app.lyra-editor.com', publicOrigin: 'https://orihime.lyra-editor.com' }) };
}
function event(method: string, path: string, body?: string, authorization = 'Bearer abc'): Parameters<ReturnType<typeof createReceiptHandler>>[0] { const headers: Record<string, string> = {}; if (authorization !== '') headers['x-orihime-authorization'] = authorization; if (body !== undefined) headers['x-amz-content-sha256'] = createHash('sha256').update(body).digest('hex'); return { rawPath: path, requestContext: { http: { method } }, headers, body, isBase64Encoded: false }; }

describe('orihime receipt relay', () => {
  it('creates then resolves a bounded public receipt capability', async () => { const { run } = handler(); const created = await run(event('POST', '/orihime-receipts', JSON.stringify({ job_id: jobId }))); expect(created.statusCode).toBe(201); const body = JSON.parse(created.body) as { receipt_token: string; expires_at: string }; expect(body.receipt_token).toBe(token); expect(body.expires_at).toBe('2026-11-29T00:05:00.000Z'); const resolved = await run(event('POST', '/orihime-receipts/resolve', JSON.stringify({ receipt_token: token }), '')); expect(resolved.statusCode).toBe(200); expect(JSON.parse(resolved.body)).toEqual({ download_url: url, expires_at: body.expires_at }); });
  it('scenario receipt resolves to the same-origin capability and download redirects only while fresh', async () => {
    const store = new MemoryStore();
    store.records.set(token, { downloadUrl: url, expiresAt: '2026-11-29T00:05:00.000Z', hasScenario: true });
    const { run } = handler(store);
    const resolved = await run(event('POST', '/orihime-receipts/resolve', JSON.stringify({ receipt_token: token }), ''));
    expect(JSON.parse(resolved.body)).toEqual({ download_url: `https://orihime.lyra-editor.com/orihime-receipts/download/${token}`, expires_at: '2026-11-29T00:05:00.000Z' });
    const downloaded = await run({ rawPath: `/orihime-receipts/download/${token}`, requestContext: { http: { method: 'GET' } }, headers: {} });
    expect(downloaded.statusCode).toBe(302);
    expect(downloaded.headers.location).toContain(`/receipts/${token}/manga.pdf`);
    expect(downloaded.headers['cache-control']).toBe('no-store');
  });
  it('scenario downloadは期限切れ・legacy record・不正署名URL・path追加をfail closedにする', async () => {
    const store = new MemoryStore();
    const { run } = handler(store);
    store.records.set(token, { downloadUrl: url, expiresAt: '2026-11-28T00:00:00.000Z', hasScenario: true });
    expect((await run({ rawPath: `/orihime-receipts/download/${token}`, requestContext: { http: { method: 'GET' } } })).statusCode).toBe(410);
    store.records.set(token, { downloadUrl: url, expiresAt: '2026-11-29T00:05:00.000Z' });
    expect((await run({ rawPath: `/orihime-receipts/download/${token}`, requestContext: { http: { method: 'GET' } } })).statusCode).toBe(404);
    store.records.set(token, { downloadUrl: url, expiresAt: '2026-11-29T00:05:00.000Z', hasScenario: true });
    store.signedUrl = 'https://user:secret@receipt-artifacts.example.test/file.pdf';
    expect((await run({ rawPath: `/orihime-receipts/download/${token}`, requestContext: { http: { method: 'GET' } } })).statusCode).toBe(503);
    expect((await run({ rawPath: `/orihime-receipts/download/${token}/extra`, requestContext: { http: { method: 'GET' } } })).statusCode).toBe(404);
  });
  it('認可済み4ページPDFへPNGを追加し、元PDF取得へAuthorizationを転送しない', async () => {
    const source = await sourcePdf(4);
    const store = new MemoryStore();
    const calls: Array<{ url: string; authorization: string | null; redirect: RequestRedirect | undefined }> = [];
    const fetcher: typeof fetch = async (input, init) => {
      const requested = String(input);
      calls.push({ url: requested, authorization: new Headers(init?.headers).get('Authorization'), redirect: init?.redirect });
      if (requested.startsWith('https://app.lyra-editor.com/')) {
        return new Response(JSON.stringify({ status: 'completed', format: 'pdf', download_url: url }));
      }
      return new Response(new Uint8Array(source), { headers: { 'content-type': 'application/pdf' } });
    };
    const run = createReceiptHandler({ store, fetch: fetcher, now: () => now,
      randomBytes: () => new Uint8Array(16), trustedExportHosts: ['private-pdf.example.test'],
      apiOrigin: 'https://app.lyra-editor.com', publicOrigin: 'https://orihime.lyra-editor.com' });
    const created = await run(event('POST', '/orihime-receipts', JSON.stringify({ job_id: jobId, scenario_page: scenarioPngBase64() })));

    expect(created.statusCode).toBe(201);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.authorization).toBe('Bearer abc');
    expect(calls[1]!.authorization).toBeNull();
    expect(calls.every(call => call.redirect === 'error')).toBe(true);
    expect(store.records.get(token)?.hasScenario).toBe(true);
    const stored = store.pdfs.get(token);
    expect(stored).toBeDefined();
    expect((await PDFDocument.load(stored!)).getPageCount()).toBe(5);
  });
  it('PNGの高コスト検証前に所有権を確認し、4ページでない元PDFと非PDF応答は安全に失敗する', async () => {
    let calls = 0;
    const invalidPng = createReceiptHandler({ store: new MemoryStore(), fetch: async () => { calls += 1; return new Response(JSON.stringify({ status: 'completed', format: 'pdf', download_url: url })); },
      now: () => now, randomBytes: () => new Uint8Array(16), trustedExportHosts: ['private-pdf.example.test'],
      apiOrigin: 'https://app.lyra-editor.com', publicOrigin: 'https://orihime.lyra-editor.com' });
    expect((await invalidPng(event('POST', '/orihime-receipts', JSON.stringify({ job_id: jobId, scenario_page: 'bm90LXBuZw==' })))).statusCode).toBe(400);
    expect(calls).toBe(1);

    const denied = createReceiptHandler({ store: new MemoryStore(), fetch: async () => new Response('{}', { status: 401 }),
      now: () => now, randomBytes: () => new Uint8Array(16), trustedExportHosts: ['private-pdf.example.test'],
      apiOrigin: 'https://app.lyra-editor.com', publicOrigin: 'https://orihime.lyra-editor.com' });
    expect((await denied(event('POST', '/orihime-receipts', JSON.stringify({ job_id: jobId, scenario_page: 'bm90LXBuZw==' })))).statusCode).toBe(401);

    for (const sourceResponse of [
      new Response(new Uint8Array(await sourcePdf(3)), { headers: { 'content-type': 'application/pdf' } }),
      new Response('not pdf', { headers: { 'content-type': 'text/plain' } }),
    ]) {
      let requestIndex = 0;
      const run = createReceiptHandler({ store: new MemoryStore(), fetch: async () => requestIndex++ === 0
        ? new Response(JSON.stringify({ status: 'completed', format: 'pdf', download_url: url })) : sourceResponse,
      now: () => now, randomBytes: () => new Uint8Array(16), trustedExportHosts: ['private-pdf.example.test'],
      apiOrigin: 'https://app.lyra-editor.com', publicOrigin: 'https://orihime.lyra-editor.com' });
      expect((await run(event('POST', '/orihime-receipts', JSON.stringify({ job_id: jobId, scenario_page: scenarioPngBase64() })))).statusCode).toBe(502);
    }
  });
  it('accepts and resolves a production-length signed URL within the private 8KiB record bound', async () => { const longUrl = `${url}&response-content-disposition=${'x'.repeat(1_600)}`; expect(longUrl.length).toBeGreaterThan(1_780); expect(longUrl.length).toBeLessThan(2_200); const { run } = handler(new MemoryStore(), new Response(JSON.stringify({ status: 'completed', format: 'pdf', download_url: longUrl }))); const created = await run(event('POST', '/orihime-receipts', JSON.stringify({ job_id: jobId }))); expect(created.statusCode).toBe(201); const receipt = JSON.parse(created.body) as { receipt_token: string }; const resolved = await run(event('POST', '/orihime-receipts/resolve', JSON.stringify({ receipt_token: receipt.receipt_token }), '')); expect(resolved.statusCode).toBe(200); expect(JSON.parse(resolved.body)).toMatchObject({ download_url: longUrl }); });
  it.each([['', 401], ['Basic abc', 400], [JSON.stringify({}), 400], [JSON.stringify({ job_id: 'nope' }), 400], ['x'.repeat(2 * 1024 * 1024 + 1), 413]])('rejects bad creation input', async (body, code) => { const { run } = handler(); const response = await run(event('POST', '/orihime-receipts', body, body === '' ? '' : 'Bearer abc')); expect(response.statusCode).toBe(code); });
  it('rejects malformed bearer authorization and body hash', async () => { const { run } = handler(); expect((await run(event('POST', '/orihime-receipts', JSON.stringify({ job_id: jobId }), 'Basic abc'))).statusCode).toBe(401); const invalid = event('POST', '/orihime-receipts', JSON.stringify({ job_id: jobId })); invalid.headers!['x-amz-content-sha256'] = '0'.repeat(64); expect((await run(invalid)).statusCode).toBe(400); });
  it.each([401, 403, 404])('preserves safe upstream ownership denial', async status => { const { run } = handler(new MemoryStore(), new Response('{}', { status })); const response = await run(event('POST', '/orihime-receipts', JSON.stringify({ job_id: jobId }))); expect(response.statusCode).toBe(status); expect(response.body).not.toContain(jobId); });
  it.each([{ status: 'queued', format: 'pdf', download_url: url }, { status: 'completed', format: 'zip', download_url: url }, { status: 'completed', format: 'pdf' }])('rejects unfinished or non-PDF exports', async payload => { const { run } = handler(new MemoryStore(), new Response(JSON.stringify(payload))); expect((await run(event('POST', '/orihime-receipts', JSON.stringify({ job_id: jobId })))).statusCode).toBe(422); });
  it.each([url.replace('https://', 'http://'), url.replace('private-pdf', 'evil'), url.replace('.pdf?', '.png?'), url.replace('X-Amz-Expires=300', 'X-Amz-Expires=bad'), url.replace('a'.repeat(64), 'short')])('rejects unsafe signed URLs', async badUrl => { const { run } = handler(new MemoryStore(), new Response(JSON.stringify({ status: 'completed', format: 'pdf', download_url: badUrl }))); expect((await run(event('POST', '/orihime-receipts', JSON.stringify({ job_id: jobId })))).statusCode).toBe(422); });
  it('fails closed for missing, expired, invalid tokens and storage failures', async () => { const { run, store } = handler(); expect((await run(event('POST', '/orihime-receipts/resolve', JSON.stringify({ receipt_token: token }), ''))).statusCode).toBe(404); store.records.set(token, { downloadUrl: url, expiresAt: '2026-11-28T00:00:00.000Z' }); expect((await run(event('POST', '/orihime-receipts/resolve', JSON.stringify({ receipt_token: token }), ''))).statusCode).toBe(410); expect((await run(event('POST', '/orihime-receipts/resolve', JSON.stringify({ receipt_token: 'bad' }), ''))).statusCode).toBe(400); const failed = handler(); failed.store.failPut = true; expect((await failed.run(event('POST', '/orihime-receipts', JSON.stringify({ job_id: jobId })))).statusCode).toBe(503); });
  it('rejects unsupported methods and upstream/network failures without leaking URLs', async () => { const { run } = handler(new MemoryStore(), new Response('x'.repeat(8193))); expect((await run(event('GET', '/orihime-receipts'))).statusCode).toBe(405); const response = await run(event('POST', '/orihime-receipts', JSON.stringify({ job_id: jobId }))); expect(response.statusCode).toBe(502); expect(response.body).not.toContain('http'); });
});

async function sourcePdf(pageCount: number): Promise<Uint8Array> {
  const document = await PDFDocument.create();
  for (let index = 0; index < pageCount; index += 1) document.addPage([300, 500]);
  return document.save({ useObjectStreams: false });
}

function scenarioPngBase64(): string {
  const png = new PNG({ width: ORIHIME_SCENARIO_PNG_WIDTH, height: ORIHIME_SCENARIO_PNG_HEIGHT });
  png.data.fill(255);
  return PNG.sync.write(png).toString('base64');
}

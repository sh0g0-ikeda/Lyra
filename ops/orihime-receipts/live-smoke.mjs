// This read-only deployment probe requires no AWS or exhibition credentials.
// Optional, short-lived fixtures contain only a synthetic PDF and are removed by the operator.
import assert from 'node:assert/strict';
import { createHash, randomUUID, randomBytes } from 'node:crypto';

const origin = 'https://df7vyg7vsoo4d.cloudfront.net';
const post = async (path, value, extraHeaders = {}) => {
  const body = JSON.stringify(value);
  return fetch(origin + path, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000), body, headers: { 'content-type': 'application/json', 'x-amz-content-sha256': createHash('sha256').update(body).digest('hex'), ...extraHeaders } });
};
const requireStatus = async (response, expected, label) => { const status = response.status; await response.body?.cancel(); assert.equal(status, expected, label); return status; };
try {
  const unauthorized = await requireStatus(await post('/orihime-receipts', { job_id: randomUUID() }), 401, 'Creation requires owner authentication');
  const invalidOwner = await requireStatus(await post('/orihime-receipts', { job_id: randomUUID() }, { 'x-orihime-authorization': 'Bearer invalid-probe-token' }), 401, 'Invalid authentication is rejected by existing API');
  const missing = await requireStatus(await post('/orihime-receipts/resolve', { receipt_token: randomBytes(16).toString('base64url') }), 404, 'Unknown receipt is rejected');
  const invalid = await requireStatus(await post('/orihime-receipts/resolve', { receipt_token: '../invalid' }), 400, 'Malformed receipt is rejected');
  const foreignOrigin = await requireStatus(await post('/orihime-receipts/resolve', { receipt_token: randomBytes(16).toString('base64url') }, { origin: 'https://example.test' }), 403, 'Foreign origin is rejected');
  const sample = await post('/orihime-receipts/resolve', { receipt_token: 'z'.repeat(22) });
  const result = { unauthorized, invalid_owner: invalidOwner, missing, invalid, foreign_origin: foreignOrigin, sample_status: sample.status, sample_pdf_downloaded: false };
  if (sample.status === 200) {
    assert.equal(sample.headers.get('cache-control'), 'no-store');
    const value = await sample.json();
    const url = new URL(value.download_url);
    assert.ok(url.protocol === 'https:' && url.hostname.endsWith('.s3.ap-northeast-1.amazonaws.com') && !url.username && !url.password && !url.port && url.pathname.startsWith('/exports/') && url.pathname.endsWith('.pdf'), 'Only the private PDF export host is allowed');
    const pdf = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(20_000) });
    assert.equal(pdf.status, 200, 'Anonymous signed PDF download');
    assert.equal(pdf.headers.get('content-type'), 'application/pdf');
    assert.ok(pdf.headers.get('content-disposition')?.startsWith('attachment;'));
    const bytes = new Uint8Array(await pdf.arrayBuffer());
    assert.ok(bytes.length < 16 * 1024 * 1024 && new TextDecoder().decode(bytes.slice(0, 5)) === '%PDF-', 'Valid bounded PDF');
    result.sample_pdf_downloaded = true;
    result.pdf_bytes = bytes.length;
    const expired = await post('/orihime-receipts/resolve', { receipt_token: 'y'.repeat(22) });
    result.expired = await requireStatus(expired, 410, 'Expired receipt is rejected');
  } else {
    await sample.body?.cancel();
    assert.ok(sample.status === 404 || sample.status === 410, 'Optional probe is absent or expired');
  }
  const root = await fetch(origin + '/', { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(20_000) });
  assert.equal(root.status, 200, 'Public frontend');
  const html = await root.text();
  const callback = await fetch(origin + '/auth/callback', { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(20_000) });
  assert.equal(callback.status, 200, 'Authentication callback');
  assert.equal(await callback.text(), html, 'Callback serves the same verified SPA');
  const jsPath = html.match(/<script[^>]+src="(\/assets\/[A-Za-z0-9_.-]+\.js)"/u)?.[1];
  const cssPath = html.match(/<link[^>]+href="(\/assets\/[A-Za-z0-9_.-]+\.css)"/u)?.[1];
  assert.ok(jsPath && cssPath, 'Frontend references its built assets');
  const hashAsset = async path => { const response = await fetch(origin + path, { redirect: 'error', signal: AbortSignal.timeout(20_000) }); assert.equal(response.status, 200, 'Built asset'); return createHash('sha256').update(new Uint8Array(await response.arrayBuffer())).digest('hex'); };
  result.frontend = { index_sha256: createHash('sha256').update(html).digest('hex'), js_path: jsPath, js_sha256: await hashAsset(jsPath), css_path: cssPath, css_sha256: await hashAsset(cssPath) };
  console.log('ORIHIME_DEPLOYED_RECEIPT ' + JSON.stringify(result));
} catch {
  console.error('Orihime public receipt deployment verification failed; response bodies and signed URLs are omitted.');
  process.exitCode = 1;
}

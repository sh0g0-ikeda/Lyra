import { chromium } from '../../../apps/web/node_modules/@playwright/test/index.mjs';
import { transform } from 'esbuild';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

// Local browser proof: every HTTPS response is intercepted; no live service is used.
const root = new URL('../../../', import.meta.url);
const read = path => readFile(new URL(path, root));
const codec = await read('apps/web/node_modules/heic-to/dist/csp/heic-to.js');
const fixture = await read('tests/fixtures/image-import/libheif-example.heic');
const avif = await read('tests/fixtures/image-import/libavif-white-1x1.avif');
// Independently hand-encoded fixtures: two GIF frames (red then green), opaque blue BMP.
const gif = Buffer.from([
  ...Buffer.from('GIF89a'), 1, 0, 1, 0, 0x80, 0, 0, 255, 0, 0, 0, 255, 0,
  0x21, 0xf9, 4, 4, 100, 0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0,
  0x21, 0xf9, 4, 4, 100, 0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x4c, 1, 0, 0x3b,
]);
function blueBmp(width = 1) {
  const stride = Math.ceil(width * 3 / 4) * 4;
  const bytes = Buffer.alloc(54 + stride);
  bytes.write('BM'); bytes.writeUInt32LE(bytes.length, 2); bytes.writeUInt32LE(54, 10);
  bytes.writeUInt32LE(40, 14); bytes.writeUInt32LE(width, 18); bytes.writeUInt32LE(1, 22);
  bytes.writeUInt16LE(1, 26); bytes.writeUInt16LE(24, 28); bytes.writeUInt32LE(stride, 34);
  for (let x = 0; x < width; x++) bytes[54 + x * 3] = 255;
  return bytes;
}
const bmp = blueBmp(); const largeBmp = blueBmp(5000);
const app = (await read('src/app.ts')).toString();
const block = app.match(/const WEB_STATIC_CONTENT_SECURITY_POLICY = \[([\s\S]*?)\]\.join/)[1];
const policy = [...block.matchAll(/"([^"]+)"/g)].map(match => match[1]).join('; ');
const routes = new Map([['/codec.js', codec], ['/fixture.heic', fixture], ['/fixture.gif', gif], ['/fixture.bmp', bmp], ['/large.bmp', largeBmp], ['/fixture.avif', avif]]);
for (const [path, source] of [
  ['/decoder.js', 'apps/web/src/lib/entityReferenceDecoders.ts'],
  ['/prepare.js', 'apps/web/src/lib/prepareEntityReferenceImage.ts'],
  ['/tiff.js', 'packages/image-input/tiff.ts'],
]) {
  const output = await transform((await read(source)).toString(), { loader: 'ts', format: 'esm' });
  routes.set(path, output.code.replaceAll('heic-to/csp', '/codec.js').replaceAll('./prepareEntityReferenceImage', '/prepare.js').replaceAll('../../../../packages/image-input/tiff', '/tiff.js'));
}
const browser = await chromium.launch({ headless: true, args: ['--disable-background-networking'] });
const results = [];
const blockedNetwork = [];
try {
  for (const [name, currentPolicy, fixturePath, sourceMime] of [
    ['without_worker_permission', policy.split('; ').filter(item => !item.startsWith('worker-src ')).join('; '), '/fixture.heic', 'image/heic'],
    ['with_worker_permission', policy, '/fixture.heic', 'image/heic'],
    ['gif_first_frame', policy, '/fixture.gif', 'image/gif'],
    ['bmp', policy, '/fixture.bmp', 'image/bmp'],
    ['avif', policy, '/fixture.avif', 'image/avif'],
    ['bmp_4096_dimension_bound', policy, '/large.bmp', 'image/bmp'],
  ]) {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    await context.route('**/*', route => {
      const requested = new URL(route.request().url());
      if (requested.origin !== 'https://codec.test') { blockedNetwork.push(requested.origin); return route.abort('blockedbyclient'); }
      const path = requested.pathname;
      if (path !== '/' && !routes.has(path)) return route.fulfill({ status: 404, body: '' });
      return route.fulfill({ status: 200, contentType: path.endsWith('.js') ? 'text/javascript' : path.endsWith('.heic') ? 'image/heic' : path.endsWith('.gif') ? 'image/gif' : path.endsWith('.bmp') ? 'image/bmp' : path.endsWith('.avif') ? 'image/avif' : 'text/html',
        headers: { 'Content-Security-Policy': currentPolicy }, body: routes.get(path) ?? '<!doctype html><html><body>Local codec verification</body></html>' });
    });
    const page = await context.newPage(); const errors = [];
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text().slice(0, 500)); });
    await page.goto('https://codec.test/');
    const result = await page.evaluate(async ({ fixturePath, sourceMime }) => {
      const { entityReferenceImageDecoder } = await import('/decoder.js');
      const { prepareEntityReferenceImage } = await import('/prepare.js');
      try {
        const source = new File([await (await fetch(fixturePath)).arrayBuffer()], fixturePath.slice(1), { type: sourceMime });
        let sourceFrames;
        if (sourceMime === 'image/gif') {
          const decoder = new ImageDecoder({ data: await source.arrayBuffer(), type: sourceMime });
          await decoder.tracks.ready;
          const secondFrame = (await decoder.decode({ frameIndex: 1 })).image;
          const reference = document.createElement('canvas'); reference.width = 1; reference.height = 1;
          const referenceContext = reference.getContext('2d'); referenceContext.drawImage(secondFrame, 0, 0);
          sourceFrames = { count: decoder.tracks.selectedTrack.frameCount, secondPixel: Array.from(referenceContext.getImageData(0, 0, 1, 1).data) };
          secondFrame.close(); decoder.close(); reference.width = 0; reference.height = 0;
        }
        const started = performance.now();
        const prepared = await prepareEntityReferenceImage(source, entityReferenceImageDecoder);
        const bitmap = await createImageBitmap(prepared.file);
        const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
        const context = canvas.getContext('2d'); context.drawImage(bitmap, 0, 0);
        const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
        const pixelSha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', pixels))).map(value => value.toString(16).padStart(2, '0')).join('');
        const result = { sourceMime, ...(sourceFrames === undefined ? {} : { sourceFrames }), outputFileMime: prepared.file.type, mime: prepared.mimeType, bytes: prepared.file.size, width: bitmap.width, height: bitmap.height, elapsedMs: Math.round(performance.now() - started), firstPixel: Array.from(pixels.slice(0, 4)), pixelSha256 };
        bitmap.close(); prepared.dispose(); canvas.width = 0; canvas.height = 0;
        return result;
      } catch (error) { return { error: String(error), code: error.code ?? null }; }
    }, { fixturePath, sourceMime });
    results.push({ name, result, errors }); await context.close();
  }
} finally { await browser.close(); }
assert.equal(results[0].result.code, 'CONVERSION_FAILED');
for (const { name, result, errors } of results.slice(1)) {
  assert.equal(result.mime, 'image/jpeg', name); assert.equal(result.outputFileMime, 'image/jpeg', name);
  assert.ok(result.width > 0 && result.height > 0 && result.width <= 4096 && result.height <= 4096, name);
  assert.ok(result.bytes > 0 && result.bytes <= 5 * 1024 * 1024, name);
  assert.equal(errors.length, 0, name);
}
for (const [name, expected] of [['gif_first_frame', [255, 0, 0, 255]], ['bmp', [0, 0, 255, 255]], ['avif', [255, 255, 255, 255]]]) {
  const result = results.find(item => item.name === name).result;
  assert.equal(result.width, 1, name); assert.equal(result.height, 1, name);
  expected.forEach((value, index) => assert.ok(Math.abs(value - result.firstPixel[index]) <= 3, `${name} channel ${index}`));
}
assert.equal(results.find(item => item.name === 'bmp_4096_dimension_bound').result.width, 4096);
assert.deepEqual(results.find(item => item.name === 'gif_first_frame').result.sourceFrames, { count: 2, secondPixel: [0, 255, 0, 255] });
assert.equal(blockedNetwork.length, 0);
const receipt = { fixtureSource: 'https://github.com/strukturag/libheif/blob/master/examples/example.heic',
  fixtureSha256: createHash('sha256').update(fixture).digest('hex'), codec: 'heic-to/csp 1.6.7', browser: 'Playwright Chromium',
  avifFixtureSource: 'https://github.com/AOMediaCodec/libavif/blob/main/tests/data/white_1x1.avif',
  avifFixtureSha256: createHash('sha256').update(avif).digest('hex'), network: { externalRequestsBlocked: true, unexpectedRequests: blockedNetwork }, results };
await writeFile(new URL('codec-validation.json', import.meta.url), JSON.stringify(receipt, null, 2) + '\n');
console.log(JSON.stringify(receipt));

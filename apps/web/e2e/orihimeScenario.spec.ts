import { test, expect, devices } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest, type Server } from 'node:http';
import { PDFDocument, PageSizes } from 'pdf-lib';
import { appendOrihimeScenarioPage, decodeOrihimeScenarioPng } from '../../../ops/orihime-receipts/pdfAppendix';

test.use({ ...devices['Pixel 7'] });

test('シナリオを安全な縦書きA4画像1枚にし、端末受取でも表示できる', async ({ page }, info) => {
  await page.route('**/*', route => { const url = new URL(route.request().url()); return ['localhost', '127.0.0.1'].includes(url.hostname) ? route.continue() : route.abort(); });
  await page.goto('/');
  const script = 'タイトル：屋根裏の、ひみつ\n作：作者\n' + '○ミレイの家・屋根裏の物置部屋（夜）\n古い箒、空の瓶、積み上がった木箱。天窓から月の光。\nソウタ「……ミレイさん、ここ、上がっていいって言ってたよな」\nソウタ、木箱をひとつ開ける。中に、古びた布の人形。\nポポ「ひみつだよ、ひみつ」\nソウタ「しゃ、しゃべった……」\nミレイ、はしごから顔を出す。\nミレイ「ソウタくん？　ココア、冷めちゃう……」\n'.repeat(4);
  const png = await page.evaluate(async script => {
    const module = await import('/src/orihime/scenarioPage.ts');
    return module.renderOrihimeScenarioPage(script);
  }, script);
  const bytes = Buffer.from(png, 'base64');
  expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  expect(bytes.readUInt32BE(16)).toBe(1588);
  expect(bytes.readUInt32BE(20)).toBe(2246);
  expect(bytes.length).toBeGreaterThan(10_000);
  expect(bytes.length).toBeLessThan(1_500_000);
  writeFileSync(info.outputPath('orihime-scenario-a4.png'), bytes);
  await info.attach('シナリオA4', { body: bytes, contentType: 'image/png' });
  const source = await PDFDocument.create();
  for (let index = 0; index < 4; index += 1) source.addPage([300 + index, 500 + index]);
  const combined = await appendOrihimeScenarioPage(await source.save(), decodeOrihimeScenarioPng(png));
  const document = await PDFDocument.load(combined);
  expect(document.getPageCount()).toBe(5);
  for (let index = 0; index < 4; index += 1) expect(document.getPage(index).getSize()).toEqual({ width: 300 + index, height: 500 + index });
  expect(document.getPage(4).getSize()).toEqual({ width: PageSizes.A4[0], height: PageSizes.A4[1] });
  writeFileSync(info.outputPath('orihime-manga-with-scenario.pdf'), combined);
  await page.setContent(`<img alt="シナリオ1枚" style="width:794px" src="data:image/png;base64,${png}">`);
  await expect(page.getByAltText('シナリオ1枚')).toBeVisible();
});

test('短期受取は実HTTPの同一ホスト302から別originのPDFをダウンロードする', async ({ page }, info) => {
  const token = 'a'.repeat(22);
  let expired = false;
  let downloadRequests = 0;
  let pdfRequests = 0;
  let appleVisits = 0;
  let androidVisits = 0;
  const fixture = await PDFDocument.create();
  fixture.addPage(PageSizes.A4);
  const fixturePdf = Buffer.from(await fixture.save());
  const pdfServer = createServer((request, response) => {
    if (request.method !== 'GET' || request.url !== '/manga.pdf') {
      response.writeHead(404).end();
      return;
    }
    pdfRequests += 1;
    response.writeHead(200, {
      'cache-control': 'no-store',
      'content-disposition': 'attachment; filename="manga.pdf"',
      'content-length': fixturePdf.byteLength,
      'content-type': 'application/pdf',
    });
    response.end(fixturePdf);
  });
  let appServer: Server | undefined;
  try {
    const pdfPort = await listen(pdfServer);
    const viteBaseValue = info.project.use.baseURL;
    if (typeof viteBaseValue !== 'string') throw new Error('Playwright baseURL is required');
    const viteBase = new URL(viteBaseValue);
    if (viteBase.protocol !== 'http:') throw new Error('Orihime Vite test server must use HTTP');
    const pdfUrl = `http://127.0.0.1:${pdfPort}/manga.pdf`;
    let appOrigin = '';
    appServer = createServer((request, response) => {
      const path = new URL(request.url ?? '/', 'http://proxy.invalid').pathname;
      if (request.method === 'POST' && path === '/orihime-receipts/resolve') {
        request.resume();
        const payload = expired
          ? { error: 'expired' }
          : { download_url: `${appOrigin}/orihime-receipts/download/${token}`, expires_at: '2099-01-01T00:00:00Z' };
        response.writeHead(expired ? 410 : 200, { 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify(payload));
        return;
      }
      if (request.method === 'GET' && path === `/orihime-receipts/download/${token}`) {
        downloadRequests += 1;
        response.writeHead(302, { 'cache-control': 'no-store', location: pdfUrl }).end();
        return;
      }
      const upstreamUrl = new URL(request.url ?? '/', viteBase);
      const upstream = httpRequest({
        hostname: viteBase.hostname,
        port: viteBase.port,
        method: request.method,
        path: upstreamUrl.pathname + upstreamUrl.search,
        headers: { ...request.headers, host: viteBase.host },
      }, upstreamResponse => {
        response.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers);
        upstreamResponse.pipe(response);
      });
      upstream.on('error', () => {
        if (!response.headersSent) response.writeHead(502);
        response.end();
      });
      request.pipe(upstream);
    });
    const appPort = await listen(appServer);
    appOrigin = `http://127.0.0.1:${appPort}`;
    expect(new URL(pdfUrl).origin).not.toBe(appOrigin);
    await page.context().route('**/*', route => {
      const hostname = new URL(route.request().url()).hostname;
      return ['localhost', '127.0.0.1'].includes(hostname) ? route.continue() : route.abort();
    });
    await page.context().route('https://apps.apple.com/jp/app/lyra-mobile/id6797564060', route => { appleVisits += 1; return route.fulfill({ contentType: 'text/html', body: '<title>App Store</title>' }); });
    await page.context().route('https://play.google.com/store/apps/details?id=com.lyra.mobile', route => { androidVisits += 1; return route.fulfill({ contentType: 'text/html', body: '<title>Google Play</title>' }); });
    await page.setViewportSize({ width: 412, height: 915 });
    await page.goto(`${appOrigin}/?receive=1#r=${token}`);
    await expect(page.getByRole('link', { name: '漫画PDFをダウンロード', exact: true })).toHaveCount(0);
    const apple = page.getByRole('link', { name: 'App Storeを開いて漫画を受け取る', exact: true });
    const applePopup = page.waitForEvent('popup');
    const appleDownload = page.waitForEvent('download');
    await apple.click();
    await apple.click();
    await (await applePopup).close();
    expect(appleVisits).toBe(1);
    expect(downloadRequests).toBe(0);
    expect(pdfRequests).toBe(0);
    const download = await appleDownload;
    expect(download.suggestedFilename()).toBe('manga.pdf');
    const downloadedPath = info.outputPath('manga.pdf');
    await download.saveAs(downloadedPath);
    expect(readFileSync(downloadedPath)).toEqual(fixturePdf);
    expect(downloadRequests).toBe(1);
    expect(pdfRequests).toBe(1);
    await page.goto(`${appOrigin}/?receive=1#r=${token}`);
    const android = page.getByRole('link', { name: 'Google Playを開いて漫画を受け取る', exact: true });
    const androidPopup = page.waitForEvent('popup');
    const androidDownload = page.waitForEvent('download');
    await android.click();
    await (await androidPopup).close();
    await androidDownload;
    expect(androidVisits).toBe(1);
    expect(downloadRequests).toBe(2);
    expect(pdfRequests).toBe(2);
    expired = true;
    await page.goto(`${appOrigin}/?receive=1&expired=1#r=${token}`);
    await expect(page.getByRole('heading', { name: '受取リンクの有効期限が切れています' })).toBeVisible();
  } finally {
    await closeServer(appServer);
    await closeServer(pdfServer);
  }
});

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => reject(error);
    server.once('error', onError);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', onError);
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('Local test server did not bind to TCP');
  return address.port;
}

async function closeServer(server: Server | undefined): Promise<void> {
  if (server === undefined || !server.listening) return;
  await new Promise<void>((resolve, reject) => {
    server.close(error => error === undefined ? resolve() : reject(error));
    server.closeAllConnections();
  });
}

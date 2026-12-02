import { test, expect } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, PageSizes } from 'pdf-lib';
import { appendOrihimeScenarioPage, decodeOrihimeScenarioPng } from '../../../ops/orihime-receipts/pdfAppendix';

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

test('短期受取の同一ホストダウンロードだけを許可し、期限切れを表示する', async ({ page }) => {
  const token = 'a'.repeat(22);
  let expired = false;
  await page.route('**/orihime-receipts/resolve', route => route.fulfill(expired ? { status: 410, json: { error: 'expired' } } : { json: { download_url: `${new URL(route.request().url()).origin}/orihime-receipts/download/${token}`, expires_at: '2099-01-01T00:00:00Z' } }));
  await page.addInitScript(() => { (window as unknown as { __downloads: string[] }).__downloads = []; window.open = () => null; HTMLAnchorElement.prototype.click = function (): void { (window as unknown as { __downloads: string[] }).__downloads.push(this.href); }; });
  await page.goto('/?receive=1#r=' + token);
  await page.getByRole('button', { name: 'Apple：ストアを開いて漫画PDFをダウンロード', exact: true }).click();
  expect(await page.evaluate(() => (window as unknown as { __downloads: string[] }).__downloads)).toEqual([`${new URL(page.url()).origin}/orihime-receipts/download/${token}`]);
  expired = true;
  await page.reload();
  await expect(page.getByRole('heading', { name: '受取リンクの有効期限が切れています' })).toBeVisible();
});

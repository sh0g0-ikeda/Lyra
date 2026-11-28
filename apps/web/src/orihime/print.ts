export class OrihimePrintInputError extends Error {
  public constructor(message: string) { super(message); this.name = 'OrihimePrintInputError'; }
}

export interface OrihimePrintInput { title: string; script: string; imageUrls: readonly string[]; }

const imageTimeoutMs = 15_000;
const minimumFontSizePt = 1;

export function createOrihimePrintHtml(input: OrihimePrintInput): string {
  if (input.imageUrls.length !== 4) throw new OrihimePrintInputError('A4両面印刷には漫画4ページが必要です。');
  const images = input.imageUrls.map((url, index) => `<figure><img alt="Page ${index + 1}" src="${escapeAttribute(assertSafeImageUrl(url))}"></figure>`).join('');
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>${escapeHtml(input.title)}</title><style>
@page { size: A4; margin: 10mm; } * { box-sizing: border-box; } html,body { margin:0; color:#111; font-family:"Yu Mincho","Hiragino Mincho ProN",serif; }
.orihime-sheet { width:190mm; height:277mm; overflow:hidden; break-after:page; page-break-after:always; } .orihime-sheet:last-child { break-after:auto; page-break-after:auto; }
.orihime-front { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); grid-template-rows:repeat(2,minmax(0,1fr)); gap:4mm; } .orihime-front figure { margin:0; min-width:0; min-height:0; display:grid; place-items:center; overflow:hidden; border:.2mm solid #222; } .orihime-front img { width:100%; height:100%; object-fit:contain; }
.orihime-back { display:flex; flex-direction:column; } .orihime-back h1 { font-size:14pt; margin:0 0 4mm; line-height:1.25; } .orihime-script-content { flex:1; min-height:0; white-space:pre-wrap; overflow:hidden; font-size:10pt; line-height:1.45; overflow-wrap:anywhere; }
</style></head><body><main><section class="orihime-sheet orihime-front">${images}</section><section class="orihime-sheet orihime-back"><h1>${escapeHtml(input.title)}</h1><article class="orihime-script-content">${escapeHtml(input.script)}</article></section></main></body></html>`;
}

export async function printOrihimeFourUp(input: OrihimePrintInput): Promise<void> {
  if (typeof document === 'undefined') throw new OrihimePrintInputError('印刷はブラウザで操作してください。');
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;opacity:0;pointer-events:none;';
  document.body.append(frame);
  try {
    const frameDocument = frame.contentDocument;
    const frameWindow = frame.contentWindow;
    if (frameDocument === null || frameWindow === null) throw new OrihimePrintInputError('印刷画面を準備できませんでした。');
    frameDocument.open(); frameDocument.write(createOrihimePrintHtml(input)); frameDocument.close();
    await waitForImages(frameDocument);
    fitScriptToOnePage(frameDocument);
    await new Promise<void>((resolve) => frameWindow.requestAnimationFrame(() => resolve()));
    frameWindow.focus(); frameWindow.print();
  } finally {
    window.setTimeout(() => frame.remove(), 1_000);
  }
}

function fitScriptToOnePage(document: Document): void {
  const element = document.querySelector<HTMLElement>('.orihime-script-content');
  if (element === null) throw new OrihimePrintInputError('脚本の印刷領域を準備できませんでした。');
  for (let size = 10; size >= minimumFontSizePt; size -= 0.25) {
    element.style.fontSize = `${size}pt`;
    if (element.scrollHeight <= element.clientHeight + 1) return;
  }
  throw new OrihimePrintInputError('脚本全文がA4の裏面に収まらないため、印刷を中止しました。スタッフにお声がけください。');
}

async function waitForImages(document: Document): Promise<void> {
  await Promise.all(Array.from(document.images).map((image) => new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new OrihimePrintInputError('印刷用の画像を準備できませんでした。もう一度お試しください。')), imageTimeoutMs);
    const done = (): void => { window.clearTimeout(timer); if (image.naturalWidth > 0) { resolve(); } else { reject(new OrihimePrintInputError('印刷する画像を読み込めませんでした。')); } };
    if (image.complete) { done(); return; }
    image.addEventListener('load', done, { once:true });
    image.addEventListener('error', () => { window.clearTimeout(timer); reject(new OrihimePrintInputError('印刷する画像を読み込めませんでした。')); }, { once:true });
  })));
}

function assertSafeImageUrl(value: string): string {
  let url: URL; try { url = new URL(value); } catch { throw new OrihimePrintInputError('印刷する画像の形式を確認できませんでした。'); }
  if (url.protocol === 'data' + ':') { if (!/^data:image\/(?:png|jpeg|webp);base64,/iu.test(value)) throw new OrihimePrintInputError('印刷する画像の形式を確認できませんでした。'); return value; }
  if (url.protocol !== 'https:') throw new OrihimePrintInputError('印刷する画像の形式を確認できませんでした。'); return url.toString();
}
function escapeHtml(value: string): string { return value.replace(/[&<>"']/gu, (character) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[character] ?? character); }
function escapeAttribute(value: string): string { return escapeHtml(value); }

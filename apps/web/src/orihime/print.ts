import { parseOrihimeScreenplay, splitScreenplayForPrint } from './screenplay.js';

export class OrihimePrintInputError extends Error {
  public constructor(message: string) { super(message); this.name = 'OrihimePrintInputError'; }
}

export interface OrihimePrintInput { title: string; script: string; imageUrls: readonly string[]; }

type MeasurableElement = Pick<HTMLElement, 'scrollWidth' | 'clientWidth' | 'scrollHeight' | 'clientHeight'>;

const imageTimeoutMs = 15_000;
const minimumFontSizePt = 1;
const initialFontSizePt = 10;

export function createOrihimePrintHtml(input: OrihimePrintInput): string {
  if (input.imageUrls.length !== 4) throw new OrihimePrintInputError('A4両面印刷には漫画4ページが必要です。');
  const screenplay = parseOrihimeScreenplay(input.script);
  const [upperBand, lowerBand] = splitScreenplayForPrint(screenplay.body);
  const frontTitle = screenplay.title ? `<h1 class="orihime-front-title">${escapeHtml(screenplay.title)}</h1>` : '';
  const images = input.imageUrls.map((url, index) => `<figure class="page-${index + 1}" data-page-number="${index + 1}"><img alt="漫画 ${index + 1}ページ" src="${escapeAttribute(assertSafeImageUrl(url))}"></figure>`).join('');
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>${escapeHtml(screenplay.title)}</title><style>
@page { size: A4 portrait; margin: 10mm; } * { box-sizing:border-box; } html,body { margin:0; color:#111; font-family:"Noto Serif CJK JP","Noto Serif JP","Yu Mincho","Hiragino Mincho ProN",serif; }
.orihime-sheet { position:relative; width:190mm; height:276mm; break-inside:avoid; page-break-inside:avoid; } .orihime-back { break-before:page; page-break-before:always; }
.orihime-front { display:flex; flex-direction:column; }
.orihime-front-title { flex:none; margin:0 0 3mm; text-align:center; font-size:20pt; line-height:1.2; overflow-wrap:anywhere; text-wrap:balance; }
.orihime-manga-pages { position:relative; flex:1; }
.orihime-front figure { position:absolute; width:93mm; height:calc(50% - 2mm); margin:0; border:.2mm solid #222; } .orihime-front img { width:100%; height:100%; object-fit:contain; display:block; }
.orihime-front .page-1 { right:0; top:0; } .orihime-front .page-2 { left:0; top:0; } .orihime-front .page-3 { right:0; bottom:0; } .orihime-front .page-4 { left:0; bottom:0; }
.orihime-title-column { position:absolute; top:0; right:0; width:30mm; height:276mm; margin:0; padding-left:5mm; border-left:.35mm solid #222; writing-mode:vertical-rl; text-orientation:mixed; font-size:22pt; line-height:1.25; overflow:visible; } .orihime-script-bands { position:absolute; top:0; left:0; width:155mm; height:276mm; } .orihime-script-band { position:absolute; top:0; left:0; width:100%; height:136mm; min-width:0; min-height:0; writing-mode:vertical-rl; text-orientation:mixed; white-space:pre-wrap; overflow:visible; overflow-wrap:anywhere; font-size:10pt; line-height:1.45; } .orihime-script-band + .orihime-script-band { top:140mm; border-top:.15mm solid #ccc; padding-top:4mm; }
</style></head><body><main><section class="orihime-sheet orihime-front" aria-label="表面：漫画4ページ">${frontTitle}<div class="orihime-manga-pages">${images}</div></section><section class="orihime-sheet orihime-back" aria-label="裏面：脚本"><div class="orihime-script-bands"><article class="orihime-script-band">${escapeHtml(upperBand)}</article><article class="orihime-script-band">${escapeHtml(lowerBand)}</article></div><h1 class="orihime-title-column">${escapeHtml(screenplay.title)}</h1></section></main></body></html>`;
}

export async function printOrihimeFourUp(input: OrihimePrintInput): Promise<void> {
  if (typeof document === 'undefined') throw new OrihimePrintInputError('印刷はブラウザで実行してください。');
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
    await waitForFonts(frameDocument);
    fitScriptToOnePage(frameDocument);
    const frontTitle = frameDocument.querySelector<HTMLElement>('.orihime-front-title');
    if (frontTitle) {
      // Limit the title to the space of two full-size lines. Japanese glyphs
      // can extend beyond the line box, so scrollHeight would shrink even short titles.
      const titleHeight = 2 * parseFloat(frameWindow.getComputedStyle(frontTitle).lineHeight);
      for (let size = 19; size >= 9 && frontTitle.getBoundingClientRect().height > titleHeight; size -= 1) {
        frontTitle.style.fontSize = `${size}pt`;
      }
    }
    // Contain vertical-text paint overflow only after every title/body box fits.
    // Chromium otherwise reserves an additional blank print page for that paint.
    for (const sheet of frameDocument.querySelectorAll<HTMLElement>('.orihime-sheet')) sheet.style.overflow = 'hidden';
    await new Promise<void>((resolve) => frameWindow.requestAnimationFrame(() => resolve()));
    frameWindow.focus(); frameWindow.print();
  } finally {
    window.setTimeout(() => frame.remove(), 1_000);
  }
}

export function hasScriptOverflow(elements: readonly MeasurableElement[]): boolean {
  return elements.some((element) => element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight);
}

function fitScriptToOnePage(document: Document): void {
  const bands = Array.from(document.querySelectorAll<HTMLElement>('.orihime-script-band'));
  const title = document.querySelector<HTMLElement>('.orihime-title-column');
  if (bands.length !== 2 || title === null) throw new OrihimePrintInputError('脚本の印刷領域を準備できませんでした。');
  for (let size = 22; size >= 12; size -= 0.5) {
    title.style.fontSize = `${size}pt`;
    if (!hasScriptOverflow([title])) break;
  }
  for (let size = initialFontSizePt; size >= minimumFontSizePt; size -= 0.25) {
    for (const band of bands) band.style.fontSize = `${size}pt`;
    if (!hasScriptOverflow([...bands, title])) return;
  }
  throw new OrihimePrintInputError('脚本全体がA4裏面に収まらないため、印刷を中止しました。内容を短くして再度お試しください。');
}

async function waitForFonts(document: Document): Promise<void> {
  const fonts = document.fonts;
  if (fonts !== undefined) await fonts.ready;
}

async function waitForImages(document: Document): Promise<void> {
  await Promise.all(Array.from(document.images).map((image) => new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new OrihimePrintInputError('印刷用の画像を読み込めませんでした。')), imageTimeoutMs);
    const done = (): void => { window.clearTimeout(timer); if (image.naturalWidth > 0) resolve(); else reject(new OrihimePrintInputError('印刷用の画像を読み込めませんでした。')); };
    if (image.complete) { done(); return; }
    image.addEventListener('load', done, { once:true });
    image.addEventListener('error', () => { window.clearTimeout(timer); reject(new OrihimePrintInputError('印刷用の画像を読み込めませんでした。')); }, { once:true });
  })));
}

function assertSafeImageUrl(value: string): string {
  let url: URL; try { url = new URL(value); } catch { throw new OrihimePrintInputError('印刷用画像の形式を確認できませんでした。'); }
  if (url.protocol === 'data:') {
    if (!/^data:image\/(?:png|jpeg|webp);base64,/iu.test(value)) throw new OrihimePrintInputError('印刷用画像の形式を確認できませんでした。');
    return value;
  }
  if (url.protocol !== 'https:') throw new OrihimePrintInputError('印刷用画像の形式を確認できませんでした。');
  return url.toString();
}

function escapeHtml(value: string): string { return value.replace(/[&<>"']/gu, (character) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[character] ?? character); }
function escapeAttribute(value: string): string { return escapeHtml(value); }

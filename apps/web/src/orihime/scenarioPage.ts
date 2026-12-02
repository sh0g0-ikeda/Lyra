import { parseOrihimeScreenplay, splitScreenplayForPrint } from './screenplay';

export const ORIHIME_SCENARIO_WIDTH = 1588;
export const ORIHIME_SCENARIO_HEIGHT = 2246;
const PAGE_WIDTH = 794;
const PAGE_HEIGHT = 1123;
const MARGIN = 38;
const BAND_WIDTH = 586;
const BAND_HEIGHT = 510;
const BAND_GAP = 20;
const MAX_SCRIPT_LENGTH = 100_000;
const FONT_FAMILY = '"Noto Serif CJK JP","Noto Serif JP","Yu Mincho","Hiragino Mincho ProN",serif';

/** Spec §§2–5/8: snapshot the authored print back as one non-executable A4 image. */
export function createOrihimeScenarioSvg(script: string): string {
  if (script.length > MAX_SCRIPT_LENGTH) throw new Error('シナリオが長すぎるため、1枚に収まらない内容は出力できません。');
  if (Array.from(script).some(character => { const code = character.charCodeAt(0); return code < 32 && code !== 9 && code !== 10 && code !== 13; })) throw new Error('シナリオに出力できない文字が含まれています。');
  const screenplay = parseOrihimeScreenplay(script);
  const bands = splitScreenplayForPrint(screenplay.body);
  let size = 10;
  let columns: readonly string[][] = [];
  for (; size >= 1; size -= 0.25) {
    const pixels = size * 4 / 3;
    const capacity = Math.floor((BAND_HEIGHT - pixels) / pixels);
    columns = bands.map(band => wrapColumns(band, capacity));
    if (columns.every(band => band.length * pixels * 1.45 <= BAND_WIDTH)) break;
  }
  if (size < 1) throw new Error('シナリオ全文がA4の1枚に収まらないため、出力を中止しました。内容を短くして再度お試しください。');
  const titleCharacters = Array.from(screenplay.title).length;
  const titleSize = Math.min(22 * 4 / 3, (PAGE_HEIGHT - MARGIN * 2 - 30) / Math.max(1, titleCharacters));
  if (titleSize < 12 * 4 / 3) throw new Error('シナリオの題名がA4の1枚に収まらないため、出力を中止しました。');
  const pixels = size * 4 / 3;
  const text = columns.map((band, bandIndex) => band.map((column, index) => {
    const x = MARGIN + BAND_WIDTH - pixels * 0.8 - index * pixels * 1.45;
    const y = MARGIN + bandIndex * (BAND_HEIGHT + BAND_GAP) + pixels;
    return `<text x="${x}" y="${y}" font-size="${pixels}" writing-mode="vertical-rl" text-orientation="mixed" xml:space="preserve">${escapeXml(column)}</text>`;
  }).join('')).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${ORIHIME_SCENARIO_WIDTH}" height="${ORIHIME_SCENARIO_HEIGHT}" viewBox="0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}"><rect width="100%" height="100%" fill="white"/><g fill="#111" font-family="${escapeXml(FONT_FAMILY)}">${text}<path d="M650 38V1085" stroke="#222" stroke-width="1"/><path d="M38 558H624" stroke="#ccc" stroke-width="0.5"/><text x="717" y="${MARGIN + titleSize}" font-size="${titleSize}" writing-mode="vertical-rl" text-orientation="mixed">${escapeXml(screenplay.title)}</text></g></svg>`;
}

export async function renderOrihimeScenarioPage(script: string, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) throw new DOMException('出力を中止しました。', 'AbortError');
  const svg = createOrihimeScenarioSvg(script);
  await waitForFonts(signal);
  if (signal?.aborted) throw new DOMException('出力を中止しました。', 'AbortError');
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      const cleanup = (): void => { clearTimeout(timer); signal?.removeEventListener('abort', abort); };
      const abort = (): void => { cleanup(); image.src = ''; reject(new DOMException('出力を中止しました。', 'AbortError')); };
      const timer = setTimeout(() => { cleanup(); image.src = ''; reject(new Error('シナリオの出力に時間がかかっています。もう一度お試しください。')); }, 15_000);
      image.onload = (): void => { cleanup(); resolve(image); };
      image.onerror = (): void => { cleanup(); reject(new Error('シナリオの印刷ページを作成できませんでした。')); };
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort(); else image.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = ORIHIME_SCENARIO_WIDTH;
    canvas.height = ORIHIME_SCENARIO_HEIGHT;
    const context = canvas.getContext('2d');
    if (context === null) throw new Error('シナリオの印刷ページを作成できませんでした。');
    context.drawImage(image, 0, 0);
    return canvas.toDataURL('image/png').slice('data:image/png;base64,'.length);
  } finally { URL.revokeObjectURL(url); }
}

async function waitForFonts(signal?: AbortSignal): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const cleanup = (): void => { clearTimeout(timer); signal?.removeEventListener('abort', abort); };
    const abort = (): void => { cleanup(); reject(new DOMException('出力を中止しました。', 'AbortError')); };
    const timer = setTimeout(() => { cleanup(); reject(new Error('シナリオのフォントを準備できませんでした。もう一度お試しください。')); }, 15_000);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) { abort(); return; }
    void document.fonts.ready.then(() => { cleanup(); resolve(); }, () => { cleanup(); reject(new Error('シナリオのフォントを準備できませんでした。')); });
  });
}

function wrapColumns(body: string, capacity: number): string[] {
  return body.split('\n').flatMap(line => {
    const characters = Array.from(line);
    if (characters.length === 0) return [''];
    const result: string[] = [];
    for (let offset = 0; offset < characters.length; offset += capacity) result.push(characters.slice(offset, offset + capacity).join(''));
    return result;
  });
}
function escapeXml(value: string): string { return value.replace(/[&<>"']/gu, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[character] ?? character); }

import { PDFDocument, PageSizes } from 'pdf-lib';
import { PNG } from 'pngjs';
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

import {
  ORIHIME_SCENARIO_PNG_HEIGHT,
  ORIHIME_SCENARIO_PNG_WIDTH,
  appendOrihimeScenarioPage,
  decodeOrihimeScenarioPng,
} from '../../ops/orihime-receipts/pdfAppendix.js';

describe('Orihime receipt scenario appendix', () => {
  it('4ページの内容と寸法を保ち、最後にA4縦のシナリオ画像を1ページだけ追加する', async () => {
    const source = await fourPagePdf();
    const appendix = scenarioPng();
    const built = await appendOrihimeScenarioPage(source, appendix);
    const document = await PDFDocument.load(built);

    expect(document.getPageCount()).toBe(5);
    for (let index = 0; index < 4; index += 1) {
      expect(document.getPage(index).getSize()).toEqual({ width: 300 + index, height: 500 + index });
    }
    const last = document.getPage(4).getSize();
    expect(last.width).toBeCloseTo(PageSizes.A4[0]);
    expect(last.height).toBeCloseTo(PageSizes.A4[1]);
  });

  it('固定A4ピクセル寸法でないPNGと4ページでないPDFを拒否する', async () => {
    const wrongPng = PNG.sync.write(new PNG({ width: 16, height: 16 }));
    expect(() => decodeOrihimeScenarioPng(wrongPng.toString('base64'))).toThrow();

    const threePages = await PDFDocument.create();
    for (let index = 0; index < 3; index += 1) threePages.addPage();
    await expect(appendOrihimeScenarioPage(await threePages.save(), scenarioPng())).rejects.toThrow();
  });

  it('壊れたbase64とPNG署名偽装を拒否する', () => {
    expect(() => decodeOrihimeScenarioPng('not base64')).toThrow();
    expect(() => decodeOrihimeScenarioPng(Buffer.from('not-a-png').toString('base64'))).toThrow();
  });

  it('宣言走査線を超えて展開するIDATと重複IHDRをpdf-libより前で拒否する', () => {
    const expected = (1 + ORIHIME_SCENARIO_PNG_WIDTH * 4) * ORIHIME_SCENARIO_PNG_HEIGHT;
    const bomb = pngFromChunks([
      pngChunk('IHDR', pngHeader()),
      pngChunk('IDAT', deflateSync(Buffer.alloc(expected + 1))),
      pngChunk('IEND', Buffer.alloc(0)),
    ]);
    expect(() => decodeOrihimeScenarioPng(bomb.toString('base64'))).toThrow();

    const header = pngChunk('IHDR', pngHeader());
    const duplicateHeader = pngFromChunks([
      header,
      header,
      pngChunk('IDAT', deflateSync(Buffer.alloc(expected))),
      pngChunk('IEND', Buffer.alloc(0)),
    ]);
    expect(() => decodeOrihimeScenarioPng(duplicateHeader.toString('base64'))).toThrow();
  });

  it('UPNGへ渡さない契約外のancillary text chunkを拒否する', () => {
    const expected = (1 + ORIHIME_SCENARIO_PNG_WIDTH * 4) * ORIHIME_SCENARIO_PNG_HEIGHT;
    const withText = pngFromChunks([
      pngChunk('IHDR', pngHeader()),
      pngChunk('tEXt', Buffer.from('key-without-null-terminator')),
      pngChunk('IDAT', deflateSync(Buffer.alloc(expected))),
      pngChunk('IEND', Buffer.alloc(0)),
    ]);
    expect(() => decodeOrihimeScenarioPng(withText.toString('base64'))).toThrow();
  });
});

async function fourPagePdf(): Promise<Uint8Array> {
  const document = await PDFDocument.create();
  for (let index = 0; index < 4; index += 1) {
    const page = document.addPage([300 + index, 500 + index]);
    page.drawRectangle({ x: 10, y: 10, width: 20 + index, height: 30 + index });
  }
  return document.save({ useObjectStreams: false });
}

function scenarioPng(): Uint8Array {
  const png = new PNG({ width: ORIHIME_SCENARIO_PNG_WIDTH, height: ORIHIME_SCENARIO_PNG_HEIGHT });
  png.data.fill(255);
  return PNG.sync.write(png);
}

function pngHeader(): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(ORIHIME_SCENARIO_PNG_WIDTH, 0);
  header.writeUInt32BE(ORIHIME_SCENARIO_PNG_HEIGHT, 4);
  header[8] = 8;
  header[9] = 6;
  return header;
}

function pngChunk(type: string, data: Buffer): Buffer {
  if (!/^[A-Za-z]{4}$/u.test(type)) throw new Error('invalid PNG fixture chunk');
  const chunk = Buffer.alloc(12 + data.byteLength);
  chunk.writeUInt32BE(data.byteLength, 0);
  chunk.write(type, 4, 4, 'ascii');
  data.copy(chunk, 8);
  return chunk;
}

function pngFromChunks(chunks: readonly Buffer[]): Buffer {
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), ...chunks]);
}

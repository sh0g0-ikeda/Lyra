import { describe, expect, it } from 'vitest';
import { validateTiffImage } from '../../../packages/image-input/tiff.js';

function tiff(width = 2, height = 1): Uint8Array {
  const bytes = new Uint8Array(80);
  const view = new DataView(bytes.buffer);
  bytes.set([0x49, 0x49, 42, 0, 8, 0, 0, 0]);
  view.setUint16(8, 4, true);
  for (const [offset, tag, value] of [[10, 256, width], [22, 257, height], [34, 273, 64], [46, 279, 6]]) {
    view.setUint16(offset!, tag!, true); view.setUint16(offset! + 2, 4, true);
    view.setUint32(offset! + 4, 1, true); view.setUint32(offset! + 8, value!, true);
  }
  return bytes;
}

describe('TIFF画像のメタデータ制限', () => {
  it('通常のTIFFでは画像サイズを返す', () => { expect(validateTiffImage(tiff())).toEqual({ width: 2, height: 1 }); });
  it('画素上限を超える場合はデコード前に拒否する', () => { expect(() => validateTiffImage(tiff(100000, 100000))).toThrow('TIFF_IMAGE_INVALID'); });
  it('循環IFDの場合は拒否する', () => { const bytes = tiff(); new DataView(bytes.buffer).setUint32(58, 8, true); expect(() => validateTiffImage(bytes)).toThrow('TIFF_IMAGE_INVALID'); });
  it('IFDの参照が範囲外の場合は拒否する', () => { const bytes = tiff(); new DataView(bytes.buffer).setUint32(4, 10000, true); expect(() => validateTiffImage(bytes)).toThrow('TIFF_IMAGE_INVALID'); });
  it('タグ数が上限を超える場合は拒否する', () => { const bytes = tiff(); new DataView(bytes.buffer).setUint16(8, 513, true); expect(() => validateTiffImage(bytes)).toThrow('TIFF_IMAGE_INVALID'); });
  it('ゼロサイズの場合は拒否する', () => { expect(() => validateTiffImage(tiff(0, 1))).toThrow('TIFF_IMAGE_INVALID'); });
});

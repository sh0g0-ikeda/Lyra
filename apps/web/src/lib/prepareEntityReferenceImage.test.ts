import { describe, expect, it } from 'vitest';
import { detectEntityReferenceImportFormat, prepareEntityReferenceImage } from './prepareEntityReferenceImage';

describe('entity reference browser preparation', () => {
  it('MIMEが空のJFIFでも送信Fileの型をJPEGに補完し元バイトを保つ', async () => {
    const bytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46]);
    const source = new File([bytes], 'photo.jfif', { type: '' });
    const prepared = await prepareEntityReferenceImage(source);
    expect(prepared.file.type).toBe('image/jpeg');
    expect(new Uint8Array(await prepared.file.arrayBuffer())).toEqual(bytes);
  });

  it('申告MIMEが署名と異なる場合は実バイトに合わせて送信する', async () => {
    const source = new File([Uint8Array.from([0xff, 0xd8, 0xff])], 'photo.png', { type: 'image/png' });
    const prepared = await prepareEntityReferenceImage(source);
    expect(prepared.file.type).toBe('image/jpeg');
  });
  // Design: admission is byte-signature first. The upload boundary still gets
  // only JPEG/PNG/WebP after this helper has normalized a decodable raster.
  it.each([
    ['JFIF', Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46]), 'image/jpeg'],
    ['GIF', Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]), 'image/gif'],
    ['BMP', Uint8Array.from([0x42, 0x4d, 0, 0]), 'image/bmp'],
    ['AVIF', Uint8Array.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66, 0, 0, 0, 0, 0x6d, 0x69, 0x66, 0x31, 0, 0, 0, 0]), 'image/avif'],
    ['TIFF', Uint8Array.from([0x49, 0x49, 0x2a, 0x00]), 'image/tiff'],
  ] as const)('%sをMIMEではなくsignatureから認識する', (_name, bytes, expected) => {
    expect(detectEntityReferenceImportFormat(bytes)).toBe(expected);
  });

  it('SVGとRAWは拒否する', () => {
    expect(detectEntityReferenceImportFormat(new TextEncoder().encode('<svg/>'))).toBeNull();
    expect(detectEntityReferenceImportFormat(Uint8Array.from([0x52, 0x41, 0x57, 0x00]))).toBeNull();
  });
});

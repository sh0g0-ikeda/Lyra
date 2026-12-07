import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import tiff from 'utif';
import { entityReferenceImageDecoder } from './entityReferenceDecoders';
import { EntityReferenceImagePreparationError } from './prepareEntityReferenceImage';
import { invalidTiff, twoPixelTiff } from '../../../../tests/fixtures/image-import/twoPixelTiff';

const test = vi.hoisted(() => ({ heicTo: vi.fn() }));
const decodePixels = vi.spyOn(tiff, 'decodeImage');
vi.mock('heic-to/csp', () => ({ heicTo: test.heicTo }));

interface CanvasStub { width: number; height: number; getContext: ReturnType<typeof vi.fn>; toBlob: ReturnType<typeof vi.fn> }
let canvases: CanvasStub[];
let pixels: Uint8ClampedArray | null;
let failEncode = false;
beforeEach(() => {
  vi.clearAllMocks(); canvases = []; pixels = null; failEncode = false;
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('ImageData', class {
    public data: Uint8ClampedArray; public width: number; public height: number;
    public constructor(data: Uint8ClampedArray, width: number, height: number) { this.data = data; this.width = width; this.height = height; }
  });
  vi.stubGlobal('document', { createElement: vi.fn(() => {
    const canvas: CanvasStub = { width: 0, height: 0,
      getContext: vi.fn(() => ({ putImageData: (data: { data: Uint8ClampedArray }) => { pixels = data.data; }, fillRect: vi.fn(), drawImage: vi.fn() })),
      toBlob: vi.fn((callback: (blob: Blob | null) => void) => callback(failEncode ? null : new Blob([new Uint8Array([255, 216, 255])], { type: 'image/jpeg' }))),
    }; canvases.push(canvas); return canvas;
  }) });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('entity reference browser codecs', () => {
  it('インストール済みCSP版packageがheicTo関数を実際にexportする', async () => {
    const actual = await vi.importActual<typeof import('heic-to/csp')>('heic-to/csp');
    expect(typeof actual.heicTo).toBe('function');
  });

  it('実TIFFのRGBA画素をcanvasへ渡し変換後はcanvas領域を解放する', async () => {
    const output = await entityReferenceImageDecoder.decode(new File([twoPixelTiff()], 'photo.tif'), 'image/tiff');
    expect(Array.from(pixels ?? [])).toEqual([255, 0, 0, 255, 0, 255, 0, 255]);
    expect(decodePixels).toHaveBeenCalledOnce();
    expect(output.type).toBe('image/jpeg');
    expect(canvases).toHaveLength(2); expect(canvases.every(canvas => canvas.width === 0 && canvas.height === 0)).toBe(true);
  });

  it('TIFFのJPEG生成が失敗した場合もcanvas領域を解放する', async () => {
    failEncode = true;
    await expect(entityReferenceImageDecoder.decode(new File([twoPixelTiff()], 'photo.tif'), 'image/tiff')).rejects.toMatchObject({ code: 'CONVERSION_FAILED' });
    expect(canvases).toHaveLength(2); expect(canvases.every(canvas => canvas.width === 0 && canvas.height === 0)).toBe(true);
  });

  it.each(['truncated', 'oversized', 'cyclic', 'missing_pixels'] as const)('%s TIFFをcanvas割当前に安定したエラーで拒否する', async kind => {
    await expect(entityReferenceImageDecoder.decode(new File([invalidTiff(kind)], 'bad.tiff'), 'image/tiff')).rejects.toMatchObject({ code: 'CONVERSION_FAILED' });
    expect(canvases).toHaveLength(0); expect(decodePixels).not.toHaveBeenCalled();
  });

  it('HEICはCSP版codecの公開APIでJPEGへ変換する', async () => {
    test.heicTo.mockResolvedValue(new Blob(['jpeg'], { type: 'image/jpeg' }));
    const source = new File(['heic'], 'photo.heic');
    const output = await entityReferenceImageDecoder.decode(source, 'image/heic');
    expect(test.heicTo).toHaveBeenCalledWith({ blob: source, type: 'image/jpeg', quality: 0.9 });
    expect(output.type).toBe('image/jpeg');
  });

  it('壊れたHEICのvendor詳細を安定した変換エラーへ置き換える', async () => {
    test.heicTo.mockRejectedValue(new Error('private codec buffer detail'));
    const result = entityReferenceImageDecoder.decode(new File(['bad'], 'bad.heic'), 'image/heic');
    await expect(result).rejects.toBeInstanceOf(EntityReferenceImagePreparationError);
    await expect(result).rejects.toMatchObject({ code: 'CONVERSION_FAILED', message: 'CONVERSION_FAILED' });
  });

  it('HEIC codecが応答しない場合は10秒で変換失敗にする', async () => {
    vi.useFakeTimers(); test.heicTo.mockImplementation(() => new Promise(() => undefined));
    const result = entityReferenceImageDecoder.decode(new File(['heic'], 'slow.heic'), 'image/heic');
    const rejected = expect(result).rejects.toMatchObject({ code: 'CONVERSION_FAILED' });
    await vi.advanceTimersByTimeAsync(10_000); await rejected;
    expect(vi.getTimerCount()).toBe(0);
  });
});

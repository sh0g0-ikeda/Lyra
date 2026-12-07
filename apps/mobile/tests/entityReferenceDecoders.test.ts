import { beforeEach, describe, expect, it, vi } from 'vitest';
import { decode as decodePng } from 'fast-png';
import tiff from 'utif';
import { entityReferenceImageDecoder } from '@/lib/entityReferenceDecoders';
import { invalidTiff, twoPixelTiff } from '../../../tests/fixtures/image-import/twoPixelTiff';

const test = vi.hoisted(() => ({ writes: [] as Uint8Array[], deleted: vi.fn(), failWrite: false, load: vi.fn() }));
const decodePixels = vi.spyOn(tiff, 'decodeImage');
vi.mock('expo-file-system', () => ({
  Paths: { cache: 'file:///cache/' }, UploadType: { BINARY_CONTENT: 'binary' },
  File: class {
    public exists = false;
    public uri = 'file:///cache/tiff.png';
    public write(bytes: Uint8Array): void { this.exists = true; test.writes.push(bytes); if (test.failWrite) throw new Error('private disk error'); }
    public delete(): void { this.exists = false; test.deleted(); }
  },
}));
vi.mock('expo-image', () => ({ Image: { loadAsync: test.load } }));

beforeEach(() => { test.writes.length = 0; test.failWrite = false; vi.clearAllMocks(); });

describe('entity reference real TIFF decoder', () => {
  it('実TIFFを復号したPNGが赤と緑の2ピクセルを保持する', async () => {
    const output = await entityReferenceImageDecoder.decode({ uri: 'file:///photo.tiff', bytes: twoPixelTiff() });
    expect(test.writes).toHaveLength(1);
    const png = decodePng(test.writes[0]!);
    expect(decodePixels).toHaveBeenCalledOnce();
    expect([png.width, png.height, png.channels]).toEqual([2, 1, 4]);
    expect(Array.from(png.data)).toEqual([255, 0, 0, 255, 0, 255, 0, 255]);
    expect(output.uri).toBe('file:///cache/tiff.png');
    output.dispose?.(); output.dispose?.(); expect(test.deleted).toHaveBeenCalledOnce();
  });

  it.each(['truncated', 'oversized', 'cyclic', 'missing_pixels'] as const)('%s TIFFをcache生成前に拒否する', async kind => {
    await expect(entityReferenceImageDecoder.decode({ uri: 'file:///bad.tiff', bytes: invalidTiff(kind) })).rejects.toThrow();
    expect(test.writes).toHaveLength(0); expect(test.load).not.toHaveBeenCalled(); expect(decodePixels).not.toHaveBeenCalled();
  });

  it('PNG書込が途中で失敗した場合は一時ファイルを削除する', async () => {
    test.failWrite = true;
    await expect(entityReferenceImageDecoder.decode({ uri: 'file:///photo.tiff', bytes: twoPixelTiff() })).rejects.toThrow();
    expect(test.deleted).toHaveBeenCalledOnce();
  });

  it.each(['avif', 'gif', 'bmp', 'heic'])('%sはnative共有画像を引き渡し一度だけ解放する', async format => {
    const image = { release: vi.fn() }; test.load.mockResolvedValue(image);
    const output = await entityReferenceImageDecoder.decode({ uri: `file:///photo.${format}`, bytes: new Uint8Array([1, 2, 3]) });
    expect(test.load).toHaveBeenCalledWith(`file:///photo.${format}`, { maxWidth: 4096, maxHeight: 4096 });
    expect(output.image).toBe(image); expect(test.writes).toHaveLength(0);
    output.dispose?.(); output.dispose?.(); expect(image.release).toHaveBeenCalledOnce();
  });
});

import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { OPENAI_INPUT_IMAGE_MAX_BYTES } from '../../../../src/domain/constants/imageInput.js';
import { STORED_RASTER_IMAGE_MAX_BYTES } from '../../../../src/domain/generation/RasterImageInput.js';
import { normalizeAgentProviderImage } from '../../../../src/infrastructure/image/AgentProviderImageNormalizer.js';

describe('Agent provider画像正規化', () => {
  it('5MB以下の既存入力はbytesとMIMEを変えない', async () => {
    const imageData = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#f00' } }).png().toBuffer();

    const normalized = await normalizeAgentProviderImage({ imageData, mimeType: 'image/png' });

    expect(normalized).toEqual({ imageData, mimeType: 'image/png', normalized: false });
    expect(normalized.imageData).toBe(imageData);
  });

  it('5MB超20MB以下の保存画像は原本を変更せずprovider向け5MB以下の正しいMIMEへ変換する', async () => {
    const original = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#0f0' } }).png().toBuffer();
    const imageData = Buffer.concat([original, Buffer.alloc(OPENAI_INPUT_IMAGE_MAX_BYTES)]);

    const normalized = await normalizeAgentProviderImage({ imageData, mimeType: 'image/png' });

    expect(imageData.subarray(0, original.length)).toEqual(original);
    expect(normalized.normalized).toBe(true);
    expect(normalized.mimeType).toBe('image/webp');
    expect(normalized.imageData.length).toBeLessThanOrEqual(OPENAI_INPUT_IMAGE_MAX_BYTES);
    await expect(sharp(normalized.imageData).metadata()).resolves.toMatchObject({ format: 'webp' });
  });

  it('20MB超過と画像実体が壊れた5MB超入力をproviderへ渡さず拒否する', async () => {
    await expect(normalizeAgentProviderImage({
      imageData: Buffer.alloc(STORED_RASTER_IMAGE_MAX_BYTES + 1), mimeType: 'image/png',
    })).rejects.toMatchObject({ code: 'CONFIGURATION_ERROR' });
    await expect(normalizeAgentProviderImage({
      imageData: Buffer.alloc(OPENAI_INPUT_IMAGE_MAX_BYTES + 1), mimeType: 'image/png',
    })).rejects.toMatchObject({ code: 'CONFIGURATION_ERROR' });
  });
});

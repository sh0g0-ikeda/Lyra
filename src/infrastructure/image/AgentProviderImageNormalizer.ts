import sharp from 'sharp';
import { OPENAI_INPUT_IMAGE_MAX_BYTES } from '../../domain/constants/imageInput.js';
import { ConfigurationError } from '../../domain/errors/index.js';
import {
  assertRasterImageInput,
  STORED_RASTER_IMAGE_MAX_PIXELS,
  type RasterImageMimeType,
} from '../../domain/generation/RasterImageInput.js';

const PROVIDER_IMAGE_MAX_DIMENSION = 2_048;
const PROVIDER_IMAGE_FALLBACK_DIMENSION = 1_280;
const PROVIDER_IMAGE_DECODE_TIMEOUT_SECONDS = 10;

export interface AgentProviderImage {
  imageData: Buffer;
  mimeType: RasterImageMimeType;
  normalized: boolean;
}

/**
 * Keeps already-provider-safe bytes byte-identical. Larger trusted saved images
 * are decoded under the stored-raster limits and only the transient provider
 * payload is resized; the immutable stored original is never overwritten.
 */
export async function normalizeAgentProviderImage(input: {
  imageData: Buffer;
  mimeType: string;
}): Promise<AgentProviderImage> {
  let sourceMimeType: RasterImageMimeType;
  try {
    sourceMimeType = assertRasterImageInput(input.imageData, input.mimeType);
  } catch {
    throw new ConfigurationError('Agent provider input image is invalid');
  }
  if (input.imageData.length <= OPENAI_INPUT_IMAGE_MAX_BYTES) {
    return { imageData: input.imageData, mimeType: sourceMimeType, normalized: false };
  }

  try {
    const first = await renderProviderImage(input.imageData, PROVIDER_IMAGE_MAX_DIMENSION, 85);
    if (first.length <= OPENAI_INPUT_IMAGE_MAX_BYTES) {
      return { imageData: first, mimeType: 'image/webp', normalized: true };
    }
    const fallback = await renderProviderImage(input.imageData, PROVIDER_IMAGE_FALLBACK_DIMENSION, 72);
    if (fallback.length <= OPENAI_INPUT_IMAGE_MAX_BYTES) {
      return { imageData: fallback, mimeType: 'image/webp', normalized: true };
    }
  } catch {
    throw new ConfigurationError('Agent provider input image could not be normalized');
  }
  throw new ConfigurationError('Agent provider input image remains too large after normalization');
}

async function renderProviderImage(imageData: Buffer, maxDimension: number, quality: number): Promise<Buffer> {
  return sharp(imageData, {
    failOn: 'error',
    limitInputPixels: STORED_RASTER_IMAGE_MAX_PIXELS,
    sequentialRead: true,
  })
    .timeout({ seconds: PROVIDER_IMAGE_DECODE_TIMEOUT_SECONDS })
    .rotate()
    .resize({
      width: maxDimension,
      height: maxDimension,
      fit: 'inside',
      withoutEnlargement: true,
      kernel: sharp.kernel.lanczos3,
    })
    .webp({ quality, effort: 4 })
    .toBuffer();
}

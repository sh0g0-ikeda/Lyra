import type { EntityReferenceUploadMimeType } from '@/domain/payloads';
import { createExpoBinaryUploadFile, detectEntityReferenceMimeType, isEntityReferenceConvertibleRaster, type ExpoBinaryUploadFile } from '@/lib/expoBinaryUpload';
import type { ImageManipulatorContext, ImageRef } from 'expo-image-manipulator';
import type { ImageRef as DecodedImageRef } from 'expo-image';
import { entityReferenceImageDecoder } from '@/lib/entityReferenceDecoders';

const maximumImageSizeBytes = 5 * 1024 * 1024;
const maximumSourceImageSizeBytes = 20 * 1024 * 1024;
const maximumImagePixels = 40_000_000;
const maximumOutputDimension = 4096;
export type EntityReferenceImagePreparationErrorCode = 'MIME_UNSUPPORTED' | 'FILE_UNREADABLE' | 'FILE_TOO_LARGE' | 'CONVERSION_FAILED';

export class EntityReferenceImagePreparationError extends Error {
  public constructor(public readonly code: EntityReferenceImagePreparationErrorCode) { super(code); this.name = 'EntityReferenceImagePreparationError'; }
}

export interface PreparedEntityReferenceImage {
  file: ExpoBinaryUploadFile;
  mimeType: EntityReferenceUploadMimeType;
  sizeBytes: number;
  dispose: () => void;
}

/** Adapter seam for the later pure-JS TIFF decoder; it must return a local raster URI. */
export interface EntityReferenceImageDecoder {
  supports: (bytes: Uint8Array) => boolean;
  decode: (input: { uri: string; bytes: Uint8Array }) => Promise<{ uri: string; image?: DecodedImageRef; dispose?: () => void }>;
}

function assertSourceReportedSize(file: ExpoBinaryUploadFile): void {
  if (!file.exists || file.sizeBytes <= 0) throw new EntityReferenceImagePreparationError('FILE_UNREADABLE');
  if (file.sizeBytes > maximumSourceImageSizeBytes) throw new EntityReferenceImagePreparationError('FILE_TOO_LARGE');
}

function once(action: () => void): () => void {
  let done = false;
  return () => { if (done) return; done = true; try { action(); } catch { /* cache cleanup is best effort */ } };
}

async function bytesFor(file: ExpoBinaryUploadFile): Promise<Uint8Array> {
  try { return await file.readBytes(); } catch { throw new EntityReferenceImagePreparationError('FILE_UNREADABLE'); }
}

function assertActualSize(file: ExpoBinaryUploadFile, bytes: Uint8Array, maximumSizeBytes: number): number {
  if (bytes.length <= 0 || bytes.length > maximumSizeBytes || bytes.length !== file.sizeBytes) {
    throw new EntityReferenceImagePreparationError(bytes.length > maximumSizeBytes ? 'FILE_TOO_LARGE' : 'FILE_UNREADABLE');
  }
  return bytes.length;
}

/** Keeps bounded backend formats intact; other verified raster formats become disposable JPEG cache files. */
export async function prepareEntityReferenceImage(uri: string, decoder?: EntityReferenceImageDecoder): Promise<PreparedEntityReferenceImage> {
  let original: ExpoBinaryUploadFile;
  try { original = createExpoBinaryUploadFile(uri); assertSourceReportedSize(original); } catch (error) {
    if (error instanceof EntityReferenceImagePreparationError) throw error;
    throw new EntityReferenceImagePreparationError('FILE_UNREADABLE');
  }
  const originalBytes = await bytesFor(original);
  const originalSize = assertActualSize(original, originalBytes, maximumSourceImageSizeBytes);
  const supported = detectEntityReferenceMimeType(originalBytes.subarray(0, 12));
  if (supported !== null && originalSize <= maximumImageSizeBytes) return { file: original, mimeType: supported, sizeBytes: originalSize, dispose: () => undefined };
  if (supported === null && !isEntityReferenceConvertibleRaster(originalBytes.subarray(0, 64))) throw new EntityReferenceImagePreparationError('MIME_UNSUPPORTED');

  let context: ImageManipulatorContext | null = null;
  let image: ImageRef | null = null;
  let converted: ExpoBinaryUploadFile | null = null;
  let decodedDisposer: (() => void) | undefined;
  try {
    const imageDecoder = decoder ?? entityReferenceImageDecoder;
    const decoded = imageDecoder.supports(originalBytes) ? await imageDecoder.decode({ uri, bytes: originalBytes }) : { uri };
    decodedDisposer = decoded.dispose;
    const manipulator = await import('expo-image-manipulator');
    const nextContext = manipulator.ImageManipulator.manipulate(decoded.image ?? decoded.uri); context = nextContext;
    let nextImage = await nextContext.renderAsync(); image = nextImage;
    if (!Number.isSafeInteger(nextImage.width) || !Number.isSafeInteger(nextImage.height) || nextImage.width <= 0 || nextImage.height <= 0) throw new EntityReferenceImagePreparationError('CONVERSION_FAILED');
    if (nextImage.width > maximumOutputDimension || nextImage.height > maximumOutputDimension || nextImage.width * nextImage.height > maximumImagePixels) {
      if (nextImage.width >= nextImage.height) nextContext.resize({ width: maximumOutputDimension, height: null });
      else nextContext.resize({ width: null, height: maximumOutputDimension });
      nextImage.release();
      nextImage = await nextContext.renderAsync(); image = nextImage;
      if (nextImage.width > maximumOutputDimension || nextImage.height > maximumOutputDimension || nextImage.width * nextImage.height > maximumImagePixels) throw new EntityReferenceImagePreparationError('CONVERSION_FAILED');
    }
    const result = await nextImage.saveAsync({ format: manipulator.SaveFormat.JPEG, compress: 0.9 });
    if (result.uri === uri) throw new EntityReferenceImagePreparationError('CONVERSION_FAILED');
    converted = createExpoBinaryUploadFile(result.uri);
    if (!converted.exists || converted.sizeBytes <= 0 || converted.sizeBytes > maximumImageSizeBytes) throw new EntityReferenceImagePreparationError(converted.sizeBytes > maximumImageSizeBytes ? 'FILE_TOO_LARGE' : 'FILE_UNREADABLE');
    const convertedBytes = await bytesFor(converted);
    const convertedSize = assertActualSize(converted, convertedBytes, maximumImageSizeBytes);
    if (detectEntityReferenceMimeType(convertedBytes.subarray(0, 12)) !== 'image/jpeg') throw new EntityReferenceImagePreparationError('CONVERSION_FAILED');
    const disposable = once(converted.dispose);
    return { file: converted, mimeType: 'image/jpeg', sizeBytes: convertedSize, dispose: disposable };
  } catch (error) {
    if (converted !== null) once(converted.dispose)();
    if (error instanceof EntityReferenceImagePreparationError) throw error;
    throw new EntityReferenceImagePreparationError('CONVERSION_FAILED');
  } finally {
    try { decodedDisposer?.(); } catch { /* decoder cache cleanup must not mask a stable input result */ }
    try { image?.release(); } catch { /* native shared refs must not mask stable input errors */ }
    try { context?.release(); } catch { /* native shared refs must not mask stable input errors */ }
  }
}

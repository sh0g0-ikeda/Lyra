export const ENTITY_REFERENCE_UPLOAD_MAX_BYTES = 5 * 1024 * 1024;
export const ENTITY_REFERENCE_SOURCE_MAX_BYTES = 20 * 1024 * 1024;
export const ENTITY_REFERENCE_MAX_PIXELS = 40_000_000;
const ENTITY_REFERENCE_MAX_DIMENSION = 4096;
const ENTITY_REFERENCE_DECODE_TIMEOUT_MS = 10_000;

export type EntityReferenceImportFormat = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif' | 'image/bmp' | 'image/avif' | 'image/heic' | 'image/tiff';
export type PreparedEntityReferenceImage = { file: File; mimeType: 'image/jpeg' | 'image/png' | 'image/webp'; dispose: () => void };
export type EntityReferenceImagePreparationErrorCode = 'MIME_UNSUPPORTED' | 'FILE_TOO_LARGE' | 'FILE_UNREADABLE' | 'CONVERSION_FAILED' | 'DECODER_UNAVAILABLE';

export class EntityReferenceImagePreparationError extends Error {
  public readonly code: EntityReferenceImagePreparationErrorCode;

  public constructor(code: EntityReferenceImagePreparationErrorCode) {
    super(code);
    this.code = code;
    this.name = 'EntityReferenceImagePreparationError';
  }
}

/** HEIC/TIFF codecs are injected later; the adapter must output a browser-decodable raster File. */
export interface EntityReferenceImageDecoder {
  supports: (format: EntityReferenceImportFormat) => boolean;
  decode: (file: File, format: EntityReferenceImportFormat) => Promise<File>;
}

export function detectEntityReferenceImportFormat(bytes: Uint8Array): EntityReferenceImportFormat | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38 && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) return 'image/gif';
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return 'image/bmp';
  if (bytes.length >= 4 && ((bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0) || (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0 && bytes[3] === 0x2a))) return 'image/tiff';
  return detectIsoBmffImage(bytes);
}

export async function prepareEntityReferenceImage(file: File, decoder?: EntityReferenceImageDecoder): Promise<PreparedEntityReferenceImage> {
  if (file.size <= 0) throw new EntityReferenceImagePreparationError('FILE_UNREADABLE');
  if (file.size > ENTITY_REFERENCE_SOURCE_MAX_BYTES) throw new EntityReferenceImagePreparationError('FILE_TOO_LARGE');
  let source = file;
  let format = detectEntityReferenceImportFormat(new Uint8Array(await file.arrayBuffer()).subarray(0, 64));
  if (format === null) throw new EntityReferenceImagePreparationError('MIME_UNSUPPORTED');
  if ((format === 'image/jpeg' || format === 'image/png' || format === 'image/webp') && file.size <= ENTITY_REFERENCE_UPLOAD_MAX_BYTES) {
    const typedFile = file.type === format ? file : new File([file], file.name, { type: format, lastModified: file.lastModified });
    return { file: typedFile, mimeType: format, dispose: () => undefined };
  }
  if (format === 'image/heic' || format === 'image/tiff') {
    if (decoder === undefined || !decoder.supports(format)) throw new EntityReferenceImagePreparationError('DECODER_UNAVAILABLE');
    source = await decoder.decode(file, format);
    format = detectEntityReferenceImportFormat(new Uint8Array(await source.arrayBuffer()).subarray(0, 64));
    if (format === null) throw new EntityReferenceImagePreparationError('CONVERSION_FAILED');
  }
  return normalizeBrowserRaster(source);
}

async function normalizeBrowserRaster(file: File): Promise<PreparedEntityReferenceImage> {
  const url = URL.createObjectURL(file);
  try {
    const image = await loadImage(url);
    if (!Number.isSafeInteger(image.naturalWidth) || !Number.isSafeInteger(image.naturalHeight) || image.naturalWidth <= 0 || image.naturalHeight <= 0) throw new EntityReferenceImagePreparationError('CONVERSION_FAILED');
    const scale = Math.min(1, ENTITY_REFERENCE_MAX_DIMENSION / Math.max(image.naturalWidth, image.naturalHeight), Math.sqrt(ENTITY_REFERENCE_MAX_PIXELS / (image.naturalWidth * image.naturalHeight)));
    const width = Math.max(1, Math.floor(image.naturalWidth * scale)); const height = Math.max(1, Math.floor(image.naturalHeight * scale));
    const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
    const context = canvas.getContext('2d'); if (context === null) throw new EntityReferenceImagePreparationError('CONVERSION_FAILED');
    context.fillStyle = '#ffffff'; context.fillRect(0, 0, width, height); context.drawImage(image, 0, 0, width, height);
    const output = await canvasToBlob(canvas, 'image/jpeg', 0.9);
    if (output.size <= 0 || output.size > ENTITY_REFERENCE_UPLOAD_MAX_BYTES) throw new EntityReferenceImagePreparationError('FILE_TOO_LARGE');
    return { file: new File([output], 'entity-reference.jpg', { type: 'image/jpeg' }), mimeType: 'image/jpeg', dispose: () => undefined };
  } catch (error) {
    if (error instanceof EntityReferenceImagePreparationError) throw error;
    throw new EntityReferenceImagePreparationError('CONVERSION_FAILED');
  } finally { URL.revokeObjectURL(url); }
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image(); let settled = false;
    const finish = (action: () => void): void => { if (settled) return; settled = true; clearTimeout(timeout); image.onload = null; image.onerror = null; action(); };
    const timeout = setTimeout(() => finish(() => reject(new Error('decode timed out'))), ENTITY_REFERENCE_DECODE_TIMEOUT_MS);
    image.onload = () => finish(() => resolve(image)); image.onerror = () => finish(() => reject(new Error('decode failed'))); image.src = url;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (action: () => void): void => { if (settled) return; settled = true; clearTimeout(timeout); action(); };
    const timeout = setTimeout(() => finish(() => reject(new Error('encode timed out'))), ENTITY_REFERENCE_DECODE_TIMEOUT_MS);
    canvas.toBlob((blob) => finish(() => blob === null ? reject(new Error('encode failed')) : resolve(blob)), type, quality);
  });
}

function detectIsoBmffImage(bytes: Uint8Array): EntityReferenceImportFormat | null {
  if (bytes.length < 16 || bytes[4] !== 0x66 || bytes[5] !== 0x74 || bytes[6] !== 0x79 || bytes[7] !== 0x70) return null;
  const boxSize = (bytes[0]! * 0x1000000) + (bytes[1]! * 0x10000) + (bytes[2]! * 0x100) + bytes[3]!;
  if (boxSize < 16 || boxSize > bytes.length || boxSize > 64) return null;
  let heic = false;
  for (let offset = 8; offset + 4 <= boxSize; offset += 4) {
    const brand = String.fromCharCode(bytes[offset] ?? 0, bytes[offset + 1] ?? 0, bytes[offset + 2] ?? 0, bytes[offset + 3] ?? 0);
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
    if (['av01', 'avc1', 'hvc1', 'hev1', 'mp41', 'mp42', 'isom', 'iso2', 'qt  '].includes(brand)) return null;
    if (['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'heif'].includes(brand)) heic = true;
  }
  return heic ? 'image/heic' : null;
}

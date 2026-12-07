import { validateTiffImage } from '../../../../packages/image-input/tiff';
import { EntityReferenceImagePreparationError, type EntityReferenceImageDecoder } from './prepareEntityReferenceImage';

const CONVERSION_TIMEOUT_MS = 10_000;

export const entityReferenceImageDecoder: EntityReferenceImageDecoder = {
  supports: format => format === 'image/heic' || format === 'image/tiff',
  decode: async (file, format) => {
    try {
      if (format === 'image/heic') {
        // Bound loading and the CSP codec's worker response; late results cannot start an upload.
        const jpeg = await withTimeout(async () => {
          const { heicTo } = await import('heic-to/csp');
          return heicTo({ blob: file, type: 'image/jpeg', quality: 0.9 });
        });
        if (!(jpeg instanceof Blob) || jpeg.size === 0 || jpeg.type !== 'image/jpeg') throw conversionFailed();
        return new File([jpeg], 'entity-reference.jpg', { type: 'image/jpeg' });
      }
      if (format !== 'image/tiff') throw conversionFailed();
      return await decodeTiff(file);
    } catch {
      throw conversionFailed();
    }
  }
};

async function decodeTiff(file: File): Promise<File> {
  const buffer = await file.arrayBuffer();
  const size = validateTiffImage(new Uint8Array(buffer));
  const { default: tiff } = await import('utif');
  const first = tiff.decode(buffer)[0];
  if (first === undefined) throw conversionFailed();
  tiff.decodeImage(buffer, first);
  if (first.width !== size.width || first.height !== size.height) throw conversionFailed();
  const rgba = tiff.toRGBA8(first);
  if (rgba.length !== size.width * size.height * 4) throw conversionFailed();
  const canvas = document.createElement('canvas');
  let output: HTMLCanvasElement | undefined;
  try {
    const ratio = Math.min(1, 4096 / Math.max(size.width, size.height));
    canvas.width = size.width; canvas.height = size.height;
    const context = canvas.getContext('2d');
    if (context === null) throw conversionFailed();
    context.putImageData(new ImageData(new Uint8ClampedArray(rgba), size.width, size.height), 0, 0);
    output = document.createElement('canvas');
    output.width = Math.max(1, Math.round(size.width * ratio)); output.height = Math.max(1, Math.round(size.height * ratio));
    const outputContext = output.getContext('2d');
    if (outputContext === null) throw conversionFailed();
    outputContext.fillStyle = '#ffffff'; outputContext.fillRect(0, 0, output.width, output.height);
    outputContext.drawImage(canvas, 0, 0, output.width, output.height);
    const outputCanvas = output;
    const jpeg = await withTimeout(() => new Promise<Blob>((resolve, reject) => {
      outputCanvas.toBlob(blob => { if (blob === null || blob.size === 0) reject(conversionFailed()); else resolve(blob); }, 'image/jpeg', 0.9);
    }));
    return new File([jpeg], 'entity-reference.jpg', { type: 'image/jpeg' });
  } finally {
    canvas.width = 0; canvas.height = 0;
    if (output !== undefined) { output.width = 0; output.height = 0; }
  }
}

function withTimeout<T>(operation: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(conversionFailed()), CONVERSION_TIMEOUT_MS);
    Promise.resolve().then(operation).then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

function conversionFailed(): EntityReferenceImagePreparationError {
  return new EntityReferenceImagePreparationError('CONVERSION_FAILED');
}

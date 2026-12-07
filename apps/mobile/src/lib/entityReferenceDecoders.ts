import { randomUUID } from 'expo-crypto';
import { File, Paths } from 'expo-file-system';
import { validateTiffImage } from '../../../../packages/image-input/tiff';
import type { EntityReferenceImageDecoder } from '@/lib/prepareEntityReferenceImage';
import { isEntityReferenceConvertibleRaster } from '@/lib/expoBinaryUpload';

/** Android has no general TIFF decoder; normalize its first raster locally to PNG. */
export const entityReferenceImageDecoder: EntityReferenceImageDecoder = {
  supports: isEntityReferenceConvertibleRaster,
  decode: async ({ uri, bytes }) => {
    const isTiff = bytes.length >= 4 && ((bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 42 && bytes[3] === 0) || (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0 && bytes[3] === 42));
    if (!isTiff) {
      // Expo Image includes Glide's AVIF codec on Android, including older OS versions.
      // Its native shared image can be passed directly to ImageManipulator without re-encoding.
      const { Image } = await import('expo-image');
      const image = await Image.loadAsync(uri, { maxWidth: 4096, maxHeight: 4096 });
      let disposed = false;
      return { uri, image, dispose: () => { if (!disposed) { disposed = true; image.release(); } } };
    }
    const size = validateTiffImage(bytes);
    const buffer = Uint8Array.from(bytes).buffer;
    const { default: tiff } = await import('utif');
    const first = tiff.decode(buffer)[0];
    if (first === undefined) throw new Error('TIFF_IMAGE_INVALID');
    tiff.decodeImage(buffer, first);
    if (first.width !== size.width || first.height !== size.height) throw new Error('TIFF_IMAGE_INVALID');
    const rgba = tiff.toRGBA8(first);
    if (rgba.length !== size.width * size.height * 4) throw new Error('TIFF_IMAGE_INVALID');
    const { encode } = await import('fast-png');
    const png = encode({ width: size.width, height: size.height, data: rgba, channels: 4, depth: 8 });
    const temporary = new File(Paths.cache, `lyra-tiff-${randomUUID()}.png`);
    try { temporary.write(png); } catch (error) { if (temporary.exists) temporary.delete(); throw error; }
    return { uri: temporary.uri, dispose: () => { if (temporary.exists) temporary.delete(); } };
  }
};

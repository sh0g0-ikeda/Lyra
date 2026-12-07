declare module 'utif' {
  interface TiffDirectory { width?: number; height?: number; [tag: string]: unknown }
  const tiff: { decode(buffer: ArrayBuffer): TiffDirectory[]; decodeImage(buffer: ArrayBuffer, directory: TiffDirectory): void; toRGBA8(directory: TiffDirectory): Uint8Array };
  export default tiff;
}

import { PDFDocument, PageSizes } from 'pdf-lib';
import { inflateSync } from 'node:zlib';

export const ORIHIME_SCENARIO_PNG_WIDTH = 1588;
export const ORIHIME_SCENARIO_PNG_HEIGHT = 2246;
export const ORIHIME_SCENARIO_PNG_MAX_BYTES = 1_500_000;
export const ORIHIME_SOURCE_PDF_MAX_BYTES = 20 * 1024 * 1024;
export const ORIHIME_COMPOSED_PDF_MAX_BYTES = 24 * 1024 * 1024;

const PNG_SIGNATURE = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
const PNG_HEADER_BYTES = 33;
const ORIHIME_MANGA_PAGE_COUNT = 4;
const PNG_CHUNK_OVERHEAD_BYTES = 12;
const PNG_ALLOWED_CHUNKS = new Set(['IHDR', 'IDAT', 'IEND']);

export class OrihimeScenarioAppendixError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'OrihimeScenarioAppendixError';
  }
}

export function decodeOrihimeScenarioPng(value: string): Uint8Array {
  if (!isCanonicalBase64(value)) {
    throw new OrihimeScenarioAppendixError('Scenario page is not valid base64');
  }
  const bytes = Buffer.from(value, 'base64');
  if (bytes.byteLength < PNG_HEADER_BYTES || bytes.byteLength > ORIHIME_SCENARIO_PNG_MAX_BYTES) {
    throw new OrihimeScenarioAppendixError('Scenario page size is invalid');
  }
  if (!PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)) {
    throw new OrihimeScenarioAppendixError('Scenario page is not a PNG');
  }
  if (bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR') {
    throw new OrihimeScenarioAppendixError('Scenario page PNG header is invalid');
  }
  if (
    bytes.readUInt32BE(16) !== ORIHIME_SCENARIO_PNG_WIDTH
    || bytes.readUInt32BE(20) !== ORIHIME_SCENARIO_PNG_HEIGHT
  ) {
    throw new OrihimeScenarioAppendixError('Scenario page dimensions are invalid');
  }
  const bitDepth = bytes[24];
  const colorType = bytes[25];
  const compression = bytes[26];
  const filter = bytes[27];
  const interlace = bytes[28];
  if (
    bitDepth !== 8
    || (colorType !== 2 && colorType !== 6)
    || compression !== 0
    || filter !== 0
    || interlace !== 0
  ) {
    throw new OrihimeScenarioAppendixError('Scenario page PNG format is invalid');
  }
  validatePngChunks(bytes, colorType);
  return bytes;
}

export async function appendOrihimeScenarioPage(
  sourcePdf: Uint8Array,
  scenarioPng: Uint8Array,
): Promise<Uint8Array> {
  if (sourcePdf.byteLength < 5 || sourcePdf.byteLength > ORIHIME_SOURCE_PDF_MAX_BYTES) {
    throw new OrihimeScenarioAppendixError('Source PDF size is invalid');
  }
  if (Buffer.from(sourcePdf.subarray(0, 5)).toString('ascii') !== '%PDF-') {
    throw new OrihimeScenarioAppendixError('Source PDF header is invalid');
  }

  let document: PDFDocument;
  try {
    document = await PDFDocument.load(sourcePdf, {
      ignoreEncryption: false,
      throwOnInvalidObject: true,
      updateMetadata: false,
    });
  } catch {
    throw new OrihimeScenarioAppendixError('Source PDF could not be read');
  }
  if (document.getPageCount() !== ORIHIME_MANGA_PAGE_COUNT) {
    throw new OrihimeScenarioAppendixError('Source PDF must contain four manga pages');
  }

  try {
    const embedded = await document.embedPng(scenarioPng);
    if (
      embedded.width !== ORIHIME_SCENARIO_PNG_WIDTH
      || embedded.height !== ORIHIME_SCENARIO_PNG_HEIGHT
    ) {
      throw new OrihimeScenarioAppendixError('Scenario page dimensions changed during decoding');
    }
    const [pageWidth, pageHeight] = PageSizes.A4;
    const page = document.addPage([pageWidth, pageHeight]);
    page.drawImage(embedded, {
      x: 0,
      y: 0,
      width: pageWidth,
      height: pageHeight,
    });
    const result = await document.save({
      addDefaultPage: false,
      useObjectStreams: false,
      updateFieldAppearances: false,
    });
    if (result.byteLength < 1 || result.byteLength > ORIHIME_COMPOSED_PDF_MAX_BYTES) {
      throw new OrihimeScenarioAppendixError('Composed PDF size is invalid');
    }
    return result;
  } catch (error) {
    if (error instanceof OrihimeScenarioAppendixError) throw error;
    throw new OrihimeScenarioAppendixError('Scenario page could not be appended');
  }
}

function isCanonicalBase64(value: string): boolean {
  if (
    value.length < 4
    || value.length > Math.ceil(ORIHIME_SCENARIO_PNG_MAX_BYTES / 3) * 4
    || value.length % 4 !== 0
  ) {
    return false;
  }
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    const base64Character = (code >= 65 && code <= 90)
      || (code >= 97 && code <= 122)
      || (code >= 48 && code <= 57)
      || code === 43
      || code === 47;
    if (index < value.length - padding ? !base64Character : code !== 61) return false;
  }
  const decoded = Buffer.from(value, 'base64');
  return decoded.toString('base64') === value;
}

function validatePngChunks(bytes: Buffer, colorType: number): void {
  const idatChunks: Buffer[] = [];
  let offset = 8;
  let chunkIndex = 0;
  let sawHeader = false;
  let sawImageData = false;
  let imageDataEnded = false;
  let sawEnd = false;

  while (offset < bytes.byteLength) {
    if (offset + PNG_CHUNK_OVERHEAD_BYTES > bytes.byteLength) {
      throw new OrihimeScenarioAppendixError('Scenario page PNG chunk is truncated');
    }
    const length = bytes.readUInt32BE(offset);
    const typeStart = offset + 4;
    const dataStart = typeStart + 4;
    const dataEnd = dataStart + length;
    const chunkEnd = dataEnd + 4;
    if (dataEnd < dataStart || chunkEnd > bytes.byteLength) {
      throw new OrihimeScenarioAppendixError('Scenario page PNG chunk is invalid');
    }
    const type = bytes.toString('ascii', typeStart, dataStart);
    if (!/^[A-Za-z]{4}$/u.test(type)) {
      throw new OrihimeScenarioAppendixError('Scenario page PNG chunk type is invalid');
    }
    if (!PNG_ALLOWED_CHUNKS.has(type)) {
      throw new OrihimeScenarioAppendixError('Scenario page PNG has an unsupported chunk');
    }
    if (sawEnd) {
      throw new OrihimeScenarioAppendixError('Scenario page PNG has data after IEND');
    }

    if (type === 'IHDR') {
      if (chunkIndex !== 0 || sawHeader || length !== 13) {
        throw new OrihimeScenarioAppendixError('Scenario page PNG has an invalid IHDR');
      }
      sawHeader = true;
    } else if (!sawHeader) {
      throw new OrihimeScenarioAppendixError('Scenario page PNG is missing IHDR');
    } else if (type === 'IDAT') {
      if (imageDataEnded || length === 0) {
        throw new OrihimeScenarioAppendixError('Scenario page PNG image data is invalid');
      }
      sawImageData = true;
      idatChunks.push(bytes.subarray(dataStart, dataEnd));
    } else {
      if (sawImageData && type !== 'IEND') imageDataEnded = true;
      if (type === 'IEND') {
        if (!sawImageData || length !== 0 || chunkEnd !== bytes.byteLength) {
          throw new OrihimeScenarioAppendixError('Scenario page PNG end marker is invalid');
        }
        sawEnd = true;
      }
    }
    offset = chunkEnd;
    chunkIndex += 1;
  }
  if (!sawHeader || !sawImageData || !sawEnd) {
    throw new OrihimeScenarioAppendixError('Scenario page PNG structure is incomplete');
  }

  const channels = colorType === 6 ? 4 : 3;
  const bytesPerScanline = 1 + ORIHIME_SCENARIO_PNG_WIDTH * channels;
  const expectedInflatedBytes = bytesPerScanline * ORIHIME_SCENARIO_PNG_HEIGHT;
  let inflated: Buffer;
  try {
    inflated = inflateSync(Buffer.concat(idatChunks), { maxOutputLength: expectedInflatedBytes });
  } catch {
    throw new OrihimeScenarioAppendixError('Scenario page PNG image data is invalid');
  }
  if (inflated.byteLength !== expectedInflatedBytes) {
    throw new OrihimeScenarioAppendixError('Scenario page PNG scanline size is invalid');
  }
  for (let offsetInImage = 0; offsetInImage < inflated.byteLength; offsetInImage += bytesPerScanline) {
    if ((inflated[offsetInImage] ?? 5) > 4) {
      throw new OrihimeScenarioAppendixError('Scenario page PNG scanline filter is invalid');
    }
  }
}

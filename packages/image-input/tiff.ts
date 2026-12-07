export interface TiffImageSize { width: number; height: number }

const typeSizes = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8];

/** Bound metadata before a TIFF codec allocates pixels or follows nested IFDs. */
export function validateTiffImage(bytes: Uint8Array, maximumPixels = 40_000_000): TiffImageSize {
  const invalid = (): never => { throw new Error('TIFF_IMAGE_INVALID'); };
  if (bytes.length < 8) return invalid();
  if (bytes.length >= 12 && bytes[8] === 0x43 && bytes[9] === 0x52 && bytes[10] === 2 && bytes[11] === 0) return invalid();
  const little = bytes[0] === 0x49 && bytes[1] === 0x49;
  if (!little && !(bytes[0] === 0x4d && bytes[1] === 0x4d)) return invalid();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint16(2, little) !== 42) return invalid();
  const visited = new Set<number>();
  let tagTotal = 0;
  let primary: TiffImageSize | null = null;
  const scan = (offset: number, first: boolean): void => {
    if (offset === 0) return;
    if (visited.size >= 32 || visited.has(offset) || offset < 8 || offset + 2 > bytes.length) return invalid();
    visited.add(offset);
    const count = view.getUint16(offset, little);
    tagTotal += count;
    if (count > 512 || tagTotal > 4096 || offset + 2 + count * 12 + 4 > bytes.length) return invalid();
    let width = 0; let height = 0; let samples = 1; let bits = 8;
    let offsets: number[] | null = null; let counts: number[] | null = null;
    let tileOffsets: number[] | null = null; let tileCounts: number[] | null = null;
    let jpegOffset = 0; let jpegCount = 0;
    const children: number[] = [];
    for (let i = 0; i < count; i++) {
      const entry = offset + 2 + i * 12;
      const tag = view.getUint16(entry, little), type = view.getUint16(entry + 2, little);
      const number = view.getUint32(entry + 4, little), size = typeSizes[type];
      if (size === undefined || size === 0 || number > 1_000_000) return invalid();
      const length = number * size, valueOffset = length <= 4 ? entry + 8 : view.getUint32(entry + 8, little);
      if (valueOffset > bytes.length || length > bytes.length - valueOffset) return invalid();
      const integer = (index = 0): number => {
        if (index >= number) return invalid();
        if (type === 3) return view.getUint16(valueOffset + index * 2, little);
        if (type === 4) return view.getUint32(valueOffset + index * 4, little);
        return invalid();
      };
      if (tag === 256) width = integer();
      if (tag === 257) height = integer();
      if (tag === 277) samples = integer();
      if (tag === 50706 || (tag === 262 && [32803, 34892].includes(integer()))) return invalid();
      if ([273, 279, 324, 325].includes(tag)) {
        if (number === 0 || number > 100000) return invalid();
        const values = Array.from({ length: number }, (_value, index) => integer(index));
        if (tag === 273) offsets = values;
        if (tag === 279) counts = values;
        if (tag === 324) tileOffsets = values;
        if (tag === 325) tileCounts = values;
      }
      if (tag === 513) jpegOffset = integer();
      if (tag === 514) jpegCount = integer();
      if (tag === 258) {
        if (number === 0 || number > 8) return invalid();
        bits = 0;
        for (let bit = 0; bit < number; bit++) bits = Math.max(bits, integer(bit));
      }
      if ([330, 34665, 34853].includes(tag)) {
        if (number > 32) return invalid();
        for (let child = 0; child < number; child++) children.push(integer(child));
      }
    }
    if (first || (width > 0 && height > 0)) {
      if (width < 1 || height < 1 || width * height > maximumPixels || samples < 1 || samples > 8 || bits < 1 || bits > 32 || width * height * samples * Math.ceil(bits / 8) > 256 * 1024 * 1024) return invalid();
      if ((offsets === null) !== (counts === null) || (tileOffsets === null) !== (tileCounts === null) || (jpegOffset > 0) !== (jpegCount > 0)) return invalid();
      const ranges: Array<[number[], number[]]> = [];
      if (offsets !== null && counts !== null) ranges.push([offsets, counts]);
      if (tileOffsets !== null && tileCounts !== null) ranges.push([tileOffsets, tileCounts]);
      if (jpegOffset > 0) ranges.push([[jpegOffset], [jpegCount]]);
      if (ranges.length === 0) return invalid();
      for (const [dataOffsets, dataCounts] of ranges) {
        if (dataOffsets.length !== dataCounts.length) return invalid();
        for (let item = 0; item < dataOffsets.length; item++) {
          const start = dataOffsets[item]!, length = dataCounts[item]!;
          if (length <= 0 || start < 8 || start > bytes.length || length > bytes.length - start) return invalid();
        }
      }
      if (first) primary = { width, height };
    }
    for (const child of children) scan(child, false);
    scan(view.getUint32(offset + 2 + count * 12, little), false);
  };
  scan(view.getUint32(4, little), true);
  if (primary === null) return invalid();
  return primary;
}

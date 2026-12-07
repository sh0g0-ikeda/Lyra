/** Hand-encoded baseline TIFF: uncompressed, chunky RGB, red then green. No codec generates this fixture. */
export function twoPixelTiff(): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(146);
  const view = new DataView(bytes.buffer);
  bytes.set([0x49, 0x49, 42, 0, 8, 0, 0, 0]);
  view.setUint16(8, 10, true);
  const entries = [
    [256, 4, 1, 2], [257, 4, 1, 1], [258, 3, 3, 134], [259, 3, 1, 1], [262, 3, 1, 2],
    [273, 4, 1, 140], [277, 3, 1, 3], [278, 4, 1, 1], [279, 4, 1, 6], [284, 3, 1, 1],
  ];
  entries.forEach(([tag, type, count, value], index) => {
    const offset = 10 + index * 12;
    view.setUint16(offset, tag!, true); view.setUint16(offset + 2, type!, true);
    view.setUint32(offset + 4, count!, true); view.setUint32(offset + 8, value!, true);
  });
  bytes.set([8, 0, 8, 0, 8, 0], 134);
  bytes.set([255, 0, 0, 0, 255, 0], 140);
  return bytes;
}

export function invalidTiff(kind: 'truncated' | 'oversized' | 'cyclic' | 'missing_pixels'): Uint8Array<ArrayBuffer> {
  const bytes = twoPixelTiff(); const view = new DataView(bytes.buffer);
  if (kind === 'truncated') return bytes.subarray(0, 25);
  if (kind === 'missing_pixels') return bytes.subarray(0, 140);
  if (kind === 'oversized') view.setUint32(18, 40_000_001, true);
  if (kind === 'cyclic') view.setUint32(130, 8, true);
  return bytes;
}

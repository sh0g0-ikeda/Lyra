const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const OUTPUT_CHUNK_CHARACTERS = 16_384;

/** Encodes attachment bytes without relying on browser or Hermes global APIs. */
export function encodeUint8ArrayToBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  let characters: string[] = [];
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index] ?? 0;
    const hasSecond = index + 1 < bytes.length;
    const hasThird = index + 2 < bytes.length;
    const second = bytes[index + 1] ?? 0;
    const third = bytes[index + 2] ?? 0;
    characters.push(BASE64_ALPHABET[first >> 2]!,
      BASE64_ALPHABET[((first & 0x03) << 4) | (second >> 4)]!,
      hasSecond ? BASE64_ALPHABET[((second & 0x0f) << 2) | (third >> 6)]! : '=',
      hasThird ? BASE64_ALPHABET[third & 0x3f]! : '=');
    // Bound transient allocations for the maximum 5 MB attachment on phones.
    if (characters.length >= OUTPUT_CHUNK_CHARACTERS) {
      chunks.push(characters.join(''));
      characters = [];
    }
  }
  if (characters.length > 0) chunks.push(characters.join(''));
  return chunks.join('');
}

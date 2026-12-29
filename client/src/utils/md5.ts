/**
 * Small dependency-free MD5 implementation.
 *
 * Last.fm's desktop/web authentication requires an `api_sig` value built from
 * an MD5 digest of the sorted request parameters plus the shared secret. The
 * Web Crypto API intentionally does not expose MD5, so we implement the
 * standard RFC 1321 algorithm here.
 */

const SHIFT_AMOUNTS = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

const CONSTANTS = Array.from({ length: 64 }, (_, index) =>
  Math.floor(Math.abs(Math.sin(index + 1)) * 0x100000000) >>> 0,
);

function leftRotate(value: number, shift: number): number {
  return ((value << shift) | (value >>> (32 - shift))) >>> 0;
}

function wordToHexLE(value: number): string {
  let out = '';
  for (let i = 0; i < 4; i += 1) {
    out += ((value >>> (i * 8)) & 0xff).toString(16).padStart(2, '0');
  }
  return out;
}

export function md5(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLength = bytes.length * 8;
  const totalLength = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(totalLength);
  padded.set(bytes);
  padded[bytes.length] = 0x80;

  // Write the 64-bit message length in little-endian order.
  const lowBits = bitLength >>> 0;
  const highBits = Math.floor(bitLength / 0x100000000) >>> 0;
  const lengthOffset = totalLength - 8;
  padded[lengthOffset] = lowBits & 0xff;
  padded[lengthOffset + 1] = (lowBits >>> 8) & 0xff;
  padded[lengthOffset + 2] = (lowBits >>> 16) & 0xff;
  padded[lengthOffset + 3] = (lowBits >>> 24) & 0xff;
  padded[lengthOffset + 4] = highBits & 0xff;
  padded[lengthOffset + 5] = (highBits >>> 8) & 0xff;
  padded[lengthOffset + 6] = (highBits >>> 16) & 0xff;
  padded[lengthOffset + 7] = (highBits >>> 24) & 0xff;

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  for (let offset = 0; offset < totalLength; offset += 64) {
    const words = new Uint32Array(16);
    for (let i = 0; i < 16; i += 1) {
      const j = offset + i * 4;
      words[i] = (padded[j] | (padded[j + 1] << 8) | (padded[j + 2] << 16) | (padded[j + 3] << 24)) >>> 0;
    }

    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;

    for (let i = 0; i < 64; i += 1) {
      let f: number;
      let g: number;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }
      const sum = (a + f + CONSTANTS[i] + words[g]) >>> 0;
      const rotated = (b + leftRotate(sum, SHIFT_AMOUNTS[i])) >>> 0;
      a = d;
      d = c;
      c = b;
      b = rotated;
    }

    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }

  return wordToHexLE(a0) + wordToHexLE(b0) + wordToHexLE(c0) + wordToHexLE(d0);
}

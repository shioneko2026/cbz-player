// Read an image's format and pixel size from its first bytes, without decoding it.
// Used by Compare 2's summary (resolution / format rows). Node built-ins only, so
// image-header.test.ts can run under `node --experimental-strip-types --test`.

export interface PageInfo { format: string; width: number; height: number }

const JPEG_SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

function jpegSize(buf: Buffer): PageInfo | null {
  let off = 2;
  while (off + 4 <= buf.length) {
    if (buf[off] !== 0xff) return null;
    const marker = buf[off + 1];
    if (marker === 0xff) { off++; continue; }                                  // fill byte
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) { off += 2; continue; } // no length
    if (JPEG_SOF.has(marker)) {
      if (off + 9 > buf.length) return null;
      return { format: 'JPG', width: buf.readUInt16BE(off + 7), height: buf.readUInt16BE(off + 5) };
    }
    off += 2 + buf.readUInt16BE(off + 2);
  }
  return null;
}

function webpSize(buf: Buffer): PageInfo | null {
  const chunk = buf.toString('latin1', 12, 16);
  if (chunk === 'VP8X' && buf.length >= 30) {
    return { format: 'WEBP', width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 };
  }
  if (chunk === 'VP8L' && buf.length >= 25 && buf[20] === 0x2f) {
    const bits = buf.readUInt32LE(21);
    return { format: 'WEBP', width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8 ' && buf.length >= 30) {
    return { format: 'WEBP', width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
  }
  return null;
}

export function readImageHeader(buf: Buffer): PageInfo | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8) return jpegSize(buf);
  if (buf.readUInt32BE(0) === 0x89504e47 && buf.length >= 24 && buf.toString('latin1', 12, 16) === 'IHDR') {
    return { format: 'PNG', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return webpSize(buf);
  if (buf.toString('latin1', 0, 4) === 'GIF8') {
    return { format: 'GIF', width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  }
  if (buf[0] === 0x42 && buf[1] === 0x4d && buf.length >= 26) {
    return { format: 'BMP', width: Math.abs(buf.readInt32LE(18)), height: Math.abs(buf.readInt32LE(22)) };
  }
  return null; // AVIF and anything else: size unknown without decoding
}

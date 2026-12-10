// Run: node --experimental-strip-types --test src/main/image-header.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readImageHeader } from './image-header.ts';

function png(w: number, h: number): Buffer {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}

function jpeg(w: number, h: number): Buffer {
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  const dht = Buffer.from([0xff, 0xc4, 0x00, 0x04, 0x00, 0x00]);
  const sof = Buffer.alloc(19);
  sof.writeUInt16BE(0xffc0, 0);
  sof.writeUInt16BE(17, 2);
  sof[4] = 8;
  sof.writeUInt16BE(h, 5);
  sof.writeUInt16BE(w, 7);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, dht, sof]);
}

function webpVp8x(w: number, h: number): Buffer {
  const b = Buffer.alloc(30);
  b.write('RIFF', 0, 'latin1');
  b.writeUInt32LE(22, 4);
  b.write('WEBP', 8, 'latin1');
  b.write('VP8X', 12, 'latin1');
  b.writeUInt32LE(10, 16);
  b.writeUIntLE(w - 1, 24, 3);
  b.writeUIntLE(h - 1, 27, 3);
  return b;
}

test('reads PNG size', () => {
  assert.deepEqual(readImageHeader(png(1200, 1708)), { format: 'PNG', width: 1200, height: 1708 });
});

test('reads JPEG size past APP0 and DHT segments', () => {
  assert.deepEqual(readImageHeader(jpeg(1280, 1808)), { format: 'JPG', width: 1280, height: 1808 });
});

test('reads extended WebP size', () => {
  assert.deepEqual(readImageHeader(webpVp8x(1280, 1791)), { format: 'WEBP', width: 1280, height: 1791 });
});

test('garbage gives null', () => {
  assert.equal(readImageHeader(Buffer.from('not an image at all, just text')), null);
  assert.equal(readImageHeader(Buffer.alloc(0)), null);
});

test('a truncated JPEG gives null instead of throwing', () => {
  assert.equal(readImageHeader(jpeg(1280, 1808).subarray(0, 12)), null);
});

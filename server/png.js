import { crc32 } from 'node:zlib';
import { limits } from '../shared/event.js';

const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const bitDepths = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };

function validHeader(data, start) {
  const width = data.readUInt32BE(start);
  const height = data.readUInt32BE(start + 4);
  const [depth, color, compression, filter, interlace] = data.subarray(start + 8, start + 13);
  return width > 0 && height > 0 && Math.max(width, height) <= limits.canvasEdge &&
    width * height <= limits.canvasPixels && bitDepths[color]?.includes(depth) &&
    compression === 0 && filter === 0 && interlace <= 1;
}

export function validPng(data) {
  if (!Buffer.isBuffer(data) || data.length < 57 || !data.subarray(0, 8).equals(signature)) return false;

  let imageBytes = 0;
  let offset = 8;
  while (offset + 12 <= data.length) {
    const length = data.readUInt32BE(offset);
    const crcOffset = offset + 8 + length;
    const next = crcOffset + 4;
    if (next > data.length) return false;

    const type = data.toString('latin1', offset + 4, offset + 8);
    if (!/^[a-zA-Z]{4}$/.test(type) || crc32(data.subarray(offset + 4, crcOffset)) !== data.readUInt32BE(crcOffset)) return false;
    if (offset === 8 && (type !== 'IHDR' || length !== 13 || !validHeader(data, offset + 8))) return false;
    if (type === 'IHDR' && offset !== 8) return false;
    if (type === 'IDAT') imageBytes += length;
    if (type === 'IEND') return length === 0 && imageBytes > 0 && next === data.length;
    offset = next;
  }
  return false;
}

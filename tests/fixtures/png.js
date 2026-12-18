import { crc32, deflateSync } from 'node:zlib';

function chunk(type, body) {
  const name = Buffer.from(type);
  const bytes = Buffer.alloc(body.length + 12);
  bytes.writeUInt32BE(body.length);
  name.copy(bytes, 4);
  body.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

const header = Buffer.alloc(13);
header.writeUInt32BE(4, 0);
header.writeUInt32BE(3, 4);
header[8] = 8;
header[9] = 2;
export const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', header),
  chunk('IDAT', deflateSync(Buffer.alloc(39))),
  chunk('IEND', Buffer.alloc(0)),
]);

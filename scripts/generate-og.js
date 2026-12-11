// Generates public/og.png: 1200x630, warm Noun background with noggles
const fs = require('fs');
const zlib = require('zlib');

const OG_W = 1200;
const OG_H = 630;
const BG = [0xe1, 0xd7, 0xd5];
const RED = [0xf3, 0x32, 0x2c];
const WHITE = [0xff, 0xff, 0xff];
const BLACK = [0x00, 0x00, 0x00];

// Noggles on a 16x6 grid: [x, y, w, h, color]
const NOGGLES = [
  [3, 0, 6, 6, RED], [10, 0, 6, 6, RED], [0, 2, 3, 1, RED], [0, 3, 1, 2, RED], [9, 2, 1, 1, RED],
  [4, 1, 2, 4, WHITE], [11, 1, 2, 4, WHITE],
  [6, 1, 2, 4, BLACK], [13, 1, 2, 4, BLACK],
];
const UNIT = 50;
const OFF_X = (OG_W - 16 * UNIT) / 2;
const OFF_Y = (OG_H - 6 * UNIT) / 2;

const pixels = Buffer.alloc(OG_W * OG_H * 3);
for (let i = 0; i < OG_W * OG_H; i++) pixels.set(BG, i * 3);
for (const [x, y, w, h, color] of NOGGLES) {
  for (let py = OFF_Y + y * UNIT; py < OFF_Y + (y + h) * UNIT; py++) {
    for (let px = OFF_X + x * UNIT; px < OFF_X + (x + w) * UNIT; px++) {
      pixels.set(color, (py * OG_W + px) * 3);
    }
  }
}

// Minimal PNG encoder
const crc32Table = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crc32Table[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = (c >>> 8) ^ crc32Table[(c ^ buf[i]) & 0xff];
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typeData = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeData));
  return Buffer.concat([len, typeData, crc]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(OG_W, 0);
ihdr.writeUInt32BE(OG_H, 4);
ihdr[8] = 8; ihdr[9] = 2;

const rawRows = Buffer.alloc(OG_H * (1 + OG_W * 3));
for (let y = 0; y < OG_H; y++) {
  rawRows[y * (1 + OG_W * 3)] = 0;
  pixels.copy(rawRows, y * (1 + OG_W * 3) + 1, y * OG_W * 3, (y + 1) * OG_W * 3);
}

const compressed = zlib.deflateSync(rawRows, { level: 9 });
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  pngChunk('IHDR', ihdr),
  pngChunk('IDAT', compressed),
  pngChunk('IEND', Buffer.alloc(0)),
]);

fs.writeFileSync(__dirname + '/../public/og.png', png);
console.log(`Generated public/og.png (${png.length} bytes, ${OG_W}x${OG_H})`);

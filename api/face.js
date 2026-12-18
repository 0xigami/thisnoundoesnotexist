// Picture of any TNDNE by token ID, for agents and anything else that wants a Noun as an image.
//
//   /api/face?id=1013142171019                 SVG
//   /api/face?id=1013142171019&format=png      PNG, 512px
//   /api/face?id=1013142171019&format=png&size=1024
//
// Also reachable as /face/<id>.svg and /face/<id>.png (see vercel.json).
// Drawn from the same bundled art as the site. The contract's tokenURI is the canonical image:
// it alone adds the improvenance pixel to a claimed token whose traits a real Noun later got.
const zlib = require('zlib');
const Renderer = require('../public/js/renderer.js');
const traits = require('../public/data/traits.json');

const SIZE = Renderer.NOUN_SIZE;   // 32

// 1013142171019 -> [1, 13, 142, 171, 19], or null if it is not a valid Noun
function seedOf(id) {
  if (!/^\d{1,15}$/.test(String(id))) return null;
  let n = BigInt(id);
  const seed = [];
  for (let i = 0; i < 5; i++) { seed.unshift(Number(n % 1000n)); n /= 1000n; }
  if (n !== 0n || seed.some((v, i) => v >= traits.counts[i])) return null;
  return seed;
}

function svg(seed) {
  return Renderer.renderNoun(traits, seed).replace('<svg ', '<svg width="320" height="320" ');
}

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

// Each Noun pixel becomes a square of `scale` real pixels
function png(seed, scale) {
  const pixels = Renderer.nounPixels(traits, seed);
  const width = SIZE * scale;
  const row = Buffer.alloc(1 + width * 3);
  const rows = [];
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const hex = String(pixels[y * SIZE + x]).replace('#', '');
      const r = parseInt(hex.slice(0, 2), 16), g = parseInt(hex.slice(2, 4), 16), b = parseInt(hex.slice(4, 6), 16);
      for (let dx = 0; dx < scale; dx++) { const o = 1 + (x * scale + dx) * 3; row[o] = r; row[o + 1] = g; row[o + 2] = b; }
    }
    const copy = Buffer.from(row);
    for (let dy = 0; dy < scale; dy++) rows.push(copy);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(width, 4); header[8] = 8; header[9] = 2;   // 8 bits, RGB
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

function handler(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const seed = seedOf(url.searchParams.get('id'));
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (!seed) {
    res.statusCode = 400;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ error: 'id must be a token ID: background*10^12 + body*10^9 + accessory*10^6 + head*10^3 + glasses, each trait within range', counts: traits.counts }));
  }
  // New art is rare, but the DAO can redraw a trait: cache for an hour, not forever
  res.setHeader('Cache-Control', 'public, max-age=3600, s-maxage=3600');
  if (url.searchParams.get('format') === 'png') {
    const asked = Number(url.searchParams.get('size')) || 512;
    const scale = Math.min(64, Math.max(1, Math.round(asked / SIZE)));   // 32px to 2048px
    res.statusCode = 200;
    res.setHeader('Content-Type', 'image/png');
    return res.end(png(seed, scale));
  }
  res.statusCode = 200;
  res.setHeader('Content-Type', 'image/svg+xml');
  res.end(svg(seed));
}

module.exports = handler;
module.exports.seedOf = seedOf;
module.exports.svg = svg;
module.exports.png = png;

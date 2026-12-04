'use strict';
// Tiny image server for the NEEO: solid-color PNG swatches at /swatch/<rrggbb>.png
// (the Brain fetches the image and passes it on to the remote).
const http = require('http');
const zlib = require('zlib');
const log = require('./log');

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

const cache = new Map();
function swatchPng(hex, size = 160) {
  const key = `${hex}:${size}`;
  if (cache.has(key)) return cache.get(key);
  const r = parseInt(hex.slice(0, 2), 16), g = parseInt(hex.slice(2, 4), 16), b = parseInt(hex.slice(4, 6), 16);
  const row = Buffer.alloc(1 + size * 3);
  for (let x = 0; x < size; x++) { row[1 + x * 3] = r; row[2 + x * 3] = g; row[3 + x * 3] = b; }
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
  if (cache.size > 500) cache.clear();
  cache.set(key, png);
  return png;
}

function startImageServer(port) {
  const server = http.createServer((req, res) => {
    log.debug('image request %s from %s', req.url, req.socket.remoteAddress);
    const m = req.url.match(/^\/swatch\/([0-9a-fA-F]{6})\.png(?:\?.*)?$/);
    if (!m) { res.writeHead(404); return res.end(); }
    const png = swatchPng(m[1].toLowerCase(), /large/.test(req.url) ? 320 : 160);
    res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': png.length, 'Cache-Control': 'public, max-age=86400' });
    res.end(png);
  });
  server.on('error', (e) => log.error('Image server on port %d failed: %s', port, e.message));
  server.listen(port, () => log.info('Color swatches served on port %d', port));
  return server;
}

const toHex = ([r, g, b]) => [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');

module.exports = { startImageServer, swatchPng, toHex };

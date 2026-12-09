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
    const ic = req.url.match(/^\/icon\/([a-z0-9-]+)\.png(?:\?.*)?$/);
    if (ic) {
      const icon = iconPng(ic[1]);
      if (!icon) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': icon.length, 'Cache-Control': 'public, max-age=86400' });
      return res.end(icon);
    }
    // /art/<base64url of an HA entity_picture> : cover art proxied from Home Assistant
    const art = req.url.match(/^\/art\/([A-Za-z0-9_-]+)(?:\.jpg)?(?:\?.*)?$/);
    if (art) { proxyArt(Buffer.from(art[1], 'base64url').toString('utf8'), res); return undefined; }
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

// Material Design Icons rendered white on a dark rounded tile, served at /icon/<mdi-name>.png
const fs = require('fs');
const path = require('path');
let Resvg = null;
try { ({ Resvg } = require('@resvg/resvg-js')); } catch (e) { log.warn('Icon renderer unavailable: %s', e.message); }
const MDI_DIR = path.join(path.dirname(require.resolve('@mdi/svg/package.json')), 'svg');
const iconCache = new Map();

function iconPng(name, size = 160) {
  const key = `${name}:${size}`;
  if (iconCache.has(key)) return iconCache.get(key);
  if (!Resvg || !/^[a-z0-9-]+$/.test(name)) return null;
  let svg;
  try { svg = fs.readFileSync(path.join(MDI_DIR, `${name}.svg`), 'utf8'); } catch (e) { return null; }
  const d = (svg.match(/ d="([^"]+)"/) || [])[1];
  if (!d) return null;
  const tile = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24">`
    + '<rect x="0" y="0" width="24" height="24" rx="5" fill="#2b2f36"/>'
    + `<g transform="translate(4.5 4.5) scale(0.625)"><path fill="#ffffff" d="${d}"/></g></svg>`;
  const png = Buffer.from(new Resvg(tile, { fitTo: { mode: 'width', value: size } }).render().asPng());
  if (iconCache.size > 300) iconCache.clear();
  iconCache.set(key, png);
  return png;
}

const toHex = ([r, g, b]) => [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');

// Home Assistant HTTP base for cover art (set by the worker): { base: 'http://supervisor/core', token }
let haHttp = null;
function setHaHttp(conf) { haHttp = conf; }

function proxyArt(picture, res) {
  const abs = /^https?:\/\//.test(picture);
  if (!abs && !haHttp) { res.writeHead(404); res.end(); return; }
  const url = abs ? picture : haHttp.base + picture;
  const headers = !abs && haHttp.token ? { Authorization: `Bearer ${haHttp.token}` } : {};
  fetch(url, { headers, signal: AbortSignal.timeout(8000) })
    .then(async (r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const buf = Buffer.from(await r.arrayBuffer());
      res.writeHead(200, { 'Content-Type': r.headers.get('content-type') || 'image/jpeg', 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=300' });
      res.end(buf);
    })
    .catch((e) => { log.debug('cover art %s failed: %s', picture.split('?')[0], e.message); res.writeHead(404); res.end(); });
}

const artPath = (picture) => `/art/${Buffer.from(picture, 'utf8').toString('base64url')}.jpg`;

module.exports = { startImageServer, swatchPng, iconPng, toHex, setHaHttp, artPath };

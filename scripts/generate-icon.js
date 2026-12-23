'use strict';

/**
 * Generate the Archbeam app icon at build time — no binary assets in
 * the repo, no image dependencies. Draws the arch logo (amber arch +
 * green live dot on the app's dark background, matching the website
 * and installer artwork) with 4x supersampling, encodes PNGs with a
 * minimal encoder (zlib is built in), and packs them into a
 * multi-size .ico for electron-builder / Windows.
 *
 * Outputs:
 *   build/icon.ico        (16/24/32/48/64/128/256, PNG-in-ICO)
 *   build/icon.png        (256px, for reference)
 *   src/assets/icon.png   (256px, shipped in the app for the window
 *                          and tray icons)
 *
 * Run automatically by `npm run build`; safe to run standalone:
 *   node scripts/generate-icon.js
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const SIZES = [16, 24, 32, 48, 64, 128, 256];

// Colours (app identity).
const BG = [0x0a, 0x0d, 0x10];
const AMBER = [0xf2, 0xa3, 0x3c];
const GREEN = [0x41, 0xd9, 0x8d];

// Logo geometry in a 256x256 space, mirroring installer/build.ps1:
// arch = semicircle (centre 128,115, radius 85) + legs down to y=226,
// stroke width 26; green dot centre (128,198), radius 20.
function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((px - x1) * dx + (py - y1) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const cx = x1 + t * dx;
  const cy = y1 + t * dy;
  return Math.hypot(px - cx, py - cy);
}

function archDistance(x, y) {
  // Legs.
  let d = Math.min(
    distToSegment(x, y, 43, 115, 43, 226),
    distToSegment(x, y, 213, 115, 213, 226)
  );
  // Semicircle top: distance to the arc (only the upper half counts;
  // below the centre line the legs are the closest feature anyway).
  if (y <= 115) {
    d = Math.min(d, Math.abs(Math.hypot(x - 128, y - 115) - 85));
  } else {
    d = Math.min(
      d,
      Math.hypot(x - 43, y - 115),
      Math.hypot(x - 213, y - 115)
    );
  }
  return d;
}

function sampleColor(x, y) {
  if (Math.hypot(x - 128, y - 198) <= 20) return GREEN;
  if (archDistance(x, y) <= 13) return AMBER;
  return BG;
}

/** Render an RGBA buffer at the given size, 4x supersampled. */
function renderRgba(size) {
  const SS = 4;
  const scale = 256 / size;
  const buf = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const x = (px + (sx + 0.5) / SS) * scale;
          const y = (py + (sy + 0.5) / SS) * scale;
          const c = sampleColor(x, y);
          r += c[0];
          g += c[1];
          b += c[2];
        }
      }
      const n = SS * SS;
      const i = (py * size + px) * 4;
      buf[i] = Math.round(r / n);
      buf[i + 1] = Math.round(g / n);
      buf[i + 2] = Math.round(b / n);
      buf[i + 3] = 255;
    }
  }
  return buf;
}

/* ---------- minimal PNG encoder ---------- */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(rgba, size) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type RGBA
  // compression/filter/interlace stay 0.
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

/** Pack PNGs into an .ico (PNG-compressed entries, Vista+). */
function encodeIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(entries.length, 4);
  const dir = [];
  let offset = 6 + entries.length * 16;
  for (const { size, png } of entries) {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size; // width (0 = 256)
    entry[1] = size >= 256 ? 0 : size; // height
    entry[2] = 0; // palette
    entry[3] = 0; // reserved
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += png.length;
    dir.push(entry);
  }
  return Buffer.concat([header, ...dir, ...entries.map((e) => e.png)]);
}

function main() {
  const entries = SIZES.map((size) => ({
    size,
    png: encodePng(renderRgba(size), size)
  }));
  const ico = encodeIco(entries);
  const png256 = entries[entries.length - 1].png;

  const buildDir = path.join(ROOT, 'build');
  const assetsDir = path.join(ROOT, 'src', 'assets');
  fs.mkdirSync(buildDir, { recursive: true });
  fs.mkdirSync(assetsDir, { recursive: true });
  fs.writeFileSync(path.join(buildDir, 'icon.ico'), ico);
  fs.writeFileSync(path.join(buildDir, 'icon.png'), png256);
  fs.writeFileSync(path.join(assetsDir, 'icon.png'), png256);
  console.log(
    'Generated build/icon.ico (' + ico.length + ' bytes, sizes ' +
    SIZES.join('/') + ') and src/assets/icon.png'
  );
}

if (require.main === module) main();

module.exports = { renderRgba, encodePng, encodeIco, SIZES };

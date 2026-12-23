'use strict';

/**
 * Build the delta-update assets for a release:
 *   Archbeam-<version>-manifest.json  every payload file + SHA-256
 *   Archbeam-<version>-delta.zip      app-code files only
 *                                    (resources/app.asar[.unpacked/**])
 *
 * Usage: node scripts/make-delta.js <win-unpacked-dir> <version> [out-dir]
 *
 * The installed app diffs its files against the manifest and only
 * downloads the delta zip when nothing outside it changed; otherwise
 * it falls back to the full installer. Node built-ins only.
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Minimal zip writer (deflate). entries: [{name, data:Buffer}] */
function buildZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const compressed = zlib.deflateRawSync(entry.data, { level: 9 });
    const crc = crc32(entry.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    chunks.push(local, name, compressed);

    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x0800, 8);
    header.writeUInt16LE(8, 10);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(compressed.length, 20);
    header.writeUInt32LE(entry.data.length, 24);
    header.writeUInt16LE(name.length, 28);
    header.writeUInt32LE(offset, 42);
    central.push(header, name);
    offset += local.length + name.length + compressed.length;
  }
  const centralSize = central.reduce((sum, b) => sum + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, ...central, end]);
}

function listFiles(absDir, relBase, out) {
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    const rel = relBase ? relBase + '/' + entry.name : entry.name;
    if (entry.isDirectory()) listFiles(path.join(absDir, entry.name), rel, out);
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function main() {
  const payloadDir = process.argv[2];
  const version = process.argv[3];
  const outDir = process.argv[4] || '.';
  if (!payloadDir || !version) {
    console.error('Usage: node scripts/make-delta.js <win-unpacked-dir> <version> [out-dir]');
    process.exit(2);
  }
  const relFiles = listFiles(payloadDir, '', []).sort();
  const files = [];
  const deltaEntries = [];
  for (const rel of relFiles) {
    const data = fs.readFileSync(path.join(payloadDir, ...rel.split('/')));
    files.push({ path: rel, size: data.length, sha256: sha256(data) });
    if (rel === 'resources/app.asar' || rel.startsWith('resources/app.asar.unpacked/')) {
      deltaEntries.push({ name: rel, data });
    }
  }
  if (!deltaEntries.length) {
    console.error('No resources/app.asar found in ' + payloadDir);
    process.exit(1);
  }
  fs.mkdirSync(outDir, { recursive: true });
  const manifestPath = path.join(outDir, `Archbeam-${version}-manifest.json`);
  const deltaPath = path.join(outDir, `Archbeam-${version}-delta.zip`);
  fs.writeFileSync(manifestPath, JSON.stringify({ version, files }, null, 2) + '\n');
  fs.writeFileSync(deltaPath, buildZip(deltaEntries));
  console.log(`manifest: ${manifestPath} (${files.length} files)`);
  console.log(`delta:    ${deltaPath} (${deltaEntries.length} files, ` +
    `${(fs.statSync(deltaPath).size / 1048576).toFixed(2)} MB)`);
}

if (require.main === module) main();

module.exports = { buildZip, crc32 };

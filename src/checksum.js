'use strict';

/**
 * SHA-256 helpers for verifying downloaded binaries against the
 * checksums published with their official GitHub release.
 *
 * Handles the formats Archbeam meets in the wild:
 *   - GitHub API asset digest:        "sha256:<hex>"
 *   - sha256sum output (SHA256SUMS):  "<hex>  <filename>"
 *   - cloudflared release notes:      "<filename>: <hex>"
 *
 * Node built-ins only; safe to require/test on Linux.
 */

const fs = require('fs');
const crypto = require('crypto');

const HEX64 = /^[0-9a-f]{64}$/i;

/** Normalise a digest/checksum value to lowercase hex, or null. */
function normalizeSha256(value) {
  if (!value || typeof value !== 'string') return null;
  let v = value.trim().toLowerCase();
  if (v.startsWith('sha256:')) v = v.slice('sha256:'.length).trim();
  return HEX64.test(v) ? v : null;
}

/**
 * Parse checksum text into a Map of filename -> lowercase hex digest.
 * Accepts sha256sum lines ("<hex>  [*]<name>") and the
 * "<name>: <hex>" lines cloudflared publishes in its release notes.
 * Unrecognised lines are ignored.
 */
function parseSha256Sums(text) {
  const map = new Map();
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    let m = line.match(/^([0-9a-f]{64})\s+\*?(.+)$/i);
    if (m) {
      map.set(m[2].trim(), m[1].toLowerCase());
      continue;
    }
    m = line.match(/^([^:\s][^:]*?):\s*(?:sha256:)?([0-9a-f]{64})$/i);
    if (m) {
      map.set(m[1].trim(), m[2].toLowerCase());
    }
  }
  return map;
}

/**
 * Find the expected digest for a filename in parsed sums. Matches the
 * exact name, then the basename (sums files sometimes carry paths).
 */
function findChecksum(sums, filename) {
  if (!sums || !filename) return null;
  if (sums.has(filename)) return sums.get(filename);
  const base = String(filename).split(/[\\/]/).pop();
  if (sums.has(base)) return sums.get(base);
  for (const [name, digest] of sums.entries()) {
    if (String(name).split(/[\\/]/).pop() === base) return digest;
  }
  return null;
}

/** Stream a file through SHA-256; resolves to lowercase hex. */
function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/** SHA-256 of a Buffer/string, lowercase hex. */
function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/**
 * Verify a file against an expected digest (any accepted format).
 * @returns {Promise<{ok:boolean, actual:string, expected:string|null}>}
 */
async function verifyFile(filePath, expected) {
  const expectedHex = normalizeSha256(expected);
  const actual = await sha256File(filePath);
  return { ok: Boolean(expectedHex) && actual === expectedHex, actual, expected: expectedHex };
}

/**
 * Verify a file against checksum text (SHA256SUMS.txt contents or
 * release-notes checksum lines) by filename.
 * @returns {Promise<{ok:boolean, actual:string, expected:string|null, found:boolean}>}
 */
async function verifyFileAgainstSums(filePath, filename, sumsText) {
  const expected = findChecksum(parseSha256Sums(sumsText), filename);
  const actual = await sha256File(filePath);
  return {
    ok: Boolean(expected) && actual === expected,
    actual,
    expected,
    found: Boolean(expected)
  };
}

module.exports = {
  normalizeSha256,
  parseSha256Sums,
  findChecksum,
  sha256File,
  sha256Hex,
  verifyFile,
  verifyFileAgainstSums
};

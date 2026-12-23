'use strict';

/**
 * Delta self-update planning and staging.
 *
 * Each release publishes:
 *   Archbeam-<version>-manifest.json  every payload file (path/size/sha256)
 *   Archbeam-<version>-delta.zip      the app-code files that change in a
 *                                    normal release (resources/app.asar and
 *                                    resources/app.asar.unpacked/**)
 *
 * The updater hashes the installed payload, diffs it against the
 * manifest, and only takes the delta path when every changed file is
 * inside the delta zip (i.e. the Electron runtime is unchanged) and
 * every removed file is on the deletion allowlist (pruned locales,
 * stale unpacked files). Anything else falls back to the full Setup
 * download. Downloaded files are SHA-256 verified against the
 * manifest before they are staged, and the manifest/delta assets
 * themselves are verified against the release SHA256SUMS first
 * (handled by the caller via updater.downloadUpdate).
 *
 * Node built-ins only; safe to require/test on Linux.
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { sha256File, normalizeSha256 } = require('./checksum');

// Files the delta zip is allowed to carry / replace. App code only —
// never the Electron runtime (exe/dll/pak), which forces a full update.
function isDeltaPath(relPath) {
  const p = normalizeRelPath(relPath);
  if (!p) return false;
  return p === 'resources/app.asar' ||
    p.startsWith('resources/app.asar.unpacked/');
}

// Installed files that may be deleted by a delta update when the new
// manifest no longer lists them (locale pruning, stale unpacked
// files). Anything else disappearing forces a full update.
function isDeletablePath(relPath) {
  const p = normalizeRelPath(relPath);
  if (!p) return false;
  if (p.startsWith('resources/app.asar.unpacked/')) return true;
  if (/^locales\/[^/]+\.pak$/i.test(p) && !/^locales\/en(-US)?\.pak$/i.test(p)) return true;
  return false;
}

/** Normalise a payload-relative path, or null when unsafe/invalid. */
function normalizeRelPath(relPath) {
  if (!relPath || typeof relPath !== 'string') return null;
  const p = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!p || p.startsWith('/') || /^[a-zA-Z]:/.test(p)) return null;
  const parts = p.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return null;
  return parts.join('/');
}

/**
 * Validate a parsed manifest. Returns {version, files:[{path,size,
 * sha256}]} with normalised paths, or throws on anything malformed.
 */
function parseManifest(data) {
  const obj = typeof data === 'string' ? JSON.parse(data) : data;
  if (!obj || typeof obj !== 'object' || !Array.isArray(obj.files)) {
    throw new Error('Update manifest is malformed.');
  }
  const seen = new Set();
  const files = [];
  for (const entry of obj.files) {
    const rel = entry && normalizeRelPath(entry.path);
    const sha = entry && normalizeSha256(entry.sha256);
    const size = entry && Number(entry.size);
    if (!rel || !sha || !Number.isFinite(size) || size < 0) {
      throw new Error('Update manifest contains an invalid file entry.');
    }
    if (seen.has(rel)) throw new Error('Update manifest lists a file twice: ' + rel);
    seen.add(rel);
    files.push({ path: rel, size, sha256: sha });
  }
  if (!files.some((f) => f.path === 'resources/app.asar')) {
    throw new Error('Update manifest does not contain the app payload.');
  }
  return { version: String(obj.version || ''), files };
}

/**
 * Plan a delta update.
 * @param {object} manifest parsed manifest (see parseManifest)
 * @param {Map<string,string>} installedHashes relPath -> sha256 of the
 *   installed payload (missing file = absent from the map)
 * @returns {{eligible:boolean, reason:string|null,
 *   changed:Array, deletions:string[], downloadBytes:number}}
 */
function planDelta(manifest, installedHashes) {
  const changed = [];
  for (const file of manifest.files) {
    const installed = installedHashes.get(file.path);
    if (installed !== file.sha256) changed.push(file);
  }
  const manifestPaths = new Set(manifest.files.map((f) => f.path));
  const deletions = [];
  for (const rel of installedHashes.keys()) {
    if (!manifestPaths.has(rel)) deletions.push(rel);
  }

  const runtimeChanged = changed.filter((f) => !isDeltaPath(f.path));
  if (runtimeChanged.length) {
    return {
      eligible: false,
      reason: 'runtime files changed (' + runtimeChanged[0].path + ')',
      changed, deletions, downloadBytes: 0
    };
  }
  const unsafeDeletions = deletions.filter((rel) => !isDeletablePath(rel));
  if (unsafeDeletions.length) {
    return {
      eligible: false,
      reason: 'files were removed outside the delta allowlist (' + unsafeDeletions[0] + ')',
      changed, deletions, downloadBytes: 0
    };
  }
  return {
    eligible: true,
    reason: null,
    changed,
    deletions,
    downloadBytes: changed.reduce((sum, f) => sum + f.size, 0)
  };
}

/** Hash every manifest file that exists under installDir. */
async function hashInstalledFiles(installDir, manifest) {
  const hashes = new Map();
  for (const file of manifest.files) {
    const abs = path.join(installDir, ...file.path.split('/'));
    try {
      const stat = await fs.promises.stat(abs);
      if (!stat.isFile()) continue;
      hashes.set(file.path, await sha256File(abs));
    } catch { /* missing file: treated as changed */ }
  }
  // Also note allowlist-deletable files present on disk but absent
  // from the manifest (e.g. locales pruned in the new version), so
  // the plan can schedule their removal.
  const manifestPaths = new Set(manifest.files.map((f) => f.path));
  for (const sub of ['locales', 'resources/app.asar.unpacked']) {
    const absSub = path.join(installDir, ...sub.split('/'));
    const found = await listFilesRecursive(absSub, sub).catch(() => []);
    for (const rel of found) {
      if (!manifestPaths.has(rel) && isDeletablePath(rel) && !hashes.has(rel)) {
        hashes.set(rel, 'present');
      }
    }
  }
  return hashes;
}

async function listFilesRecursive(absDir, relBase) {
  const out = [];
  const entries = await fs.promises.readdir(absDir, { withFileTypes: true });
  for (const entry of entries) {
    const rel = relBase + '/' + entry.name;
    if (entry.isDirectory()) {
      out.push(...await listFilesRecursive(path.join(absDir, entry.name), rel));
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out;
}

// ---- minimal zip reader (store + deflate), enough for delta.zip ----

function readZipEntries(buffer) {
  // Find End Of Central Directory.
  let eocd = -1;
  const minPos = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= minPos; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd === -1) throw new Error('Delta download is not a valid zip file.');
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const entries = [];
  for (let n = 0; n < count; n++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error('Delta download zip directory is corrupt.');
    }
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLen);
    entries.push({ name, method, compressedSize, localOffset });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function extractZipEntry(buffer, entry) {
  const offset = entry.localOffset;
  if (buffer.readUInt32LE(offset) !== 0x04034b50) {
    throw new Error('Delta download zip entry is corrupt: ' + entry.name);
  }
  const nameLen = buffer.readUInt16LE(offset + 26);
  const extraLen = buffer.readUInt16LE(offset + 28);
  const dataStart = offset + 30 + nameLen + extraLen;
  const compressed = buffer.subarray(dataStart, dataStart + entry.compressedSize);
  if (entry.method === 0) return Buffer.from(compressed);
  if (entry.method === 8) return zlib.inflateRawSync(compressed);
  throw new Error('Unsupported zip compression in delta download: ' + entry.name);
}

/**
 * Extract the planned changed files from a downloaded delta zip into
 * stageDir, verifying each file's SHA-256 against the manifest.
 * Throws (leaving stageDir for the caller to clean) on any mismatch,
 * missing entry, or unexpected entry outside the delta allowlist.
 */
async function stageDeltaFiles(deltaZipPath, plan, stageDir) {
  const buffer = await fs.promises.readFile(deltaZipPath);
  const entries = readZipEntries(buffer);
  const byName = new Map();
  for (const entry of entries) {
    const rel = normalizeRelPath(entry.name);
    if (!rel) continue; // directory entries
    if (!isDeltaPath(rel)) {
      throw new Error('Delta download contains an unexpected file: ' + entry.name);
    }
    byName.set(rel, entry);
  }
  await fs.promises.rm(stageDir, { recursive: true, force: true });
  await fs.promises.mkdir(stageDir, { recursive: true });
  for (const file of plan.changed) {
    const entry = byName.get(file.path);
    if (!entry) {
      throw new Error('Delta download is missing ' + file.path + '; falling back is required.');
    }
    const data = extractZipEntry(buffer, entry);
    const dest = path.join(stageDir, ...file.path.split('/'));
    await fs.promises.mkdir(path.dirname(dest), { recursive: true });
    await fs.promises.writeFile(dest, data);
    const actual = await sha256File(dest);
    if (actual !== file.sha256 || data.length !== file.size) {
      throw new Error('Delta file ' + file.path + ' failed SHA-256 verification.');
    }
  }
  return stageDir;
}

module.exports = {
  isDeltaPath,
  isDeletablePath,
  normalizeRelPath,
  parseManifest,
  planDelta,
  hashInstalledFiles,
  readZipEntries,
  extractZipEntry,
  stageDeltaFiles
};

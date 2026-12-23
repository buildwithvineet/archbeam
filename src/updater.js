'use strict';

/**
 * Archbeam self-update checks against GitHub releases.
 *
 * checkForUpdate() looks at the latest release of the Archbeam repo
 * and reports whether it is newer than the running version, along
 * with the installer asset to download (Archbeam-Setup-<version>.exe
 * preferred, portable Archbeam.exe as fallback). downloadUpdate() fetches
 * that asset (following redirects, with progress) via a .download
 * temp file renamed into place, so a half-finished download never
 * looks like a complete installer. Downloads are SHA-256 verified
 * against the release's SHA256SUMS.txt (or the GitHub asset digest)
 * before they are offered to run; a mismatch is deleted and refused.
 *
 * Node built-ins only.
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const {
  normalizeSha256,
  parseSha256Sums,
  findChecksum,
  verifyFile
} = require('./checksum');

const USER_AGENT = 'Archbeam';
const GITHUB_API = 'https://api' + '.github.com';

/**
 * Compare semver-ish versions (leading "v" tolerated, prerelease
 * suffixes handled: 1.1.0 > 1.1.0-beta). Returns -1 | 0 | 1.
 */
function compareSemver(a, b) {
  const parse = (v) => {
    const cleaned = String(v == null ? '' : v).trim().replace(/^v/i, '');
    const [core, ...preParts] = cleaned.split('-');
    return {
      core: core.split('.').map((n) => {
        const num = parseInt(n, 10);
        return Number.isNaN(num) ? 0 : num;
      }),
      pre: preParts.length ? preParts.join('-').split('.') : null
    };
  };
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.core.length, pb.core.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa.core[i] || 0) - (pb.core[i] || 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  // Same core: a release outranks a prerelease.
  if (!pa.pre && !pb.pre) return 0;
  if (!pa.pre) return 1;
  if (!pb.pre) return -1;
  const preLen = Math.max(pa.pre.length, pb.pre.length);
  for (let i = 0; i < preLen; i++) {
    const xa = pa.pre[i];
    const xb = pb.pre[i];
    if (xa === undefined) return -1;
    if (xb === undefined) return 1;
    const na = /^\d+$/.test(xa) ? parseInt(xa, 10) : null;
    const nb = /^\d+$/.test(xb) ? parseInt(xb, 10) : null;
    if (na !== null && nb !== null) {
      if (na !== nb) return na < nb ? -1 : 1;
    } else if (xa !== xb) {
      return xa < xb ? -1 : 1;
    }
  }
  return 0;
}

function httpsGetJson(url, redirectsLeft) {
  if (redirectsLeft === undefined) redirectsLeft = 5;
  return new Promise((resolve, reject) => {
    let parsed;
    try { parsed = new URL(url); } catch {
      reject(new Error('Invalid URL: ' + url));
      return;
    }
    const client = parsed.protocol === 'http:' ? http : https;
    const req = client.get(
      parsed,
      {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/vnd.github+json' },
        timeout: 15000
      },
      (res) => {
        // GitHub answers 301 when a repo is renamed/transferred
        // (Location: /repositories/<id>/...); follow it.
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            reject(new Error('Too many redirects checking for Archbeam updates'));
            return;
          }
          resolve(httpsGetJson(new URL(res.headers.location, parsed).toString(), redirectsLeft - 1));
          return;
        }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          if (res.statusCode !== 200) {
            reject(new Error(
              'GitHub API request failed (HTTP ' + res.statusCode +
              ') checking for Archbeam updates'
            ));
            return;
          }
          try {
            resolve(JSON.parse(body));
          } catch {
            reject(new Error('Could not parse GitHub API response checking for Archbeam updates'));
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('Timed out checking for Archbeam updates')));
    req.on('error', (err) =>
      reject(new Error('Could not check for Archbeam updates: ' + err.message)));
  });
}

/** GET a text file (e.g. SHA256SUMS.txt), following redirects. */
function httpsGetText(url, redirectsLeft) {
  if (redirectsLeft === undefined) redirectsLeft = 5;
  return new Promise((resolve, reject) => {
    let parsed;
    try { parsed = new URL(url); } catch {
      reject(new Error('Invalid URL: ' + url));
      return;
    }
    const client = parsed.protocol === 'http:' ? http : https;
    const req = client.get(
      parsed,
      { headers: { 'User-Agent': USER_AGENT }, timeout: 30000 },
      (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            reject(new Error('Too many redirects fetching checksums'));
            return;
          }
          resolve(httpsGetText(new URL(res.headers.location, parsed).toString(), redirectsLeft - 1));
          return;
        }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          if (res.statusCode !== 200) {
            reject(new Error('Could not fetch checksums (HTTP ' + res.statusCode + ')'));
            return;
          }
          resolve(body);
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('Timed out fetching checksums')));
    req.on('error', (err) => reject(new Error('Could not fetch checksums: ' + err.message)));
  });
}

/**
 * Resolve the expected SHA-256 for an asset: explicit digest first,
 * then the release's SHA256SUMS.txt. Returns null when neither source
 * has a checksum for the asset.
 */
async function resolveExpectedSha256(options) {
  const opts = options || {};
  const direct = normalizeSha256(opts.expectedSha256);
  if (direct) return direct;
  if (opts.checksumsUrl && opts.assetName) {
    const text = await httpsGetText(opts.checksumsUrl);
    return findChecksum(parseSha256Sums(text), opts.assetName);
  }
  return null;
}

/**
 * Verify an already-downloaded update file against the official
 * release checksum. Used by Settings → Updates → Verify download and
 * re-checked before the update is opened.
 * @returns {Promise<{ok:boolean, actual:string, expected:string|null,
 *   found:boolean}>}
 */
async function verifyDownloadedUpdate(filePath, options) {
  const expected = await resolveExpectedSha256(options);
  const result = await verifyFile(filePath, expected);
  return { ...result, found: Boolean(expected) };
}

/**
 * Pick the asset an update should download: the installer
 * (Archbeam-Setup-<version>.exe) when the release has one, else the
 * portable Archbeam.exe, else any .exe.
 */
function pickUpdateAsset(assets) {
  const list = Array.isArray(assets) ? assets : [];
  return (
    list.find((a) => a && /^Archbeam-Setup-.*\.exe$/i.test(a.name || '')) ||
    list.find((a) => a && a.name === 'Archbeam.exe') ||
    list.find((a) => a && /\.exe$/i.test(a.name || '')) ||
    null
  );
}

/**
 * @param {string} currentVersion e.g. "1.0.0"
 * @param {string} [repo] "owner/name"
 * @returns {Promise<{currentVersion:string, latestVersion:string,
 *   updateAvailable:boolean, releaseName:string, notes:string,
 *   releaseUrl:string,
 *   asset:{name:string,url:string,size:number,digest:string|null}|null,
 *   checksums:{name:string,url:string}|null}>}
 */
async function checkForUpdate(currentVersion, repo) {
  const slug = repo || 'buildwithvineet/archbeam';
  const release = await httpsGetJson(
    GITHUB_API + '/repos/' + slug + '/releases/latest'
  );
  const latestVersion = String(release.tag_name || '').replace(/^v/i, '') || null;
  if (!latestVersion) {
    throw new Error('GitHub API response did not include a Archbeam version');
  }

  const assets = Array.isArray(release.assets) ? release.assets : [];
  const chosen = pickUpdateAsset(assets);
  const sumsAsset = assets.find((a) => a && a.name === 'SHA256SUMS.txt') || null;
  const manifestAsset = assets.find((a) => a && /^Archbeam-.*-manifest\.json$/i.test(a.name || '')) || null;
  const deltaAsset = assets.find((a) => a && /^Archbeam-.*-delta\.zip$/i.test(a.name || '')) || null;
  const describe = (a) => a ? {
    name: a.name, url: a.browser_download_url,
    size: a.size || null, digest: normalizeSha256(a.digest)
  } : null;

  return {
    currentVersion,
    latestVersion,
    updateAvailable: compareSemver(latestVersion, currentVersion) > 0,
    releaseName: release.name || release.tag_name || '',
    notes: release.body || '',
    releaseUrl: release.html_url || '',
    asset: chosen
      ? {
          name: chosen.name,
          url: chosen.browser_download_url,
          size: chosen.size || null,
          digest: normalizeSha256(chosen.digest)
        }
      : null,
    checksums: sumsAsset
      ? { name: sumsAsset.name, url: sumsAsset.browser_download_url }
      : null,
    manifest: describe(manifestAsset),
    delta: describe(deltaAsset)
  };
}

/**
 * Download an update asset to destPath (via destPath + '.download',
 * renamed into place on success), following redirects and reporting
 * {downloadedBytes, totalBytes, percent} progress.
 *
 * When options carry a checksum source ({expectedSha256} and/or
 * {checksumsUrl, assetName}) the download is SHA-256 verified before
 * it is renamed into place; a mismatch (or a missing published
 * checksum) deletes the file and throws — an unverified update is
 * never offered to run.
 *
 * @returns {Promise<{path: string, size: number, sha256: string|null,
 *   verified: boolean}>}
 */
async function downloadUpdate(assetUrl, destPath, onProgress, options) {
  await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
  const tempPath = destPath + '.download';
  try {
    const { size } = await downloadToFile(assetUrl, tempPath, onProgress, 5);
    let sha256 = null;
    let verified = false;
    if (options && (options.expectedSha256 || options.checksumsUrl)) {
      const expected = await resolveExpectedSha256(options);
      if (!expected) {
        throw new Error(
          'No published SHA-256 checksum was found for ' +
          (options.assetName || 'the update') +
          ' in the official release, so the download was refused.'
        );
      }
      const result = await verifyFile(tempPath, expected);
      sha256 = result.actual;
      if (!result.ok) {
        throw new Error(
          'Downloaded update failed SHA-256 verification (expected ' +
          expected + ', got ' + result.actual + '). The file was deleted; ' +
          'please download it again.'
        );
      }
      verified = true;
    }
    await fs.promises.rename(tempPath, destPath);
    return { path: destPath, size, sha256, verified };
  } catch (err) {
    await fs.promises.unlink(tempPath).catch(() => {});
    throw err;
  }
}

function downloadToFile(url, destPath, onProgress, redirectsLeft) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      reject(new Error('Invalid download URL: ' + url));
      return;
    }
    const client = parsed.protocol === 'http:' ? http : https;
    const req = client.get(
      parsed,
      { headers: { 'User-Agent': USER_AGENT }, timeout: 120000 },
      (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            reject(new Error('Too many redirects downloading the update'));
            return;
          }
          const next = new URL(res.headers.location, parsed).toString();
          resolve(downloadToFile(next, destPath, onProgress, redirectsLeft - 1));
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error('Download failed (HTTP ' + res.statusCode + ') from ' + parsed.host));
          return;
        }
        const totalBytes = parseInt(res.headers['content-length'] || '', 10) || null;
        let downloadedBytes = 0;
        const out = fs.createWriteStream(destPath);
        const report = () => {
          if (typeof onProgress !== 'function') return;
          try {
            onProgress({
              downloadedBytes,
              totalBytes,
              percent: totalBytes
                ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
                : null
            });
          } catch { /* progress must never break the download */ }
        };
        const fail = (err) => {
          out.destroy();
          fs.unlink(destPath, () => reject(err));
        };
        res.on('data', (chunk) => {
          downloadedBytes += chunk.length;
          report();
        });
        res.on('error', fail);
        out.on('error', fail);
        out.on('finish', () => {
          report();
          resolve({ size: downloadedBytes });
        });
        res.pipe(out);
      }
    );
    req.on('timeout', () => req.destroy(new Error('Download timed out')));
    req.on('error', (err) => {
      fs.unlink(destPath, () => reject(new Error('Download failed: ' + err.message)));
    });
  });
}

module.exports = {
  httpsGetJson,
  compareSemver,
  pickUpdateAsset,
  checkForUpdate,
  downloadUpdate,
  verifyDownloadedUpdate,
  resolveExpectedSha256
};

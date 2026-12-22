'use strict';

/**
 * Portway self-update checks against GitHub releases.
 *
 * checkForUpdate() looks at the latest release of the Portway repo
 * and reports whether it is newer than the running version, along
 * with the installer asset to download (Portway-Setup-<version>.exe
 * preferred, portable Portway.exe as fallback). downloadUpdate() fetches
 * that asset (following redirects, with progress) via a .download
 * temp file renamed into place, so a half-finished download never
 * looks like a complete installer.
 *
 * Node built-ins only.
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');

const USER_AGENT = 'Portway';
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

function httpsGetJson(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/vnd.github+json' },
        timeout: 15000
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          if (res.statusCode !== 200) {
            reject(new Error(
              'GitHub API request failed (HTTP ' + res.statusCode +
              ') checking for Portway updates'
            ));
            return;
          }
          try {
            resolve(JSON.parse(body));
          } catch {
            reject(new Error('Could not parse GitHub API response checking for Portway updates'));
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('Timed out checking for Portway updates')));
    req.on('error', (err) =>
      reject(new Error('Could not check for Portway updates: ' + err.message)));
  });
}

/**
 * Pick the asset an update should download: the installer
 * (Portway-Setup-<version>.exe) when the release has one, else the
 * portable Portway.exe, else any .exe.
 */
function pickUpdateAsset(assets) {
  const list = Array.isArray(assets) ? assets : [];
  return (
    list.find((a) => a && /^Portway-Setup-.*\.exe$/i.test(a.name || '')) ||
    list.find((a) => a && a.name === 'Portway.exe') ||
    list.find((a) => a && /\.exe$/i.test(a.name || '')) ||
    null
  );
}

/**
 * @param {string} currentVersion e.g. "1.0.0"
 * @param {string} [repo] "owner/name"
 * @returns {Promise<{currentVersion:string, latestVersion:string,
 *   updateAvailable:boolean, releaseName:string, notes:string,
 *   releaseUrl:string, asset:{name:string,url:string,size:number}|null}>}
 */
async function checkForUpdate(currentVersion, repo) {
  const slug = repo || 'buildwithvineet/portway';
  const release = await httpsGetJson(
    GITHUB_API + '/repos/' + slug + '/releases/latest'
  );
  const latestVersion = String(release.tag_name || '').replace(/^v/i, '') || null;
  if (!latestVersion) {
    throw new Error('GitHub API response did not include a Portway version');
  }

  const assets = Array.isArray(release.assets) ? release.assets : [];
  const chosen = pickUpdateAsset(assets);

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
          size: chosen.size || null
        }
      : null
  };
}

/**
 * Download an update asset to destPath (via destPath + '.download',
 * renamed into place on success), following redirects and reporting
 * {downloadedBytes, totalBytes, percent} progress.
 *
 * @returns {Promise<{path: string, size: number}>}
 */
async function downloadUpdate(assetUrl, destPath, onProgress) {
  await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
  const tempPath = destPath + '.download';
  try {
    const { size } = await downloadToFile(assetUrl, tempPath, onProgress, 5);
    await fs.promises.rename(tempPath, destPath);
    return { path: destPath, size };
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
  compareSemver,
  pickUpdateAsset,
  checkForUpdate,
  downloadUpdate
};

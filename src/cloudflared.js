'use strict';

/**
 * cloudflared binary management for Archbeam: resolve which binary to
 * use (managed copy in <userData>/bin first), report its version,
 * check GitHub for a newer release, and install/update the managed
 * copy safely (download to temp, SHA-256 verify against the official
 * release checksum, run-verify, .bak rollback). A download whose
 * checksum does not match the published one is deleted and refused.
 * Node built-ins only; safe to require/test on Linux.
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const { execFile, spawnSync } = require('child_process');
const { normalizeSha256, parseSha256Sums, findChecksum, verifyFile } = require('./checksum');

const ASSET_NAME = 'cloudflared-windows-amd64.exe';

const USER_AGENT = 'Archbeam';
const LATEST_RELEASE_API =
  'https://api' + '.github.com/repos/cloudflare/cloudflared/releases/latest';
const DOWNLOAD_URL =
  'https://github' +
  '.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe';
const RELEASES_PAGE =
  'https://github' + '.com/cloudflare/cloudflared/releases/latest';

function managedBinPath(userDataDir) {
  return path.join(userDataDir, 'bin', 'cloudflared.exe');
}

function pathLookup() {
  const cmd = process.platform === 'win32' ? 'where' : 'which';
  try {
    const res = spawnSync(cmd, ['cloudflared'], {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true
    });
    if (res.status !== 0 || !res.stdout) return null;
    const first = res.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
    return first || null;
  } catch {
    return null;
  }
}

/**
 * Find a usable cloudflared: managed copy, Program Files (x86),
 * Program Files, %LOCALAPPDATA%\cloudflared, then PATH.
 * @returns {{path: string|null, managed: boolean, found: boolean}}
 */
function resolveCloudflaredBin(userDataDir) {
  if (userDataDir) {
    const managed = managedBinPath(userDataDir);
    if (fs.existsSync(managed)) {
      return { path: managed, managed: true, found: true };
    }
  }
  const candidates = [
    'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
    'C:\\Program Files\\cloudflared\\cloudflared.exe'
  ];
  if (process.env.LOCALAPPDATA) {
    candidates.push(process.env.LOCALAPPDATA + '\\cloudflared\\cloudflared.exe');
  }
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return { path: candidate, managed: false, found: true };
    }
  }
  const onPath = pathLookup();
  if (onPath) return { path: onPath, managed: false, found: true };
  return { path: null, managed: false, found: false };
}

/** "cloudflared version 2025.11.1 (built ...)" -> "2025.11.1" | null */
function parseVersion(text) {
  if (!text) return null;
  const match = String(text).match(/(\d+\.\d+\.\d+(?:\.\d+)?)/);
  return match ? match[1] : null;
}

/** Compare dotted numeric versions (leading "v" tolerated). -1|0|1 */
function compareVersions(a, b) {
  const parts = (v) =>
    String(v == null ? '' : v)
      .trim()
      .replace(/^v/i, '')
      .split('.')
      .map((n) => {
        const num = parseInt(n, 10);
        return Number.isNaN(num) ? 0 : num;
      });
  const pa = parts(a);
  const pb = parts(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}

function runVersion(bin) {
  return new Promise((resolve) => {
    execFile(
      bin,
      ['--version'],
      { timeout: 5000, windowsHide: true, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          resolve({ ok: false, version: null });
          return;
        }
        const version = parseVersion((stdout || '') + '\n' + (stderr || ''));
        resolve({ ok: Boolean(version), version });
      }
    );
  });
}

/** Current status; never throws. */
async function getStatus(userDataDir) {
  try {
    const resolved = resolveCloudflaredBin(userDataDir);
    if (!resolved.found) {
      return { installed: false, version: null, path: null, managed: false };
    }
    const { version } = await runVersion(resolved.path);
    return {
      installed: true,
      version: version || null,
      path: resolved.path,
      managed: resolved.managed
    };
  } catch {
    return { installed: false, version: null, path: null, managed: false };
  }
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
            reject(new Error('Too many redirects checking for cloudflared updates'));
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
              ') checking for cloudflared updates'
            ));
            return;
          }
          try {
            resolve(JSON.parse(body));
          } catch {
            reject(new Error('Could not parse GitHub API response checking for cloudflared updates'));
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('Timed out checking for cloudflared updates')));
    req.on('error', (err) =>
      reject(new Error('Could not check for cloudflared updates: ' + err.message)));
  });
}

/**
 * @returns {Promise<{latestVersion: string, updateAvailable: boolean, releaseUrl: string}>}
 */
async function checkLatest(currentVersion) {
  const release = await httpsGetJson(LATEST_RELEASE_API);
  const latestVersion = String(release.tag_name || '').replace(/^v/i, '') || null;
  if (!latestVersion) {
    throw new Error('GitHub API response did not include a cloudflared version');
  }
  return {
    latestVersion,
    updateAvailable: currentVersion
      ? compareVersions(latestVersion, currentVersion) > 0
      : true,
    releaseUrl: release.html_url || RELEASES_PAGE
  };
}

/**
 * Pick the Windows amd64 asset from a cloudflared release object and
 * resolve its expected SHA-256: the GitHub API asset digest first
 * (strongest, computed by GitHub), then the "SHA256 Checksums" list
 * Cloudflare publishes in the release notes.
 * @returns {{name:string, url:string, size:number|null,
 *   expectedSha256:string|null}|null}
 */
function pickCloudflaredAsset(release) {
  const assets = release && Array.isArray(release.assets) ? release.assets : [];
  const asset = assets.find((a) => a && a.name === ASSET_NAME);
  if (!asset || !asset.browser_download_url) return null;
  let expectedSha256 = normalizeSha256(asset.digest);
  if (!expectedSha256 && release.body) {
    expectedSha256 = findChecksum(parseSha256Sums(release.body), ASSET_NAME);
  }
  return {
    name: asset.name,
    url: asset.browser_download_url,
    size: asset.size || null,
    expectedSha256
  };
}

/** Download url to destPath following redirects, with progress. */
function downloadToFile(url, destPath, onProgress, redirectsLeft) {
  if (redirectsLeft === undefined) redirectsLeft = 5;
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
      { headers: { 'User-Agent': USER_AGENT }, timeout: 60000 },
      (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            reject(new Error('Too many redirects downloading cloudflared'));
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

/**
 * Install/update the managed cloudflared from the official latest
 * release asset. The download's SHA-256 must match the checksum
 * published with the official release (GitHub asset digest, falling
 * back to the release-notes checksum list) or it is deleted and
 * refused — nothing unverified is ever executed. Then verifies the
 * download runs before swapping it in (existing install untouched on
 * any failure), backs the old copy up to .bak during the swap,
 * re-verifies, restores on failure.
 *
 * @param {string} userDataDir
 * @param {Function} [onProgress] ({downloadedBytes,totalBytes,percent})
 * @param {object} [options] {verify=false to skip the run check,
 *   downloadUrl + expectedSha256 overrides for tests}
 * @returns {Promise<{version: string|null, path: string, sha256: string|null}>}
 */
async function installOrUpdate(userDataDir, onProgress, options) {
  if (!userDataDir) throw new Error('installOrUpdate requires a userDataDir');
  options = options || {};
  const verify = options.verify !== false;
  let url = options.downloadUrl || null;
  let expectedSha256 = normalizeSha256(options.expectedSha256);
  if (!url) {
    // Resolve the exact asset + its published checksum from the
    // official release first, so what we download is what we verify.
    const release = await httpsGetJson(LATEST_RELEASE_API);
    const asset = pickCloudflaredAsset(release);
    if (!asset) {
      throw new Error(
        'The latest cloudflared release does not include ' + ASSET_NAME +
        '; install cloudflared manually (winget install --id Cloudflare.cloudflared).'
      );
    }
    if (!asset.expectedSha256) {
      throw new Error(
        'Could not find a published SHA-256 checksum for ' + ASSET_NAME +
        ' in the official cloudflared release, so Archbeam will not download it. ' +
        'Install cloudflared manually (winget install --id Cloudflare.cloudflared).'
      );
    }
    url = asset.url;
    expectedSha256 = asset.expectedSha256;
  }
  const dest = managedBinPath(userDataDir);
  const downloadPath = dest + '.download';
  const backupPath = dest + '.bak';

  await fs.promises.mkdir(path.dirname(dest), { recursive: true });
  await downloadToFile(url, downloadPath, onProgress);

  let sha256 = null;
  if (expectedSha256) {
    const result = await verifyFile(downloadPath, expectedSha256);
    sha256 = result.actual;
    if (!result.ok) {
      await fs.promises.unlink(downloadPath).catch(() => {});
      throw new Error(
        'Downloaded cloudflared failed SHA-256 verification (expected ' +
        expectedSha256 + ', got ' + result.actual + '). The file was deleted ' +
        'and nothing was installed. Please try again.'
      );
    }
  }

  let version = null;
  if (verify) {
    const check = await runVersion(downloadPath);
    if (!check.ok) {
      await fs.promises.unlink(downloadPath).catch(() => {});
      throw new Error(
        'Downloaded cloudflared failed verification (could not run --version); existing install left untouched'
      );
    }
    version = check.version;
  }

  const hadExisting = fs.existsSync(dest);
  try {
    if (hadExisting) {
      await fs.promises.unlink(backupPath).catch(() => {});
      await fs.promises.rename(dest, backupPath);
    }
    await fs.promises.rename(downloadPath, dest);
    if (verify) {
      const check = await runVersion(dest);
      if (!check.ok) {
        throw new Error('Installed cloudflared failed verification (could not run --version)');
      }
      version = check.version;
    }
  } catch (err) {
    await fs.promises.unlink(dest).catch(() => {});
    await fs.promises.unlink(downloadPath).catch(() => {});
    if (hadExisting && fs.existsSync(backupPath)) {
      await fs.promises.rename(backupPath, dest).catch(() => {});
    }
    throw err;
  }

  await fs.promises.unlink(backupPath).catch(() => {});
  return { version, path: dest, sha256 };
}

module.exports = {
  ASSET_NAME,
  pickCloudflaredAsset,
  managedBinPath,
  resolveCloudflaredBin,
  parseVersion,
  compareVersions,
  getStatus,
  checkLatest,
  installOrUpdate
};

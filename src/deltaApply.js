'use strict';

/**
 * Delta-update apply helper.
 *
 * The running app stages verified replacement files, copies this file
 * out of the install folder (into userData), and spawns it with
 * ELECTRON_RUN_AS_NODE=1 before quitting. This helper then:
 *   1. waits for the app process to exit (files unlocked),
 *   2. backs up every file it is about to replace/delete,
 *   3. copies the staged files into the install folder,
 *   4. verifies each copied file's SHA-256 against the manifest,
 *   5. on any failure restores the backup (old version keeps working),
 *   6. writes update-result.json and relaunches Archbeam either way.
 *
 * Config JSON: {installDir, stageDir, backupDir, resultPath,
 *   relaunchExe, waitPid, version,
 *   files: [{path, sha256}], deletions: [path]}
 *
 * Node built-ins only; the pure apply logic is unit-tested on Linux.
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { sha256File } = require('./checksum');
const { normalizeRelPath, isDeltaPath, isDeletablePath } = require('./deltaUpdate');

function absJoin(base, rel) {
  return path.join(base, ...rel.split('/'));
}

async function copyFileEnsuringDir(src, dest) {
  await fs.promises.mkdir(path.dirname(dest), { recursive: true });
  await fs.promises.copyFile(src, dest);
}

/**
 * Apply staged delta files with backup/rollback.
 * @returns {Promise<{ok:boolean, error:string|null}>}
 */
async function applyDelta(config) {
  const installDir = config.installDir;
  const stageDir = config.stageDir;
  const backupDir = config.backupDir;
  const files = (config.files || []).map((f) => ({
    path: normalizeRelPath(f.path),
    sha256: f.sha256
  }));
  const deletions = (config.deletions || []).map(normalizeRelPath).filter(Boolean);

  for (const file of files) {
    if (!file.path || !isDeltaPath(file.path)) {
      return { ok: false, error: 'Refusing to replace non-delta file: ' + file.path };
    }
  }
  for (const rel of deletions) {
    if (!isDeletablePath(rel)) {
      return { ok: false, error: 'Refusing to delete non-allowlisted file: ' + rel };
    }
  }

  const backedUp = []; // {rel, existed}
  try {
    await fs.promises.rm(backupDir, { recursive: true, force: true });
    await fs.promises.mkdir(backupDir, { recursive: true });

    // Back up everything we will touch before touching it.
    for (const rel of [...files.map((f) => f.path), ...deletions]) {
      const target = absJoin(installDir, rel);
      const existed = fs.existsSync(target);
      backedUp.push({ rel, existed });
      if (existed) await copyFileEnsuringDir(target, absJoin(backupDir, rel));
    }

    for (const file of files) {
      const staged = absJoin(stageDir, file.path);
      const target = absJoin(installDir, file.path);
      await copyFileEnsuringDir(staged, target);
      const actual = await sha256File(target);
      if (actual !== file.sha256) {
        throw new Error('Updated file failed verification: ' + file.path);
      }
    }
    for (const rel of deletions) {
      await fs.promises.rm(absJoin(installDir, rel), { force: true });
    }
    return { ok: true, error: null };
  } catch (err) {
    // Roll back to the previous version.
    try {
      for (const { rel, existed } of backedUp) {
        const target = absJoin(installDir, rel);
        if (existed) {
          await copyFileEnsuringDir(absJoin(backupDir, rel), target);
        } else {
          await fs.promises.rm(target, { force: true });
        }
      }
    } catch { /* best effort; result still reports the failure */ }
    return { ok: false, error: String((err && err.message) || err) };
  }
}

function waitForPidExit(pid, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 30000);
  return new Promise((resolve) => {
    const check = () => {
      let alive = false;
      try { process.kill(pid, 0); alive = true; } catch { alive = false; }
      if (!alive || Date.now() > deadline) return resolve(!alive);
      setTimeout(check, 250);
    };
    check();
  });
}

async function runFromConfigFile(configPath) {
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  let result = { ok: false, error: 'unknown', version: config.version || null, at: Date.now() };
  try {
    if (config.waitPid) await waitForPidExit(config.waitPid, 30000);
    // Small settle delay so Windows releases file handles.
    await new Promise((r) => setTimeout(r, 400));
    const applied = await applyDelta(config);
    result = { ...applied, version: config.version || null, at: Date.now() };
  } catch (err) {
    result = { ok: false, error: String((err && err.message) || err), version: config.version || null, at: Date.now() };
  }
  try {
    fs.mkdirSync(path.dirname(config.resultPath), { recursive: true });
    fs.writeFileSync(config.resultPath, JSON.stringify(result, null, 2), 'utf8');
  } catch { /* relaunch matters more */ }
  try {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(config.relaunchExe, [], {
      detached: true,
      stdio: 'ignore',
      cwd: config.installDir,
      env
    });
    child.unref();
  } catch { /* user can start Archbeam manually */ }
  return result;
}

if (require.main === module) {
  const configPath = process.argv[2];
  if (!configPath) process.exit(2);
  runFromConfigFile(configPath)
    .then((result) => process.exit(result.ok ? 0 : 1))
    .catch(() => process.exit(1));
}

module.exports = { applyDelta, waitForPidExit, runFromConfigFile };

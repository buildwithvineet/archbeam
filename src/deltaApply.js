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

function makeLogger(logPath) {
  return (message) => {
    if (!logPath) return;
    try {
      fs.mkdirSync(path.dirname(logPath), { recursive: true });
      fs.appendFileSync(logPath,
        new Date().toISOString() + ' [helper] ' + message + '\n', 'utf8');
    } catch { /* logging must never break the update */ }
  };
}

async function relaunchWithRetry(config, log) {
  if (!config.relaunchExe) return false;
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      const child = spawn(config.relaunchExe, [], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
        cwd: config.installDir,
        env
      });
      let spawnError = null;
      child.on('error', (err) => { spawnError = err; });
      child.unref();
      // A relaunched app that immediately exits usually lost the
      // single-instance race with the still-shutting-down old app;
      // wait briefly and retry instead of leaving nothing running.
      await new Promise((r) => setTimeout(r, 1500));
      if (spawnError) throw spawnError;
      let alive = false;
      try { process.kill(child.pid, 0); alive = true; } catch { alive = false; }
      log('relaunch attempt ' + attempt + ' pid=' + child.pid + ' alive=' + alive);
      if (alive) return true;
    } catch (err) {
      log('relaunch attempt ' + attempt + ' failed: ' + String((err && err.message) || err));
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return false;
}

async function runFromConfigFile(configPath) {
  let config = {};
  try {
    config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (err) {
    // Without a config we cannot relaunch or report; still leave a
    // trace next to the config so the failure is diagnosable.
    makeLogger(path.join(path.dirname(configPath), '..', 'update.log'))(
      'could not read apply config: ' + String((err && err.message) || err));
    return { ok: false, error: 'bad config', version: null, at: Date.now() };
  }
  const log = makeLogger(config.logPath);
  log('helper started, updating to ' + (config.version || '?') +
    ' installDir=' + config.installDir + ' waitPid=' + config.waitPid);
  // Handshake: the app waits for this marker before quitting, so a
  // helper that never starts leaves the app open with an error
  // instead of a closed app and no update.
  if (config.startedPath) {
    try {
      fs.mkdirSync(path.dirname(config.startedPath), { recursive: true });
      fs.writeFileSync(config.startedPath, String(process.pid), 'utf8');
    } catch (err) {
      log('could not write started marker: ' + String((err && err.message) || err));
    }
  }
  let result = { ok: false, error: 'unknown', version: config.version || null, at: Date.now() };
  try {
    if (config.waitPid) {
      const exited = await waitForPidExit(config.waitPid, 30000);
      log('waited for app exit: exited=' + exited);
    }
    // Small settle delay so Windows releases file handles.
    await new Promise((r) => setTimeout(r, 600));
    const applied = await applyDelta(config);
    result = { ...applied, version: config.version || null, at: Date.now() };
    log('apply finished ok=' + result.ok + (result.error ? ' error=' + result.error : ''));
  } catch (err) {
    result = { ok: false, error: String((err && err.message) || err), version: config.version || null, at: Date.now() };
    log('apply threw: ' + result.error);
  }
  try {
    fs.mkdirSync(path.dirname(config.resultPath), { recursive: true });
    fs.writeFileSync(config.resultPath, JSON.stringify(result, null, 2), 'utf8');
  } catch { /* relaunch matters more */ }
  await relaunchWithRetry(config, log);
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

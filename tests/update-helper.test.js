'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const { runFromConfigFile } = require('../src/deltaApply');

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

test('helper writes started marker, log, result and relaunches', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'archbeam-helper-'));
  const installDir = path.join(root, 'install');
  const stageDir = path.join(root, 'stage');
  fs.mkdirSync(path.join(installDir, 'resources'), { recursive: true });
  fs.mkdirSync(path.join(stageDir, 'resources'), { recursive: true });
  fs.writeFileSync(path.join(installDir, 'resources', 'app.asar'), 'old');
  fs.writeFileSync(path.join(stageDir, 'resources', 'app.asar'), 'new-code');

  // Fake "app" that stays alive briefly so relaunch retry sees it.
  const fakeApp = path.join(root, 'fake-app.js');
  fs.writeFileSync(fakeApp, 'setTimeout(() => {}, 4000);\n');
  const relaunchExe = path.join(root, 'relaunch.sh');
  fs.writeFileSync(relaunchExe,
    '#!/bin/sh\nexec "' + process.execPath + '" "' + fakeApp + '"\n',
    { mode: 0o755 });

  const config = {
    installDir,
    stageDir,
    backupDir: path.join(root, 'backup'),
    resultPath: path.join(root, 'update-result.json'),
    logPath: path.join(root, 'update.log'),
    startedPath: path.join(root, 'helper-started.txt'),
    relaunchExe,
    waitPid: null,
    version: '9.9.9',
    files: [{ path: 'resources/app.asar', sha256: sha('new-code') }],
    deletions: []
  };
  const configPath = path.join(root, 'apply-config.json');
  fs.writeFileSync(configPath, JSON.stringify(config));

  const result = await runFromConfigFile(configPath);
  assert.equal(result.ok, true);
  assert.equal(fs.readFileSync(path.join(installDir, 'resources', 'app.asar'), 'utf8'), 'new-code');
  assert.ok(fs.existsSync(config.startedPath), 'started marker written');
  assert.match(fs.readFileSync(config.logPath, 'utf8'), /helper started/);
  assert.match(fs.readFileSync(config.logPath, 'utf8'), /relaunch attempt 1 .* alive=true/);
  assert.equal(JSON.parse(fs.readFileSync(config.resultPath, 'utf8')).ok, true);
});

test('helper with bad config leaves a log trace instead of dying silently', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'archbeam-helper-bad-'));
  const stage = path.join(root, 'update-stage');
  fs.mkdirSync(stage, { recursive: true });
  const configPath = path.join(stage, 'apply-config.json');
  fs.writeFileSync(configPath, 'not json');
  const result = await runFromConfigFile(configPath);
  assert.equal(result.ok, false);
  assert.match(fs.readFileSync(path.join(root, 'update.log'), 'utf8'), /could not read apply config/);
});

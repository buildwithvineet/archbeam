'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const {
  isDeltaPath, isDeletablePath, parseManifest, planDelta, stageDeltaFiles
} = require('../src/deltaUpdate');
const { applyDelta } = require('../src/deltaApply');
const { buildZip } = require('../scripts/make-delta');

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

function manifestOf(entries) {
  return parseManifest({
    version: '9.9.9',
    files: entries.map(([p, content]) => ({
      path: p, size: Buffer.byteLength(content), sha256: sha(content)
    }))
  });
}

test('delta path allowlists', () => {
  assert.equal(isDeltaPath('resources/app.asar'), true);
  assert.equal(isDeltaPath('resources/app.asar.unpacked/node_modules/x.node'), true);
  assert.equal(isDeltaPath('Archbeam.exe'), false);
  assert.equal(isDeltaPath('resources/app.asar.evil'), false);
  assert.equal(isDeltaPath('../resources/app.asar'), false);
  assert.equal(isDeletablePath('locales/fr.pak'), true);
  assert.equal(isDeletablePath('locales/en-US.pak'), false);
  assert.equal(isDeletablePath('resources/app.asar.unpacked/old.node'), true);
  assert.equal(isDeletablePath('ffmpeg.dll'), false);
});

test('planDelta: code-only change is eligible', () => {
  const manifest = manifestOf([
    ['Archbeam.exe', 'exe-v1'],
    ['resources/app.asar', 'asar-v2'],
    ['locales/en-US.pak', 'en']
  ]);
  const installed = new Map([
    ['Archbeam.exe', sha('exe-v1')],
    ['resources/app.asar', sha('asar-v1')],
    ['locales/en-US.pak', sha('en')],
    ['locales/fr.pak', 'present']
  ]);
  const plan = planDelta(manifest, installed);
  assert.equal(plan.eligible, true);
  assert.deepEqual(plan.changed.map((f) => f.path), ['resources/app.asar']);
  assert.deepEqual(plan.deletions, ['locales/fr.pak']);
  assert.equal(plan.downloadBytes, Buffer.byteLength('asar-v2'));
});

test('planDelta: runtime change falls back to full update', () => {
  const manifest = manifestOf([
    ['Archbeam.exe', 'exe-v2'],
    ['resources/app.asar', 'asar-v2']
  ]);
  const installed = new Map([
    ['Archbeam.exe', sha('exe-v1')],
    ['resources/app.asar', sha('asar-v1')]
  ]);
  const plan = planDelta(manifest, installed);
  assert.equal(plan.eligible, false);
  assert.match(plan.reason, /runtime/);
});

test('planDelta: renamed exe (rebrand) falls back, never errors', () => {
  // Installed payload is from the pre-rebrand app: its exe has the old
  // name, so the new manifest's Archbeam.exe is missing on disk. That
  // is a runtime change -> full Setup fallback, not an exception.
  const manifest = manifestOf([
    ['Archbeam.exe', 'exe-v2'],
    ['resources/app.asar', 'asar-v2'],
    ['locales/en-US.pak', 'en']
  ]);
  const installed = new Map([
    ['resources/app.asar', sha('asar-v1')],
    ['locales/en-US.pak', sha('en')]
  ]);
  const plan = planDelta(manifest, installed);
  assert.equal(plan.eligible, false);
  assert.match(plan.reason, /runtime/);
});

test('planDelta: unsafe deletion falls back', () => {
  const manifest = manifestOf([['resources/app.asar', 'asar-v2']]);
  const installed = new Map([
    ['resources/app.asar', sha('asar-v1')],
    ['ffmpeg.dll', sha('dll')]
  ]);
  assert.equal(planDelta(manifest, installed).eligible, false);
});

test('parseManifest rejects traversal and duplicates', () => {
  assert.throws(() => parseManifest({
    files: [{ path: '../evil', size: 1, sha256: sha('x') }]
  }));
  assert.throws(() => parseManifest({
    files: [
      { path: 'resources/app.asar', size: 1, sha256: sha('x') },
      { path: 'resources/app.asar', size: 1, sha256: sha('x') }
    ]
  }));
});

test('stage + apply delta end to end, with rollback on bad hash', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'archbeam-delta-'));
  const installDir = path.join(root, 'install');
  const stageDir = path.join(root, 'stage');
  const backupDir = path.join(root, 'backup');
  fs.mkdirSync(path.join(installDir, 'resources'), { recursive: true });
  fs.mkdirSync(path.join(installDir, 'locales'), { recursive: true });
  fs.writeFileSync(path.join(installDir, 'resources', 'app.asar'), 'asar-v1');
  fs.writeFileSync(path.join(installDir, 'locales', 'fr.pak'), 'fr');
  fs.writeFileSync(path.join(installDir, 'Archbeam.exe'), 'exe-v1');

  const manifest = manifestOf([
    ['Archbeam.exe', 'exe-v1'],
    ['resources/app.asar', 'asar-v2'],
    ['locales/en-US.pak', 'en']
  ]);
  fs.writeFileSync(path.join(installDir, 'locales', 'en-US.pak'), 'en');
  const installed = new Map([
    ['Archbeam.exe', sha('exe-v1')],
    ['resources/app.asar', sha('asar-v1')],
    ['locales/en-US.pak', sha('en')],
    ['locales/fr.pak', 'present']
  ]);
  const plan = planDelta(manifest, installed);
  assert.equal(plan.eligible, true);

  const zipPath = path.join(root, 'delta.zip');
  fs.writeFileSync(zipPath, buildZip([
    { name: 'resources/app.asar', data: Buffer.from('asar-v2') }
  ]));
  await stageDeltaFiles(zipPath, plan, stageDir);
  assert.equal(
    fs.readFileSync(path.join(stageDir, 'resources', 'app.asar'), 'utf8'), 'asar-v2');

  const applied = await applyDelta({
    installDir, stageDir, backupDir,
    files: plan.changed, deletions: plan.deletions
  });
  assert.equal(applied.ok, true);
  assert.equal(
    fs.readFileSync(path.join(installDir, 'resources', 'app.asar'), 'utf8'), 'asar-v2');
  assert.equal(fs.existsSync(path.join(installDir, 'locales', 'fr.pak')), false);
  assert.equal(fs.readFileSync(path.join(installDir, 'Archbeam.exe'), 'utf8'), 'exe-v1');

  // Rollback: staged content whose hash does not match the manifest
  // must leave the previous version in place.
  fs.writeFileSync(path.join(stageDir, 'resources', 'app.asar'), 'corrupt');
  const failed = await applyDelta({
    installDir, stageDir, backupDir,
    files: [{ path: 'resources/app.asar', sha256: sha('asar-v3') }],
    deletions: []
  });
  assert.equal(failed.ok, false);
  assert.equal(
    fs.readFileSync(path.join(installDir, 'resources', 'app.asar'), 'utf8'), 'asar-v2');

  fs.rmSync(root, { recursive: true, force: true });
});

test('stageDeltaFiles rejects unexpected zip entries', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'archbeam-delta-'));
  const zipPath = path.join(root, 'delta.zip');
  fs.writeFileSync(zipPath, buildZip([
    { name: 'resources/app.asar', data: Buffer.from('asar-v2') },
    { name: 'evil.exe', data: Buffer.from('nope') }
  ]));
  const plan = {
    changed: [{ path: 'resources/app.asar', size: 7, sha256: sha('asar-v2') }]
  };
  await assert.rejects(
    () => stageDeltaFiles(zipPath, plan, path.join(root, 'stage')),
    /unexpected/);
  fs.rmSync(root, { recursive: true, force: true });
});

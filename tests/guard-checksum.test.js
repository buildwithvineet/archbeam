'use strict';

/**
 * v1.1.1 tests: guard proxy (sensitive-file blocking + password
 * lockout), SHA-256 checksum helpers, and verified downloads
 * (cloudflared + Archbeam update). Pure Node, local servers only.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const {
  createPasswordProxy,
  isSensitivePath,
  requireTunnelPassword,
  formatLockWait,
  PASSWORD_REQUIRED_MESSAGE
} = require('../src/passwordProxy');
const {
  normalizeSha256,
  parseSha256Sums,
  findChecksum,
  sha256Hex,
  verifyFileAgainstSums
} = require('../src/checksum');
const { pickCloudflaredAsset, installOrUpdate, managedBinPath } =
  require('../src/cloudflared');
const { downloadUpdate, verifyDownloadedUpdate } = require('../src/updater');

function request(port, options) {
  const opts = options || {};
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: opts.method || 'GET',
        path: opts.path || '/',
        headers: opts.headers || {}
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { body += c; });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
      }
    );
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

async function startTarget() {
  const target = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('TARGET:' + req.url);
  });
  target.on('upgrade', (req, socket) => {
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'
    );
    socket.end();
  });
  await new Promise((r) => target.listen(0, '127.0.0.1', r));
  return target;
}

function upgradeRequest(port, reqPath) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write(
        'GET ' + reqPath + ' HTTP/1.1\r\nHost: 127.0.0.1\r\n' +
        'Connection: Upgrade\r\nUpgrade: websocket\r\n' +
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
        'Sec-WebSocket-Version: 13\r\n\r\n'
      );
    });
    let data = '';
    socket.setEncoding('utf8');
    socket.on('data', (c) => { data += c; });
    socket.on('end', () => resolve(data));
    socket.on('error', reject);
    setTimeout(() => { socket.destroy(); resolve(data); }, 1500);
  });
}

/* ---------------- isSensitivePath ---------------- */

test('isSensitivePath blocks env/git/svn/keys incl. encoded variants', () => {
  const blocked = [
    '/.env', '/.env.local', '/.env.production', '/.envrc',
    '/%2eenv', '/..%2f.env', '/foo/../.env', '/%2e%2e/.env',
    '/.git/config', '/foo/.git/HEAD', '/.svn/entries',
    '/keys/server.pem', '/certs/private.key', '/id_rsa', '/home/.ssh/id_ed25519',
    '/.ENV', '/..\\.env', '/a/.git'
  ];
  for (const p of blocked) assert.equal(isSensitivePath(p), true, p);
});

test('isSensitivePath allows normal site requests', () => {
  const allowed = [
    '/', '/index.html', '/assets/app.js', '/config.json', '/api/users',
    '/monkey', '/keyboard.js', '/foo.pem.txt', '/.well-known/security.txt',
    '/images/env.png', '/git/branches', '/environment'
  ];
  for (const p of allowed) assert.equal(isSensitivePath(p), false, p);
});

/* ---------------- guard proxy ---------------- */

test('guard proxy without password blocks sensitive, passes normal + WS', async () => {
  const target = await startTarget();
  const proxy = await createPasswordProxy({ targetPort: target.address().port });
  try {
    const ok = await request(proxy.port, { path: '/index.html' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body, 'TARGET:/index.html');

    for (const p of ['/.env', '/.git/config', '/%2eenv', '/keys/a.pem']) {
      const res = await request(proxy.port, { path: p });
      assert.equal(res.status, 404, p);
      assert.doesNotMatch(res.body, /TARGET:/);
    }

    const wsOk = await upgradeRequest(proxy.port, '/hmr');
    assert.match(wsOk, /101/);
    const wsBlocked = await upgradeRequest(proxy.port, '/.env');
    assert.match(wsBlocked, /404/);

    // Live toggle off -> sensitive path passes; back on -> blocked.
    proxy.setBlockSensitiveFiles(false);
    assert.equal(proxy.isBlockingSensitiveFiles(), false);
    const allowed = await request(proxy.port, { path: '/.env' });
    assert.equal(allowed.status, 200);
    proxy.setBlockSensitiveFiles(true);
    const blockedAgain = await request(proxy.port, { path: '/.env' });
    assert.equal(blockedAgain.status, 404);
  } finally {
    await proxy.close();
    target.close();
  }
});

test('guard proxy with blocking off from the start passes everything', async () => {
  const target = await startTarget();
  const proxy = await createPasswordProxy({
    targetPort: target.address().port,
    blockSensitiveFiles: false
  });
  try {
    const res = await request(proxy.port, { path: '/.env' });
    assert.equal(res.status, 200);
  } finally {
    await proxy.close();
    target.close();
  }
});

test('password lockout: 5 wrong guesses lock, escalates, success resets', async () => {
  const target = await startTarget();
  const password = 'correct-horse';
  const proxy = await createPasswordProxy({
    targetPort: target.address().port,
    password,
    lockoutDurationsMs: [120, 400, 900]
  });
  const login = (pw) => request(proxy.port, {
    method: 'POST',
    path: '/__archbeam_login',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'password=' + encodeURIComponent(pw)
  });
  try {
    for (let i = 0; i < 4; i++) {
      const res = await login('wrong');
      assert.equal(res.status, 401);
      const left = 4 - i;
      assert.match(res.body, new RegExp(
        'Incorrect password\\. ' + left + ' attempt' +
        (left === 1 ? '' : 's') + ' remaining\\.'));
      assert.equal(proxy.getLockoutState().attemptsRemaining, left);
    }
    const fifth = await login('wrong');
    assert.equal(fifth.status, 429);
    assert.match(fifth.body, /Try again in/);
    assert.ok(fifth.headers['retry-after']);
    assert.equal(proxy.getLockoutState().locked, true);

    // Even the correct password is refused while locked.
    const during = await login(password);
    assert.equal(during.status, 429);

    await new Promise((r) => setTimeout(r, 180));
    // Five more wrong guesses -> second, longer lock.
    for (let i = 0; i < 5; i++) await login('wrong');
    const state = proxy.getLockoutState();
    assert.equal(state.locked, true);
    assert.ok(state.waitMs > 120, 'second lock escalates: ' + state.waitMs);

    await new Promise((r) => setTimeout(r, 500));
    const ok = await login(password);
    assert.equal(ok.status, 302);
    assert.deepEqual(proxy.getLockoutState(), {
      failedAttempts: 0, lockLevel: 0, locked: false, waitMs: 0,
      attemptsRemaining: 5, lockedUntil: 0
    });
  } finally {
    await proxy.close();
    target.close();
  }
});

test('sensitive paths stay 404 even when authenticated', async () => {
  const target = await startTarget();
  const password = 'pw-1234';
  const proxy = await createPasswordProxy({
    targetPort: target.address().port,
    password
  });
  try {
    const auth = {
      Authorization: 'Basic ' + Buffer.from('anyone:' + password).toString('base64')
    };
    const ok = await request(proxy.port, { path: '/hello', headers: auth });
    assert.equal(ok.status, 200);
    const blocked = await request(proxy.port, { path: '/.env', headers: auth });
    assert.equal(blocked.status, 404);
  } finally {
    await proxy.close();
    target.close();
  }
});

/* ---------------- checksum helpers ---------------- */

test('normalizeSha256 accepts digest and bare hex, rejects junk', () => {
  const hex = 'a'.repeat(64);
  assert.equal(normalizeSha256('sha256:' + hex), hex);
  assert.equal(normalizeSha256(hex.toUpperCase()), hex);
  assert.equal(normalizeSha256('sha256:nothex'), null);
  assert.equal(normalizeSha256(''), null);
  assert.equal(normalizeSha256(null), null);
});

test('parseSha256Sums handles sha256sum and release-notes formats', () => {
  const h1 = '1'.repeat(64);
  const h2 = '2'.repeat(64);
  const h3 = '3'.repeat(64);
  const sums = parseSha256Sums([
    h1 + '  Archbeam-Setup-1.1.1.exe',
    h2 + ' *Archbeam.exe',
    'cloudflared-windows-amd64.exe: ' + h3,
    'garbage line',
    ''
  ].join('\n'));
  assert.equal(findChecksum(sums, 'Archbeam-Setup-1.1.1.exe'), h1);
  assert.equal(findChecksum(sums, 'Archbeam.exe'), h2);
  assert.equal(findChecksum(sums, 'cloudflared-windows-amd64.exe'), h3);
  assert.equal(findChecksum(sums, 'missing.exe'), null);
});

test('verifyFileAgainstSums match and mismatch', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'archbeam-test-'));
  try {
    const file = path.join(dir, 'Archbeam.exe');
    fs.writeFileSync(file, 'hello archbeam');
    const good = sha256Hex('hello archbeam');
    const sumsText = good + '  Archbeam.exe\n';
    const ok = await verifyFileAgainstSums(file, 'Archbeam.exe', sumsText);
    assert.equal(ok.ok, true);
    assert.equal(ok.actual, good);

    const bad = await verifyFileAgainstSums(
      file, 'Archbeam.exe', '0'.repeat(64) + '  Archbeam.exe\n');
    assert.equal(bad.ok, false);
    assert.equal(bad.found, true);

    const missing = await verifyFileAgainstSums(file, 'Other.exe', sumsText);
    assert.equal(missing.ok, false);
    assert.equal(missing.found, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ---------------- cloudflared verified install ---------------- */

test('pickCloudflaredAsset prefers API digest, falls back to notes', () => {
  const digest = 'b'.repeat(64);
  const notesHash = 'c'.repeat(64);
  const release = {
    body: 'SHA256 Checksums:\ncloudflared-windows-amd64.exe: ' + notesHash,
    assets: [{
      name: 'cloudflared-windows-amd64.exe',
      browser_download_url: 'https://example.invalid/cf.exe',
      size: 123,
      digest: 'sha256:' + digest
    }]
  };
  assert.equal(pickCloudflaredAsset(release).expectedSha256, digest);
  delete release.assets[0].digest;
  assert.equal(pickCloudflaredAsset(release).expectedSha256, notesHash);
  assert.equal(pickCloudflaredAsset({ assets: [] }), null);
});

test('installOrUpdate refuses a checksum mismatch and deletes the file', async () => {
  const payload = Buffer.from('tampered-cloudflared');
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Length': payload.length });
    res.end(payload);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'archbeam-test-'));
  try {
    const managed = managedBinPath(dir);
    fs.mkdirSync(path.dirname(managed), { recursive: true });
    fs.writeFileSync(managed, 'old-binary');
    await assert.rejects(
      installOrUpdate(dir, null, {
        verify: false,
        downloadUrl: 'http://127.0.0.1:' + server.address().port + '/cf.exe',
        expectedSha256: '0'.repeat(64)
      }),
      /SHA-256 verification/
    );
    // Existing install untouched, download deleted.
    assert.equal(fs.readFileSync(managed, 'utf8'), 'old-binary');
    assert.equal(fs.existsSync(managed + '.download'), false);

    // Matching checksum installs fine.
    const good = crypto.createHash('sha256').update(payload).digest('hex');
    const result = await installOrUpdate(dir, null, {
      verify: false,
      downloadUrl: 'http://127.0.0.1:' + server.address().port + '/cf.exe',
      expectedSha256: good
    });
    assert.equal(result.sha256, good);
    assert.deepEqual(fs.readFileSync(managed), payload);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ---------------- updater verified download ---------------- */

test('downloadUpdate verifies against SHA256SUMS and refuses mismatch', async () => {
  const payload = Buffer.from('archbeam-setup-bytes');
  const good = crypto.createHash('sha256').update(payload).digest('hex');
  let sumsHash = good;
  const server = http.createServer((req, res) => {
    if (req.url === '/SHA256SUMS.txt') {
      const body = sumsHash + '  Archbeam-Setup-1.1.1.exe\n';
      res.writeHead(200, { 'Content-Length': Buffer.byteLength(body) });
      res.end(body);
      return;
    }
    res.writeHead(200, { 'Content-Length': payload.length });
    res.end(payload);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'archbeam-test-'));
  try {
    const dest = path.join(dir, 'Archbeam-Setup-1.1.1.exe');
    const result = await downloadUpdate(base + '/setup.exe', dest, null, {
      assetName: 'Archbeam-Setup-1.1.1.exe',
      checksumsUrl: base + '/SHA256SUMS.txt'
    });
    assert.equal(result.verified, true);
    assert.equal(result.sha256, good);
    assert.deepEqual(fs.readFileSync(dest), payload);

    // verifyDownloadedUpdate agrees.
    const check = await verifyDownloadedUpdate(dest, {
      assetName: 'Archbeam-Setup-1.1.1.exe',
      checksumsUrl: base + '/SHA256SUMS.txt'
    });
    assert.equal(check.ok, true);

    // Tampered checksum -> download refused, nothing left behind.
    sumsHash = '0'.repeat(64);
    const dest2 = path.join(dir, 'again.exe');
    await assert.rejects(
      downloadUpdate(base + '/setup.exe', dest2, null, {
        assetName: 'Archbeam-Setup-1.1.1.exe',
        checksumsUrl: base + '/SHA256SUMS.txt'
      }),
      /SHA-256 verification/
    );
    assert.equal(fs.existsSync(dest2), false);
    assert.equal(fs.existsSync(dest2 + '.download'), false);

    const badCheck = await verifyDownloadedUpdate(dest, {
      assetName: 'Archbeam-Setup-1.1.1.exe',
      checksumsUrl: base + '/SHA256SUMS.txt'
    });
    assert.equal(badCheck.ok, false);
    assert.equal(badCheck.found, true);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ---------------- v1.1.3: password-required + live lock timer ---------------- */

test('requireTunnelPassword: protection on + empty password is refused', () => {
  for (const empty of ['', '   ', undefined, null, 42]) {
    assert.throws(
      () => requireTunnelPassword(true, empty),
      (err) => err.message === PASSWORD_REQUIRED_MESSAGE &&
        /Enter a password first/.test(err.message)
    );
  }
  assert.equal(requireTunnelPassword(true, '  hunter2  '), 'hunter2');
  assert.equal(requireTunnelPassword(false, ''), '');
  assert.equal(requireTunnelPassword(false, 'ignored'), '');
});

test('formatLockWait: seconds under a minute, m:ss above', () => {
  assert.equal(formatLockWait(1), '1 second');
  assert.equal(formatLockWait(30), '30 seconds');
  assert.equal(formatLockWait(60), '60 seconds');
  assert.equal(formatLockWait(61), '1:01');
  assert.equal(formatLockWait(272), '4:32');
  assert.equal(formatLockWait(900), '15:00');
});

test('locked login page: live countdown data, disabled form, server still rejects', async () => {
  const target = await startTarget();
  const proxy = await createPasswordProxy({
    targetPort: target.address().port,
    password: 'correct-horse',
    lockoutDurationsMs: [30000]
  });
  const login = (pw) => request(proxy.port, {
    method: 'POST',
    path: '/__archbeam_login',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'password=' + encodeURIComponent(pw)
  });
  try {
    let fifth;
    for (let i = 0; i < 5; i++) fifth = await login('wrong');
    assert.equal(fifth.status, 429);
    // Countdown is driven by the server-issued expiry timestamp.
    const state = proxy.getLockoutState();
    assert.equal(state.attemptsRemaining, 0);
    assert.ok(state.lockedUntil > Date.now());
    assert.match(fifth.body, /Try again in <span id="lock-count">30 seconds<\/span>/);
    assert.ok(fifth.body.includes('var until=' + state.lockedUntil));
    assert.match(fifth.body, /setInterval\(tick,250\)/);
    // Form is disabled during the lock and re-enabled by the script.
    assert.match(fifth.body, /id="password"[^>]* disabled/);
    assert.match(fifth.body, /id="unlock" type="submit" disabled/);
    assert.match(fifth.body, /input\.disabled=false/);
    assert.equal(fifth.headers['retry-after'], '30');
    // Client countdown cannot bypass: correct password still refused.
    const during = await login('correct-horse');
    assert.equal(during.status, 429);
    // JSON callers get attempts + expiry too.
    const json = await request(proxy.port, {
      headers: { Accept: 'application/json' }
    });
    assert.equal(json.status, 429);
    const parsed = JSON.parse(json.body);
    assert.equal(parsed.attemptsRemaining, 0);
    assert.equal(parsed.lockedUntil, state.lockedUntil);
    assert.ok(parsed.retryAfterSeconds >= 29);
  } finally {
    await proxy.close();
    target.close();
  }
});

test('wrong Basic Auth reports attempts remaining', async () => {
  const target = await startTarget();
  const proxy = await createPasswordProxy({
    targetPort: target.address().port,
    password: 'correct-horse'
  });
  try {
    const res = await request(proxy.port, {
      headers: {
        Accept: 'application/json',
        Authorization: 'Basic ' + Buffer.from('anyone:wrong').toString('base64')
      }
    });
    assert.equal(res.status, 401);
    const parsed = JSON.parse(res.body);
    assert.match(parsed.error, /4 attempts remaining/);
    assert.equal(parsed.attemptsRemaining, 4);
  } finally {
    await proxy.close();
    target.close();
  }
});

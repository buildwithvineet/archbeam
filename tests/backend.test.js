'use strict';

/**
 * Backend tests for Archbeam v1.1.0 modules. Pure Node (node:test),
 * no network, no Windows APIs — must pass on Linux:
 *   node --test tests/backend.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  classifyProcess,
  parseNetstat,
  parseTasklist,
  scanActivePorts
} = require('../src/portScanner');
const {
  managedBinPath,
  resolveCloudflaredBin,
  parseVersion,
  compareVersions,
  getStatus,
  installOrUpdate
} = require('../src/cloudflared');
const { generatePassword, createPasswordProxy } = require('../src/passwordProxy');
const {
  validateTunnelName,
  validateHostname,
  certPath,
  loginStatus,
  parseTunnelList,
  namedTunnelRunArgs
} = require('../src/namedTunnel');
const { compareSemver, pickUpdateAsset, downloadUpdate } = require('../src/updater');

/* ---------------- portScanner: classifyProcess ---------------- */

test('classify: Antigravity under AppData\\Local\\Programs is installed-app', () => {
  const result = classifyProcess({
    name: 'Antigravity.exe',
    commandLine:
      '"C:\\Users\\user\\AppData\\Local\\Programs\\Antigravity\\Antigravity.exe"',
    executablePath:
      'C:\\Users\\user\\AppData\\Local\\Programs\\Antigravity\\Antigravity.exe',
    port: 54321,
    projectPorts: []
  });
  assert.equal(result.category, 'installed-app');
  assert.equal(result.label, 'Antigravity');
});

test('classify: Program Files app (forward slashes) is installed-app', () => {
  const result = classifyProcess({
    name: 'Slack.exe',
    commandLine: 'C:/Program Files/Slack/Slack.exe',
    executablePath: 'C:/Program Files/Slack/Slack.exe',
    port: 12345
  });
  assert.equal(result.category, 'installed-app');
});

test('classify: node @modelcontextprotocol server is mcp', () => {
  const result = classifyProcess({
    name: 'node.exe',
    commandLine:
      'node C:\\proj\\node_modules\\@modelcontextprotocol\\server-filesystem\\dist\\index.js C:\\proj',
    executablePath: 'C:\\Program Files\\nodejs\\node.exe',
    port: 8765
  });
  assert.equal(result.category, 'mcp');
});

test('classify: mcp-server package is mcp', () => {
  const result = classifyProcess({
    name: 'node.exe',
    commandLine: 'npx -y mcp-server-git --repository .',
    executablePath: 'C:\\Program Files\\nodejs\\node.exe',
    port: 8766
  });
  assert.equal(result.category, 'mcp');
});

test('classify: node vite is dev', () => {
  const result = classifyProcess({
    name: 'node.exe',
    commandLine: 'node C:\\proj\\node_modules\\vite\\bin\\vite.js --port 5173',
    executablePath: 'C:\\Program Files\\nodejs\\node.exe',
    port: 5173
  });
  assert.equal(result.category, 'dev');
});

test('classify: python uvicorn is dev', () => {
  const result = classifyProcess({
    name: 'python.exe',
    commandLine: 'python -m uvicorn main:app --reload --port 8000',
    executablePath: 'C:\\Python312\\python.exe',
    port: 8000
  });
  assert.equal(result.category, 'dev');
});

test('classify: svchost is system', () => {
  const result = classifyProcess({
    name: 'svchost.exe',
    commandLine: 'C:\\Windows\\system32\\svchost.exe -k netsvcs',
    executablePath: 'C:\\Windows\\System32\\svchost.exe',
    port: 5040
  });
  assert.equal(result.category, 'system');
});

test('classify: cloudflared/archbeam/electron are system', () => {
  for (const name of ['cloudflared.exe', 'Archbeam.exe', 'electron.exe']) {
    assert.equal(classifyProcess({ name, port: 3000 }).category, 'system', name);
  }
});

test('classify: project port is dev even without markers', () => {
  const result = classifyProcess({
    name: 'myserver.exe',
    commandLine: 'C:\\proj\\myserver.exe',
    executablePath: 'C:\\proj\\myserver.exe',
    port: 4321,
    projectPorts: [3000, 4321]
  });
  assert.equal(result.category, 'dev');
});

test('classify: runtime running a script is dev', () => {
  assert.equal(
    classifyProcess({
      name: 'node.exe',
      commandLine: '"C:\\Program Files\\nodejs\\node.exe" C:\\proj\\server.js',
      executablePath: 'C:\\Program Files\\nodejs\\node.exe',
      port: 3000
    }).category,
    'dev'
  );
  assert.equal(
    classifyProcess({
      name: 'pythonw.exe',
      commandLine: 'pythonw C:\\proj\\app.py',
      executablePath: 'C:\\Python312\\pythonw.exe',
      port: 5000
    }).category,
    'dev'
  );
});

test('classify: dev marker beats installed-app path', () => {
  const result = classifyProcess({
    name: 'node.exe',
    commandLine: 'node C:\\Users\\v\\AppData\\Local\\Programs\\x\\node_modules\\.bin\\next start',
    executablePath: 'C:\\Users\\v\\AppData\\Local\\Programs\\x\\node.exe',
    port: 3000
  });
  assert.equal(result.category, 'dev');
});

test('classify: unknown process elsewhere is unknown', () => {
  const result = classifyProcess({
    name: 'weird.exe',
    commandLine: 'D:\\tools\\weird.exe --serve',
    executablePath: 'D:\\tools\\weird.exe',
    port: 9999
  });
  assert.equal(result.category, 'unknown');
});

/* ---------------- portScanner: parsers ---------------- */

test('parseNetstat: LISTENING only, dedupes port+pid', () => {
  const text = [
    '',
    'Active Connections',
    '',
    '  Proto  Local Address          Foreign Address        State           PID',
    '  TCP    0.0.0.0:3000           0.0.0.0:0              LISTENING       1234',
    '  TCP    [::]:3000              [::]:0                 LISTENING       1234',
    '  TCP    127.0.0.1:5173         0.0.0.0:0              LISTENING       5678',
    '  TCP    127.0.0.1:3000         127.0.0.1:54321        ESTABLISHED     1234',
    '  TCP    0.0.0.0:445            0.0.0.0:0              LISTENING       4',
    '  UDP    0.0.0.0:5353           *:*                                    9999'
  ].join('\r\n');
  const rows = parseNetstat(text);
  assert.deepEqual(
    rows.map((r) => [r.port, r.pid]),
    [
      [3000, 1234],
      [5173, 5678],
      [445, 4]
    ]
  );
  assert.equal(rows[0].localAddr, '0.0.0.0:3000');
});

test('parseTasklist: CSV pid -> name', () => {
  const map = parseTasklist(
    '"node.exe","1234","Console","1","50,000 K"\r\n' +
      '"Antigravity.exe","5678","Console","1","200,000 K"\r\n'
  );
  assert.equal(map.get(1234), 'node.exe');
  assert.equal(map.get(5678), 'Antigravity.exe');
  assert.equal(map.size, 2);
});

test('scanActivePorts: empty lists off Windows', async (t) => {
  if (process.platform === 'win32') {
    t.skip('Windows scan touches real netstat');
    return;
  }
  assert.deepEqual(await scanActivePorts({ projectPorts: [3000] }), {
    dev: [],
    hidden: [],
    all: []
  });
});

/* ---------------- cloudflared ---------------- */

test('parseVersion extracts cloudflared version', () => {
  assert.equal(
    parseVersion('cloudflared version 2025.11.1 (built 2025-11-14T10:00:00Z)'),
    '2025.11.1'
  );
  assert.equal(parseVersion('no version here'), null);
  assert.equal(parseVersion(''), null);
  assert.equal(parseVersion(null), null);
});

test('compareVersions compares dotted numbers', () => {
  assert.equal(compareVersions('2025.11.1', '2025.11.0'), 1);
  assert.equal(compareVersions('2025.9.0', '2025.11.0'), -1);
  assert.equal(compareVersions('v2025.11.1', '2025.11.1'), 0);
  assert.equal(compareVersions('2025.11', '2025.11.0'), 0);
  assert.equal(compareVersions('2026.1.0', '2025.12.9'), 1);
});

test('managedBinPath and resolve prefer the managed copy', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'archbeam-test-'));
  try {
    const managed = managedBinPath(dir);
    assert.equal(managed, path.join(dir, 'bin', 'cloudflared.exe'));
    assert.equal(resolveCloudflaredBin(dir).managed, false);
    fs.mkdirSync(path.dirname(managed), { recursive: true });
    fs.writeFileSync(managed, 'fake');
    assert.deepEqual(resolveCloudflaredBin(dir), {
      path: managed,
      managed: true,
      found: true
    });
    // getStatus never throws, even though the fake binary cannot run.
    const status = await getStatus(dir);
    assert.equal(status.installed, true);
    assert.equal(status.managed, true);
    assert.equal(status.path, managed);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('installOrUpdate downloads, swaps and backs up (verify off)', async () => {
  const payload = Buffer.from('fake-cloudflared-binary-v2');
  const server = http.createServer((req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: '/asset' });
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Length': payload.length });
    res.end(payload);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'archbeam-test-'));
  try {
    const managed = managedBinPath(dir);
    fs.mkdirSync(path.dirname(managed), { recursive: true });
    fs.writeFileSync(managed, 'old-binary');

    const progress = [];
    const result = await installOrUpdate(dir, (p) => progress.push(p), {
      verify: false,
      downloadUrl: 'http://127.0.0.1:' + server.address().port + '/redirect'
    });
    assert.equal(result.path, managed);
    assert.deepEqual(fs.readFileSync(managed), payload);
    assert.equal(fs.existsSync(managed + '.bak'), false);
    assert.equal(fs.existsSync(managed + '.download'), false);
    assert.ok(progress.length > 0);
    assert.equal(progress[progress.length - 1].percent, 100);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ---------------- updater ---------------- */

test('compareSemver', () => {
  assert.equal(compareSemver('1.1.0', '1.0.0'), 1);
  assert.equal(compareSemver('v1.0.0', '1.0.0'), 0);
  assert.equal(compareSemver('1.0.1', '1.1.0'), -1);
  assert.equal(compareSemver('2.0.0', '10.0.0'), -1);
  assert.equal(compareSemver('1.1.0', '1.1.0-beta.1'), 1);
  assert.equal(compareSemver('1.1.0-beta.2', '1.1.0-beta.10'), -1);
});

test('pickUpdateAsset prefers the installer, falls back to portable', () => {
  const setup = { name: 'Archbeam-Setup-1.1.0.exe' };
  const portable = { name: 'Archbeam.exe' };
  const zip = { name: 'Archbeam-1.1.0-portable.zip' };
  assert.equal(pickUpdateAsset([portable, zip, setup]), setup);
  assert.equal(pickUpdateAsset([zip, portable]), portable);
  assert.equal(pickUpdateAsset([zip]), null);
  assert.equal(pickUpdateAsset([]), null);
  assert.equal(pickUpdateAsset(null), null);
});

test('downloadUpdate follows redirects and renames into place', async () => {
  const payload = Buffer.alloc(4096, 7);
  const server = http.createServer((req, res) => {
    if (req.url === '/start') {
      res.writeHead(302, { Location: '/file' });
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Length': payload.length });
    res.end(payload);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'archbeam-test-'));
  try {
    const dest = path.join(dir, 'Archbeam.exe');
    const progress = [];
    const result = await downloadUpdate(
      'http://127.0.0.1:' + server.address().port + '/start',
      dest,
      (p) => progress.push(p)
    );
    assert.equal(result.path, dest);
    assert.equal(result.size, payload.length);
    assert.deepEqual(fs.readFileSync(dest), payload);
    assert.equal(fs.existsSync(dest + '.download'), false);
    assert.equal(progress[progress.length - 1].percent, 100);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ---------------- passwordProxy ---------------- */

test('generatePassword is grouped and unambiguous', () => {
  for (let i = 0; i < 20; i++) {
    const pw = generatePassword();
    assert.match(pw, /^[A-Za-z2-9]{4}(-[A-Za-z2-9]{4}){3}$/);
    assert.doesNotMatch(pw, /[0O1lI]/);
  }
});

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

test('password proxy end-to-end', async () => {
  const target = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('TARGET:' + req.method + ':' + req.url + ':' + body);
    });
  });
  await new Promise((r) => target.listen(0, '127.0.0.1', r));

  const password = 'test-pass-1234';
  const proxy = await createPasswordProxy({
    targetPort: target.address().port,
    password
  });
  try {
    assert.ok(proxy.port > 0);
    assert.equal(proxy.url, 'http://127.0.0.1:' + proxy.port);

    // Unauthed browser GET -> login page, never the target body.
    const login = await request(proxy.port, {
      headers: { Accept: 'text/html' }
    });
    assert.equal(login.status, 200);
    assert.match(login.body, /password/i);
    assert.match(login.body, /__archbeam_login/);
    assert.doesNotMatch(login.body, /TARGET:/);

    // Wrong password -> 401 with error, no cookie.
    const wrong = await request(proxy.port, {
      method: 'POST',
      path: '/__archbeam_login',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'password=nope&next=%2F'
    });
    assert.equal(wrong.status, 401);
    assert.match(wrong.body, /[Ii]ncorrect/);
    assert.equal(wrong.headers['set-cookie'], undefined);

    // Correct password -> cookie + redirect to next.
    const ok = await request(proxy.port, {
      method: 'POST',
      path: '/__archbeam_login',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'password=' + encodeURIComponent(password) + '&next=%2Fhello'
    });
    assert.equal(ok.status, 302);
    assert.equal(ok.headers.location, '/hello');
    const setCookie = ok.headers['set-cookie'][0];
    assert.match(setCookie, /^archbeam_auth=[0-9a-f]+;/);
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Lax/);
    assert.match(setCookie, /Path=\//);
    const cookie = setCookie.split(';')[0];

    // Authed GET reaches the target.
    const authed = await request(proxy.port, {
      path: '/hello',
      headers: { Cookie: cookie }
    });
    assert.equal(authed.status, 200);
    assert.equal(authed.body, 'TARGET:GET:/hello:');

    // Authed POST preserves method/path/body.
    const posted = await request(proxy.port, {
      method: 'POST',
      path: '/submit',
      headers: { Cookie: cookie, 'Content-Type': 'text/plain' },
      body: 'payload'
    });
    assert.equal(posted.body, 'TARGET:POST:/submit:payload');

    // HTTP Basic Auth works with any username.
    const basic = await request(proxy.port, {
      path: '/basic',
      headers: {
        Authorization:
          'Basic ' + Buffer.from('anyone:' + password).toString('base64')
      }
    });
    assert.equal(basic.status, 200);
    assert.equal(basic.body, 'TARGET:GET:/basic:');

    // Wrong Basic password does not reach the target.
    const badBasic = await request(proxy.port, {
      method: 'POST',
      path: '/basic',
      headers: {
        Authorization: 'Basic ' + Buffer.from('anyone:wrong').toString('base64'),
        Accept: 'application/json'
      }
    });
    assert.equal(badBasic.status, 401);
    assert.doesNotMatch(badBasic.body, /TARGET:/);

    assert.equal(proxy.getRequestCount(), 3);
  } finally {
    await proxy.close();
    target.close();
  }
});

test('password proxy returns 502 when target is down', async () => {
  // Grab a port, then release it so nothing is listening there.
  const probe = http.createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const deadPort = probe.address().port;
  await new Promise((r) => probe.close(r));

  const proxy = await createPasswordProxy({
    targetPort: deadPort,
    password: 'pw'
  });
  try {
    const res = await request(proxy.port, {
      headers: {
        Authorization: 'Basic ' + Buffer.from('u:pw').toString('base64')
      }
    });
    assert.equal(res.status, 502);
  } finally {
    await proxy.close();
  }
});

/* ---------------- namedTunnel ---------------- */

test('validateTunnelName', () => {
  assert.equal(validateTunnelName('my-app').valid, true);
  assert.equal(validateTunnelName('app2').valid, true);
  assert.equal(validateTunnelName('a').valid, true);
  assert.equal(validateTunnelName('My-App').valid, false);
  assert.equal(validateTunnelName('-app').valid, false);
  assert.equal(validateTunnelName('my_app').valid, false);
  assert.equal(validateTunnelName('my app').valid, false);
  assert.equal(validateTunnelName('').valid, false);
  assert.equal(validateTunnelName('a'.repeat(64)).valid, false);
  assert.ok(validateTunnelName('BAD').error);
});

test('validateHostname', () => {
  assert.equal(validateHostname('app.example.com').valid, true);
  assert.equal(validateHostname('example.com').valid, true);
  assert.equal(validateHostname('my-app.sub.example.co.in').valid, true);
  assert.equal(validateHostname('https://app.example.com').valid, false);
  assert.equal(validateHostname('app.example.com:3000').valid, false);
  assert.equal(validateHostname('app.example.com/path').valid, false);
  assert.equal(validateHostname('localhost').valid, false);
  assert.equal(validateHostname('-app.example.com').valid, false);
  assert.equal(validateHostname('app..example.com').valid, false);
  assert.equal(validateHostname('').valid, false);
});

test('certPath and loginStatus', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'archbeam-test-'));
  try {
    assert.equal(certPath(dir), path.join(dir, '.cloudflared', 'cert.pem'));
    assert.deepEqual(loginStatus(dir), {
      loggedIn: false,
      certPath: path.join(dir, '.cloudflared', 'cert.pem')
    });
    fs.mkdirSync(path.join(dir, '.cloudflared'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.cloudflared', 'cert.pem'), 'cert');
    assert.equal(loginStatus(dir).loggedIn, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('parseTunnelList parses the table', () => {
  const text = [
    'You can obtain more detailed information for each tunnel with `cloudflared tunnel info <name/uuid>`',
    'ID                                   NAME        CREATED               CONNECTIONS',
    '9f2c4a1e-1234-4abc-9def-0123456789ab my-app      2025-01-02T03:04:05Z  2xIAD, 2xORD',
    'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee other-app   2025-06-07T08:09:10Z  '
  ].join('\n');
  assert.deepEqual(parseTunnelList(text), [
    {
      id: '9f2c4a1e-1234-4abc-9def-0123456789ab',
      name: 'my-app',
      created: '2025-01-02T03:04:05Z'
    },
    {
      id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      name: 'other-app',
      created: '2025-06-07T08:09:10Z'
    }
  ]);
  assert.deepEqual(parseTunnelList('No tunnels found'), []);
});

test('namedTunnelRunArgs', () => {
  assert.deepEqual(
    namedTunnelRunArgs({ tunnel: 'my-app', targetUrl: 'http://localhost:3000' }),
    ['tunnel', 'run', '--url', 'http://localhost:3000', 'my-app']
  );
});

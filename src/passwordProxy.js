'use strict';

/**
 * Guard proxy for shared tunnels.
 *
 * Sits between cloudflared and the dev server: cloudflared points at
 * this proxy (127.0.0.1, ephemeral port), the proxy points at the real
 * target. It always fronts a tunnel and provides two independent
 * protections:
 *
 *   - Sensitive-file blocking (default on, toggleable live): requests
 *     for .env files, .git/.svn internals and private keys get a plain
 *     404 and never reach the dev server. Normal site requests are
 *     unaffected — a browser never asks for those paths.
 *   - Optional password gate: visitors get a login page (or can use
 *     HTTP Basic Auth with any username); after entering the password
 *     they get an HMAC cookie and requests — including WebSocket
 *     upgrades for HMR — pass through. Repeated wrong guesses trigger
 *     an escalating lockout (see LOCKOUT_DURATIONS_MS).
 *
 * Node built-ins only.
 */

const http = require('http');
const net = require('net');
const crypto = require('crypto');

const COOKIE_NAME = 'archbeam_auth';
const LOGIN_PATH = '/__archbeam_login';

/** Wrong guesses allowed before a lockout kicks in. */
const LOCKOUT_THRESHOLD = 5;
/** Escalating lockout durations; the last one is the cap. */
const LOCKOUT_DURATIONS_MS = [30 * 1000, 60 * 1000, 5 * 60 * 1000, 15 * 60 * 1000];

/**
 * Is this request path a sensitive file that must never be served
 * through a tunnel? The list is deliberately narrow — .env files,
 * VCS internals, private keys — so normal assets (config.json,
 * app.js, images, API routes) are never affected.
 *
 * The path is normalised first (repeated percent-decoding, backslash
 * folding, dot-segment resolution, case folding) so encoded or
 * traversal variants like /%2eenv, /..%2f.env or /%2e%2e/.git/config
 * cannot slip past.
 */
function isSensitivePath(rawPath) {
  let pathname = String(rawPath || '/').split('?')[0].split('#')[0];
  for (let i = 0; i < 3; i++) {
    try {
      const decoded = decodeURIComponent(pathname);
      if (decoded === pathname) break;
      pathname = decoded;
    } catch {
      break; // malformed escape: judge what we have
    }
  }
  pathname = pathname.replace(/\\/g, '/');
  const segments = [];
  for (const seg of pathname.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') { segments.pop(); continue; }
    segments.push(seg.toLowerCase());
  }
  for (const seg of segments) {
    if (seg === '.env' || seg.startsWith('.env.') || seg === '.envrc') return true;
    if (seg === '.git' || seg === '.svn') return true;
  }
  const base = segments.length ? segments[segments.length - 1] : '';
  if (/^(id_rsa|id_dsa|id_ecdsa|id_ed25519)$/.test(base)) return true;
  if (/\.(pem|key|p12|pfx)$/.test(base)) return true;
  return false;
}

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-connection',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'trailers',
  'transfer-encoding',
  'upgrade'
]);

/**
 * Strong, human-shareable password: xxxx-xxxx-xxxx-xxxx from an
 * unambiguous alphabet (no 0/O, 1/l/I).
 */
function generatePassword() {
  const alphabet =
    'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  const groups = [];
  for (let g = 0; g < 4; g++) {
    let group = '';
    for (let i = 0; i < 4; i++) {
      group += alphabet[crypto.randomInt(alphabet.length)];
    }
    groups.push(group);
  }
  return groups.join('-');
}

/** Timing-safe string comparison (hash first so lengths don't leak). */
function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Only allow same-site relative redirect targets. */
function sanitizeNext(next) {
  if (!next || typeof next !== 'string') return '/';
  if (!next.startsWith('/') || next.startsWith('//') || next.includes('\\')) {
    return '/';
  }
  if (next === LOGIN_PATH || next.startsWith(LOGIN_PATH + '?')) return '/';
  return next;
}

/** English alert shown when protection is on but no password is set. */
const PASSWORD_REQUIRED_MESSAGE =
  'Enter a password first. Password protection is on, but no password is set.';

/**
 * Backstop for tunnel creation: when password protection is requested,
 * a non-empty password must come with the request. Never invent one
 * silently — the user would not know what the link asks for.
 * Returns the trimmed password, or '' when protection is off.
 */
function requireTunnelPassword(passwordEnabled, password) {
  if (!passwordEnabled) return '';
  const value = typeof password === 'string' ? password.trim() : '';
  if (!value) throw new Error(PASSWORD_REQUIRED_MESSAGE);
  return value;
}

/** "30 seconds" / "1 second" / "4:32" for lockout waits. */
function formatLockWait(waitSeconds) {
  const total = Math.max(0, Math.ceil(waitSeconds));
  if (total > 60) {
    const m = Math.floor(total / 60);
    const s = total % 60;
    return m + ':' + String(s).padStart(2, '0');
  }
  return total + ' second' + (total === 1 ? '' : 's');
}

function loginPage(next, error, waitSeconds, lockedUntil) {
  const locked = Boolean(waitSeconds && waitSeconds > 0);
  const errorHtml = error
    ? '<p class="error" role="alert">' + escapeHtml(error) + '</p>'
    : '';
  const lockHtml = locked
    ? '<p class="error" id="lock-msg" role="alert">Too many wrong attempts. ' +
      'Try again in <span id="lock-count">' + escapeHtml(formatLockWait(waitSeconds)) +
      '</span>.</p>'
    : '';
  // Live countdown: the server stays the source of truth (it rejects
  // logins until the lock expires); this only updates the display and
  // re-enables the form when the server-issued expiry passes.
  const lockScript = locked
    ? '<script>(function(){' +
      'var until=' + Number(lockedUntil || 0) + ';' +
      'var msg=document.getElementById("lock-msg");' +
      'var count=document.getElementById("lock-count");' +
      'var input=document.getElementById("password");' +
      'var btn=document.getElementById("unlock");' +
      'function fmt(t){if(t>60){var m=Math.floor(t/60),s=t%60;' +
      'return m+":"+(s<10?"0":"")+s;}' +
      'return t+" second"+(t===1?"":"s");}' +
      'function tick(){var left=Math.ceil((until-Date.now())/1000);' +
      'if(left<=0){if(msg)msg.remove();' +
      'if(input){input.disabled=false;input.focus();}' +
      'if(btn)btn.disabled=false;clearInterval(timer);return;}' +
      'if(count)count.textContent=fmt(left);}' +
      'var timer=setInterval(tick,250);tick();})();</script>'
    : '';
  return (
    '<!DOCTYPE html>\n' +
    '<html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>Password required — Archbeam</title>' +
    '<style>' +
    '*{box-sizing:border-box}' +
    'body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;' +
    'background:#0a0d10;color:#e8e6e1;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;padding:24px}' +
    '.card{width:100%;max-width:360px;background:#12171c;border:1px solid #232b33;border-radius:14px;padding:32px 28px}' +
    'h1{margin:0 0 8px;font-size:20px;font-weight:650}' +
    'h1 .accent{color:#f2a33c}' +
    'p{margin:0 0 20px;color:#9aa7b1;font-size:14px;line-height:1.5}' +
    '.error{color:#ff8a7a;margin:0 0 16px}' +
    'label{display:block;font-size:13px;color:#9aa7b1;margin-bottom:8px}' +
    'input[type=password]{width:100%;padding:12px 14px;border-radius:9px;border:1px solid #2b353f;' +
    'background:#0a0d10;color:#e8e6e1;font-size:16px;outline:none}' +
    'input[type=password]:focus{border-color:#f2a33c}' +
    'button{width:100%;margin-top:16px;padding:12px;border:0;border-radius:9px;cursor:pointer;' +
    'background:#f2a33c;color:#1a1206;font-size:15px;font-weight:650}' +
    'button:hover{background:#f7b259}' +
    'button:disabled{background:#3a3325;color:#8d8574;cursor:not-allowed}' +
    'input[type=password]:disabled{opacity:.55}' +
    '</style></head><body>' +
    '<main class="card">' +
    '<h1><span class="accent">Archbeam</span> — password required</h1>' +
    '<p>This shared preview is password protected. Enter the password to continue.</p>' +
    errorHtml +
    lockHtml +
    '<form method="POST" action="' + LOGIN_PATH + '">' +
    '<label for="password">Password</label>' +
    '<input id="password" name="password" type="password" autocomplete="current-password"' +
    (locked ? ' disabled' : ' autofocus') + ' required>' +
    '<input type="hidden" name="next" value="' + escapeHtml(sanitizeNext(next)) + '">' +
    '<button id="unlock" type="submit"' + (locked ? ' disabled' : '') + '>Unlock</button>' +
    '</form></main>' + lockScript + '</body></html>'
  );
}

function parseCookies(header) {
  const cookies = {};
  if (!header) return cookies;
  for (const part of String(header).split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    cookies[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
  }
  return cookies;
}

/** Strip hop-by-hop headers (plus any named by Connection). */
function filterHeaders(headers) {
  const out = {};
  const connectionTokens = new Set(
    String(headers.connection || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (HOP_BY_HOP.has(lower) || connectionTokens.has(lower)) continue;
    out[name] = value;
  }
  return out;
}

/**
 * Create the guard proxy. The password is optional: without one the
 * proxy only blocks sensitive files (when enabled) and counts
 * requests; with one it also gates access behind the login page.
 *
 * @param {object} options
 * @param {number} options.targetPort
 * @param {string} [options.targetHost='127.0.0.1']
 * @param {string} [options.password] omit for no password gate
 * @param {boolean} [options.blockSensitiveFiles=true]
 * @param {number} [options.lockoutThreshold] wrong guesses before lockout
 * @param {number[]} [options.lockoutDurationsMs] escalating lockout ladder
 * @returns {Promise<{port:number, url:string, close:Function,
 *   getRequestCount:Function, setBlockSensitiveFiles:Function,
 *   isBlockingSensitiveFiles:Function, getLockoutState:Function}>}
 */
async function createPasswordProxy(options = {}) {
  const { targetPort, targetHost = '127.0.0.1', password } = options;
  if (!targetPort || !Number.isInteger(Number(targetPort))) {
    throw new Error('createPasswordProxy requires a targetPort');
  }
  const passwordEnabled = Boolean(password);
  let blockSensitiveFiles = options.blockSensitiveFiles !== false;
  const lockoutThreshold = options.lockoutThreshold || LOCKOUT_THRESHOLD;
  const lockoutDurations =
    Array.isArray(options.lockoutDurationsMs) && options.lockoutDurationsMs.length
      ? options.lockoutDurationsMs
      : LOCKOUT_DURATIONS_MS;

  // Brute-force lockout, scoped to this tunnel instance. Per-IP
  // tracking is deliberately not used: behind a Cloudflare tunnel the
  // source address is cloudflared itself, and forwarded headers can be
  // spoofed by anyone who can reach the tunnel — a per-tunnel lockout
  // is simple and cannot be bypassed by rotating headers.
  let failedAttempts = 0;
  let lockLevel = 0;
  let lockedUntil = 0;
  function lockWaitMs() {
    return Math.max(0, lockedUntil - Date.now());
  }
  function registerFailure() {
    failedAttempts++;
    if (failedAttempts >= lockoutThreshold) {
      const duration = lockoutDurations[Math.min(lockLevel, lockoutDurations.length - 1)];
      lockLevel++;
      failedAttempts = 0;
      lockedUntil = Date.now() + duration;
    }
  }
  function registerSuccess() {
    failedAttempts = 0;
    lockLevel = 0;
    lockedUntil = 0;
  }
  function attemptsRemaining() {
    if (lockWaitMs() > 0) return 0;
    return Math.max(0, lockoutThreshold - failedAttempts);
  }
  function incorrectMessage() {
    const left = attemptsRemaining();
    return 'Incorrect password. ' + left + ' attempt' +
      (left === 1 ? '' : 's') + ' remaining.';
  }

  // Per-instance secret: the cookie is an HMAC of a fixed label, so it
  // proves knowledge of the password (via login) without containing it,
  // and dies with the proxy instance.
  const secret = crypto.randomBytes(32);
  const authToken = passwordEnabled
    ? crypto.createHmac('sha256', secret).update('archbeam-auth:' + password).digest('hex')
    : null;

  let requestCount = 0;
  const sockets = new Set();

  /** @returns {'cookie'|'basic'|'open'|null} */
  function authMethod(req) {
    if (!passwordEnabled) return 'open';
    const cookies = parseCookies(req.headers.cookie);
    if (cookies[COOKIE_NAME] && safeEqual(cookies[COOKIE_NAME], authToken)) {
      return 'cookie';
    }
    const auth = req.headers.authorization || '';
    if (/^Basic\s+/i.test(auth)) {
      try {
        const decoded = Buffer.from(auth.replace(/^Basic\s+/i, ''), 'base64').toString('utf8');
        const idx = decoded.indexOf(':');
        if (idx !== -1 && safeEqual(decoded.slice(idx + 1), password)) {
          return 'basic';
        }
        if (lockWaitMs() === 0) registerFailure();
      } catch {
        /* malformed Basic header -> unauthenticated */
      }
    }
    return null;
  }

  function sendLogin(res, next, status, error) {
    const waitMs = lockWaitMs();
    const waitSeconds = waitMs > 0 ? Math.ceil(waitMs / 1000) : 0;
    const body = loginPage(next, error, waitSeconds, lockedUntil);
    const headers = {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store'
    };
    if (waitSeconds) headers['Retry-After'] = String(waitSeconds);
    res.writeHead(status, headers);
    res.end(body);
  }

  function sendNotFound(res) {
    const body = 'Not Found';
    res.writeHead(404, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store'
    });
    res.end(body);
  }

  function handleLogin(req, res) {
    let body = '';
    let tooBig = false;
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 16384) {
        tooBig = true;
        req.destroy();
      }
    });
    req.on('end', () => {
      if (tooBig) return;
      const params = new URLSearchParams(body);
      const supplied = params.get('password') || '';
      const next = sanitizeNext(params.get('next'));
      if (lockWaitMs() > 0) {
        // Locked: even the correct password waits out the timer.
        sendLogin(res, next, 429, null);
        return;
      }
      if (!safeEqual(supplied, password)) {
        registerFailure();
        if (lockWaitMs() > 0) sendLogin(res, next, 429, null);
        else sendLogin(res, next, 401, incorrectMessage());
        return;
      }
      registerSuccess();
      res.writeHead(302, {
        'Set-Cookie':
          COOKIE_NAME + '=' + authToken + '; HttpOnly; SameSite=Lax; Path=/',
        Location: next,
        'Cache-Control': 'no-store'
      });
      res.end();
    });
    req.on('error', () => {
      if (!res.headersSent) res.writeHead(400);
      res.end();
    });
  }

  function proxyRequest(req, res, method) {
    requestCount++;
    const headers = filterHeaders(req.headers);
    headers.host = targetHost + ':' + targetPort;
    // Don't leak Archbeam's own credentials to the dev server.
    if (method === 'basic') delete headers.authorization;
    if (headers.cookie) {
      const kept = String(headers.cookie)
        .split(';')
        .map((s) => s.trim())
        .filter((s) => s && !s.startsWith(COOKIE_NAME + '='));
      if (kept.length) headers.cookie = kept.join('; ');
      else delete headers.cookie;
    }

    const proxyReq = http.request(
      {
        host: targetHost,
        port: Number(targetPort),
        method: req.method,
        path: req.url,
        headers
      },
      (proxyRes) => {
        res.writeHead(proxyRes.statusCode || 502, filterHeaders(proxyRes.headers));
        proxyRes.pipe(res);
        proxyRes.on('error', () => res.destroy());
      }
    );
    proxyReq.on('error', () => {
      if (!res.headersSent) {
        const body = 'Bad Gateway: the shared app is not responding.';
        res.writeHead(502, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Length': Buffer.byteLength(body)
        });
        res.end(body);
      } else {
        res.destroy();
      }
    });
    req.on('aborted', () => proxyReq.destroy());
    req.pipe(proxyReq);
  }

  const server = http.createServer((req, res) => {
    let pathname = req.url || '/';
    try {
      pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    } catch {
      /* keep raw url */
    }

    if (passwordEnabled && pathname === LOGIN_PATH) {
      if (req.method === 'POST') {
        handleLogin(req, res);
      } else {
        sendLogin(res, '/', lockWaitMs() > 0 ? 429 : 200, null);
      }
      return;
    }

    // Sensitive files are blocked before auth is even considered, so
    // probing for them reveals nothing (plain 404, authed or not).
    if (blockSensitiveFiles && isSensitivePath(pathname)) {
      sendNotFound(res);
      return;
    }

    const method = authMethod(req);
    if (passwordEnabled && lockWaitMs() > 0 && method !== 'cookie') {
      const waitSeconds = Math.ceil(lockWaitMs() / 1000);
      const acceptLocked = String(req.headers.accept || '');
      if ((req.method === 'GET' || req.method === 'HEAD') &&
          !acceptLocked.includes('application/json')) {
        sendLogin(res, req.url, 429, null);
        return;
      }
      res.writeHead(429, {
        'Content-Type': 'application/json; charset=utf-8',
        'Retry-After': String(waitSeconds),
        'Cache-Control': 'no-store'
      });
      res.end(JSON.stringify({
        error: 'Too many wrong attempts. Try again in ' + formatLockWait(waitSeconds) + '.',
        attemptsRemaining: 0,
        retryAfterSeconds: waitSeconds,
        lockedUntil
      }));
      return;
    }
    if (method) {
      proxyRequest(req, res, method);
      return;
    }

    // Unauthenticated: browsers (and plain GETs) get the login page;
    // explicit JSON API callers get a clean 401. A wrong Basic Auth
    // password counts as a failed attempt, so say how many are left.
    const accept = String(req.headers.accept || '');
    const triedBasic = /^Basic\s+/i.test(String(req.headers.authorization || ''));
    if ((req.method === 'GET' || req.method === 'HEAD') &&
        !accept.includes('application/json')) {
      if (triedBasic && failedAttempts > 0) {
        sendLogin(res, req.url, 401, incorrectMessage());
      } else {
        sendLogin(res, req.url, 200, null);
      }
      return;
    }
    res.writeHead(401, {
      'Content-Type': 'application/json; charset=utf-8',
      'WWW-Authenticate': 'Basic realm="Archbeam"',
      'Cache-Control': 'no-store'
    });
    res.end(JSON.stringify({
      error: triedBasic && failedAttempts > 0 ? incorrectMessage() : 'Password required',
      attemptsRemaining: attemptsRemaining()
    }));
  });

  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  server.on('upgrade', (req, socket, head) => {
    let upgradePath = req.url || '/';
    try { upgradePath = new URL(req.url, 'http://127.0.0.1').pathname; } catch { /* raw */ }
    if (blockSensitiveFiles && isSensitivePath(upgradePath)) {
      socket.write(
        'HTTP/1.1 404 Not Found\r\n' +
          'Content-Length: 9\r\n' +
          'Connection: close\r\n\r\nNot Found'
      );
      socket.destroy();
      return;
    }
    const method = authMethod(req);
    if (passwordEnabled && lockWaitMs() > 0 && method !== 'cookie') {
      socket.write(
        'HTTP/1.1 429 Too Many Requests\r\n' +
          'Retry-After: ' + Math.ceil(lockWaitMs() / 1000) + '\r\n' +
          'Connection: close\r\n\r\n'
      );
      socket.destroy();
      return;
    }
    if (!method) {
      socket.write(
        'HTTP/1.1 401 Unauthorized\r\n' +
          'WWW-Authenticate: Basic realm="Archbeam"\r\n' +
          'Connection: close\r\n\r\n'
      );
      socket.destroy();
      return;
    }
    requestCount++;
    const upstream = net.connect(Number(targetPort), targetHost, () => {
      // Rebuild the request, swapping Host and dropping Archbeam creds.
      const lines = [req.method + ' ' + req.url + ' HTTP/' + req.httpVersion];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i];
        const lower = name.toLowerCase();
        if (lower === 'host') continue;
        if (lower === 'authorization' && method === 'basic') continue;
        if (lower === 'cookie') {
          const kept = req.rawHeaders[i + 1]
            .split(';')
            .map((s) => s.trim())
            .filter((s) => s && !s.startsWith(COOKIE_NAME + '='));
          if (kept.length) lines.push(name + ': ' + kept.join('; '));
          continue;
        }
        lines.push(name + ': ' + req.rawHeaders[i + 1]);
      }
      lines.push('Host: ' + targetHost + ':' + targetPort);
      upstream.write(lines.join('\r\n') + '\r\n\r\n');
      if (head && head.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    sockets.add(upstream);
    upstream.on('close', () => {
      sockets.delete(upstream);
      socket.destroy();
    });
    socket.on('close', () => upstream.destroy());
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const { port } = server.address();

  return {
    port,
    url: 'http://127.0.0.1:' + port,
    getRequestCount: () => requestCount,
    setBlockSensitiveFiles: (enabled) => { blockSensitiveFiles = Boolean(enabled); },
    isBlockingSensitiveFiles: () => blockSensitiveFiles,
    getLockoutState: () => ({
      failedAttempts,
      lockLevel,
      locked: lockWaitMs() > 0,
      waitMs: lockWaitMs(),
      attemptsRemaining: attemptsRemaining(),
      lockedUntil: lockWaitMs() > 0 ? lockedUntil : 0
    }),
    close: () =>
      new Promise((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      })
  };
}

module.exports = {
  generatePassword,
  createPasswordProxy,
  createGuardProxy: createPasswordProxy,
  isSensitivePath,
  requireTunnelPassword,
  formatLockWait,
  loginPage,
  PASSWORD_REQUIRED_MESSAGE,
  LOCKOUT_THRESHOLD,
  LOCKOUT_DURATIONS_MS
};

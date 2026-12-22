'use strict';

/**
 * Password gate for shared tunnels.
 *
 * Sits between cloudflared and the dev server: cloudflared points at
 * this proxy (127.0.0.1, ephemeral port), the proxy points at the real
 * target. Visitors get a login page (or can use HTTP Basic Auth with
 * any username); after entering the password they get an HMAC cookie
 * and requests — including WebSocket upgrades for HMR — pass through.
 *
 * Node built-ins only.
 */

const http = require('http');
const net = require('net');
const crypto = require('crypto');

const COOKIE_NAME = 'portway_auth';
const LOGIN_PATH = '/__portway_login';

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

function loginPage(next, error) {
  const errorHtml = error
    ? '<p class="error" role="alert">' + escapeHtml(error) + '</p>'
    : '';
  return (
    '<!DOCTYPE html>\n' +
    '<html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>Password required — Portway</title>' +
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
    '</style></head><body>' +
    '<main class="card">' +
    '<h1><span class="accent">Portway</span> — password required</h1>' +
    '<p>This shared preview is password protected. Enter the password to continue.</p>' +
    errorHtml +
    '<form method="POST" action="' + LOGIN_PATH + '">' +
    '<label for="password">Password</label>' +
    '<input id="password" name="password" type="password" autocomplete="current-password" autofocus required>' +
    '<input type="hidden" name="next" value="' + escapeHtml(sanitizeNext(next)) + '">' +
    '<button type="submit">Unlock</button>' +
    '</form></main></body></html>'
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
 * Create the password proxy.
 *
 * @param {object} options
 * @param {number} options.targetPort
 * @param {string} [options.targetHost='127.0.0.1']
 * @param {string} options.password
 * @returns {Promise<{port:number, url:string, close:Function, getRequestCount:Function}>}
 */
async function createPasswordProxy(options = {}) {
  const { targetPort, targetHost = '127.0.0.1', password } = options;
  if (!targetPort || !Number.isInteger(Number(targetPort))) {
    throw new Error('createPasswordProxy requires a targetPort');
  }
  if (!password) {
    throw new Error('createPasswordProxy requires a password');
  }

  // Per-instance secret: the cookie is an HMAC of a fixed label, so it
  // proves knowledge of the password (via login) without containing it,
  // and dies with the proxy instance.
  const secret = crypto.randomBytes(32);
  const authToken = crypto
    .createHmac('sha256', secret)
    .update('portway-auth:' + password)
    .digest('hex');

  let requestCount = 0;
  const sockets = new Set();

  /** @returns {'cookie'|'basic'|null} */
  function authMethod(req) {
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
      } catch {
        /* malformed Basic header -> unauthenticated */
      }
    }
    return null;
  }

  function sendLogin(res, next, status, error) {
    const body = loginPage(next, error);
    res.writeHead(status, {
      'Content-Type': 'text/html; charset=utf-8',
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
      if (!safeEqual(supplied, password)) {
        sendLogin(res, next, 401, 'Incorrect password. Please try again.');
        return;
      }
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
    // Don't leak Portway's own credentials to the dev server.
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

    if (pathname === LOGIN_PATH) {
      if (req.method === 'POST') {
        handleLogin(req, res);
      } else {
        sendLogin(res, '/', 200, null);
      }
      return;
    }

    const method = authMethod(req);
    if (method) {
      proxyRequest(req, res, method);
      return;
    }

    // Unauthenticated: browsers (and plain GETs) get the login page;
    // explicit JSON API callers get a clean 401.
    const accept = String(req.headers.accept || '');
    if ((req.method === 'GET' || req.method === 'HEAD') &&
        !accept.includes('application/json')) {
      sendLogin(res, req.url, 200, null);
      return;
    }
    res.writeHead(401, {
      'Content-Type': 'application/json; charset=utf-8',
      'WWW-Authenticate': 'Basic realm="Portway"',
      'Cache-Control': 'no-store'
    });
    res.end(JSON.stringify({ error: 'Password required' }));
  });

  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  server.on('upgrade', (req, socket, head) => {
    const method = authMethod(req);
    if (!method) {
      socket.write(
        'HTTP/1.1 401 Unauthorized\r\n' +
          'WWW-Authenticate: Basic realm="Portway"\r\n' +
          'Connection: close\r\n\r\n'
      );
      socket.destroy();
      return;
    }
    requestCount++;
    const upstream = net.connect(Number(targetPort), targetHost, () => {
      // Rebuild the request, swapping Host and dropping Portway creds.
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
    close: () =>
      new Promise((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      })
  };
}

module.exports = {
  generatePassword,
  createPasswordProxy
};

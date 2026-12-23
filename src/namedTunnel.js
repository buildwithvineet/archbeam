'use strict';

/**
 * Named (persistent) Cloudflare tunnels for Archbeam.
 *
 * Quick tunnels get a random trycloudflare URL each run; named
 * tunnels give a stable hostname on the user's own domain. That needs
 * a one-time `cloudflared tunnel login` (drops cert.pem in
 * ~/.cloudflared), then create + DNS route + run.
 *
 * This module only wraps the cloudflared CLI — it never spawns a
 * long-lived tunnel itself; namedTunnelRunArgs() hands main.js the
 * argv to spawn/manage like it does quick tunnels.
 * Node built-ins only.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');

const UUID_RE =
  /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/;

/** Tunnel names: lowercase letters, digits, hyphens; 1-63 chars; start alphanumeric. */
function validateTunnelName(name) {
  if (!name || typeof name !== 'string') {
    return { valid: false, error: 'Tunnel name is required' };
  }
  if (name.length > 63) {
    return { valid: false, error: 'Tunnel name must be 63 characters or fewer' };
  }
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) {
    return {
      valid: false,
      error:
        'Tunnel name must use only lowercase letters, digits and hyphens, and start with a letter or digit'
    };
  }
  return { valid: true };
}

/** Hostnames: a bare FQDN with a dot — no scheme, port, or path. */
function validateHostname(hostname) {
  if (!hostname || typeof hostname !== 'string') {
    return { valid: false, error: 'Hostname is required' };
  }
  const h = hostname.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(h)) {
    return { valid: false, error: 'Enter just the hostname, without https://' };
  }
  if (h.includes('/') || h.includes('\\')) {
    return { valid: false, error: 'Hostname must not contain a path' };
  }
  if (h.includes(':')) {
    return { valid: false, error: 'Hostname must not contain a port' };
  }
  if (h.length > 253) {
    return { valid: false, error: 'Hostname is too long' };
  }
  if (!h.includes('.')) {
    return { valid: false, error: 'Hostname must be a full domain, e.g. app.example.com' };
  }
  const labels = h.split('.');
  for (const label of labels) {
    if (!label || label.length > 63) {
      return { valid: false, error: 'Hostname contains an invalid label' };
    }
    if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label)) {
      return {
        valid: false,
        error: 'Hostname labels must use letters, digits and hyphens, and not start or end with a hyphen'
      };
    }
  }
  const tld = labels[labels.length - 1];
  if (!/^[a-z]{2,}$/i.test(tld)) {
    return { valid: false, error: 'Hostname must end with a valid domain suffix, e.g. .com' };
  }
  return { valid: true };
}

function certPath(homeDir) {
  return path.join(homeDir || os.homedir(), '.cloudflared', 'cert.pem');
}

function loginStatus(homeDir) {
  const p = certPath(homeDir);
  return { loggedIn: fs.existsSync(p), certPath: p };
}

/**
 * Run `cloudflared tunnel login`. It prints a URL the user opens in a
 * browser to authorise a zone; stream output lines to onOutput so the
 * UI can surface that URL. Resolves {code, loggedIn} when the CLI
 * exits; kills the process after 10 minutes.
 */
function login(bin, onOutput, options) {
  const opts = options || {};
  const timeoutMs = opts.timeoutMs || 10 * 60 * 1000;
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(bin, ['tunnel', 'login'], { windowsHide: true });
    } catch (err) {
      reject(err);
      return;
    }

    let settled = false;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);

    const emit = (chunk, state) => {
      state.buffer += chunk.toString('utf8');
      const lines = state.buffer.split(/\r?\n/);
      state.buffer = lines.pop();
      for (const line of lines) {
        if (typeof onOutput === 'function') {
          try { onOutput(line); } catch { /* UI callback errors are not fatal */ }
        }
      }
    };
    const outState = { buffer: '' };
    const errState = { buffer: '' };
    if (child.stdout) child.stdout.on('data', (c) => emit(c, outState));
    if (child.stderr) child.stderr.on('data', (c) => emit(c, errState));

    child.on('error', (err) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      for (const state of [outState, errState]) {
        if (state.buffer && typeof onOutput === 'function') {
          try { onOutput(state.buffer); } catch { /* ignore */ }
        }
      }
      if (!settled) {
        settled = true;
        resolve({
          code: timedOut ? null : code,
          loggedIn: loginStatus(opts.homeDir).loggedIn,
          ...(timedOut ? { timedOut: true } : {})
        });
      }
    });
  });
}

function runCli(bin, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      args,
      { timeout: timeoutMs || 60000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const detail = (stderr || stdout || err.message || '').trim();
          const wrapped = new Error(
            detail || 'cloudflared ' + args.join(' ') + ' failed'
          );
          wrapped.code = err.code;
          wrapped.stdout = stdout || '';
          wrapped.stderr = stderr || '';
          reject(wrapped);
          return;
        }
        resolve({ stdout: stdout || '', stderr: stderr || '' });
      }
    );
  });
}

/**
 * Parse `cloudflared tunnel list` table output:
 *   ID                                   NAME     CREATED               CONNECTIONS
 *   9f2c...-uuid                         my-app   2025-01-02T03:04:05Z  2xIAD
 */
function parseTunnelList(text) {
  const tunnels = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const match = line.match(UUID_RE);
    if (!match) continue;
    const rest = line.slice(match.index + match[0].length).trim();
    const tokens = rest.split(/\s+/).filter(Boolean);
    tunnels.push({
      id: match[0],
      name: tokens[0] || '',
      created: tokens[1] || null
    });
  }
  return tunnels;
}

async function listTunnels(bin) {
  const { stdout, stderr } = await runCli(bin, ['tunnel', 'list']);
  const fromStdout = parseTunnelList(stdout);
  return fromStdout.length ? fromStdout : parseTunnelList(stderr);
}

async function createTunnel(bin, name) {
  const check = validateTunnelName(name);
  if (!check.valid) throw new Error(check.error);
  const { stdout, stderr } = await runCli(bin, ['tunnel', 'create', name]);
  const match = (stdout + '\n' + stderr).match(UUID_RE);
  if (!match) {
    throw new Error(
      'cloudflared did not return a tunnel ID: ' + (stdout + stderr).trim()
    );
  }
  return { id: match[0], name };
}

async function routeDns(bin, tunnel, hostname) {
  const check = validateHostname(hostname);
  if (!check.valid) throw new Error(check.error);
  const { stdout, stderr } = await runCli(bin, [
    'tunnel',
    'route',
    'dns',
    tunnel,
    hostname.trim()
  ]);
  return { ok: true, output: (stdout + stderr).trim() };
}

/** argv for running a named tunnel against a local target. */
function namedTunnelRunArgs(options) {
  const { tunnel, targetUrl } = options || {};
  return ['tunnel', 'run', '--url', targetUrl, tunnel];
}

module.exports = {
  validateTunnelName,
  validateHostname,
  certPath,
  loginStatus,
  login,
  parseTunnelList,
  listTunnels,
  createTunnel,
  routeDns,
  namedTunnelRunArgs
};

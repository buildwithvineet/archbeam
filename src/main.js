const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, Tray, Menu, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn, exec } = require('child_process');
const { detectProjectConfig } = require('./projectDetector');
const portScanner = require('./portScanner');
const cloudflared = require('./cloudflared');
const { createPasswordProxy, generatePassword, requireTunnelPassword } = require('./passwordProxy');
const namedTunnel = require('./namedTunnel');
const updater = require('./updater');
const deltaUpdate = require('./deltaUpdate');

let QRCode = null;
try { QRCode = require('qrcode'); } catch { QRCode = null; }

let mainWindow = null;
let tray = null;
let isQuitting = false;
let closeConfirmed = false;
const MAX_LOGS = 400;
const TRAY_ICON_B64 = 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAjElEQVR4nO3Tuw2AMAwE0NRISAxEw4BMwVSswQLQIYrEOds4fHSFy9y9RE7q+mF/chIBnwRsy1icUIBUbIVAAE2xFlIFaIItCBFgfVrNORjgXVY1wLvdaAYEsJSjOVnAHbdHs6oATzmSR0A4wL2EBLwaMK3zOc0B13IJEQLIlZcQBPxzB8J/QcshgIADck7lssJ81lEAAAAASUVORK5CYII=';

let projects = [];
const runtimeState = new Map();
const quickTunnels = new Map();
const intentionalStops = new Set();
let downloadedUpdatePath = null;
let downloadedUpdateInfo = null; // {path, assetName, version, checksumsUrl, expectedSha256}
let pendingDeltaUpdate = null; // {version, stageDir, files, deletions, installDir}

const DEFAULT_SETTINGS = {
  theme: 'dark',
  accent: '#f2a33c',
  tray: true,
  startWithWindows: false,
  hideNonDevPorts: true,
  hiddenApps: [],
  unhiddenApps: [],
  cloudflaredPromptDismissed: false,
  publicLinkConfirmed: false,
  autoInstallCloudflared: true,
  lastUpdateCheck: 0,
  updateAvailable: null
};
let settings = { ...DEFAULT_SETTINGS };

function userDataDir() { return app.getPath('userData'); }
function projectsFile() { return path.join(userDataDir(), 'projects.json'); }
function settingsFile() { return path.join(userDataDir(), 'settings.json'); }

// One-time migration from the app's previous name: if this install's
// userData has no settings/projects yet but the old folder (sibling
// "Portway") does, copy them over — plus the managed cloudflared in
// bin/ — so an update keeps everything. The old folder is left in
// place; nothing is deleted.
const LEGACY_APP_NAME = 'Portway';
function migrateLegacyUserData() {
  try {
    const dir = userDataDir();
    if (path.basename(dir) === LEGACY_APP_NAME) return;
    const legacyDir = path.join(path.dirname(dir), LEGACY_APP_NAME);
    if (!fs.existsSync(legacyDir)) return;
    fs.mkdirSync(dir, { recursive: true });
    for (const name of ['settings.json', 'projects.json']) {
      const from = path.join(legacyDir, name);
      const to = path.join(dir, name);
      if (!fs.existsSync(to) && fs.existsSync(from)) fs.copyFileSync(from, to);
    }
    const legacyBin = path.join(legacyDir, 'bin');
    const bin = path.join(dir, 'bin');
    if (fs.existsSync(legacyBin)) {
      fs.mkdirSync(bin, { recursive: true });
      for (const name of fs.readdirSync(legacyBin)) {
        const from = path.join(legacyBin, name);
        const to = path.join(bin, name);
        if (!fs.existsSync(to) && fs.statSync(from).isFile()) fs.copyFileSync(from, to);
      }
    }
  } catch { /* migration is best-effort; a fresh start still works */ }
}

function loadSettings() {
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    if (parsed && typeof parsed === 'object') settings = { ...DEFAULT_SETTINGS, ...parsed };
  } catch { settings = { ...DEFAULT_SETTINGS }; }
  return settings;
}
function saveSettings() {
  try {
    fs.mkdirSync(userDataDir(), { recursive: true });
    fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2), 'utf8');
  } catch (err) { console.error('Failed to save settings:', err); }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('settings:updated', settings);
  }
}

function loadProjects() {
  try {
    const parsed = JSON.parse(fs.readFileSync(projectsFile(), 'utf8'));
    if (Array.isArray(parsed)) {
      projects = parsed.map((p) => ({
        restartOnCrash: false,
        passwordEnabled: false,
        password: '',
        blockSensitiveFiles: true,
        namedTunnel: null,
        ...p,
        services: Array.isArray(p.services) && p.services.length > 0
          ? p.services.map((s) => ({ env: '', ...s }))
          : [{ id: 'svc-1', name: 'App', command: p.command || 'npm run dev', cwd: '', env: '' }]
      }));
      return;
    }
  } catch { /* first run */ }
  projects = [];
}
function saveProjects() {
  try {
    fs.mkdirSync(userDataDir(), { recursive: true });
    fs.writeFileSync(projectsFile(), JSON.stringify(projects, null, 2), 'utf8');
  } catch (err) { console.error('Failed to save projects:', err); }
}

function getRuntime(projectId) {
  if (!runtimeState.has(projectId)) {
    runtimeState.set(projectId, {
      services: new Map(),
      tunnelProc: null, tunnelPid: null, tunnelUrl: null,
      tunnelStatus: 'idle', tunnelKind: null,
      proxy: null, passwordProtected: false, blockSensitiveFiles: true,
      startedAt: null, logs: []
    });
  }
  return runtimeState.get(projectId);
}

function timestamp() { return new Date().toTimeString().slice(0, 8); }

function appendLog(projectId, text) {
  const rt = getRuntime(projectId);
  const lines = String(text).split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.length > 0);
  if (!lines.length) return;
  const formatted = lines.map((line) => `[${timestamp()}] ${line}`);
  rt.logs.push(...formatted);
  if (rt.logs.length > MAX_LOGS) rt.logs = rt.logs.slice(rt.logs.length - MAX_LOGS);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('log:appended', { projectId, lines: formatted });
  }
}

function gitBranch(projectPath) {
  try {
    const head = fs.readFileSync(path.join(projectPath, '.git', 'HEAD'), 'utf8').trim();
    const m = head.match(/^ref: refs\/heads\/(.+)$/);
    return m ? m[1] : null;
  } catch { return null; }
}

function serializeProject(p) {
  const rt = getRuntime(p.id);
  const serviceStates = (p.services || []).map((svc) => {
    const s = rt.services.get(svc.id);
    return { ...svc, running: Boolean(s && s.running), pid: s && s.running ? s.pid : null };
  });
  return {
    ...p,
    services: serviceStates,
    running: serviceStates.some((s) => s.running),
    pids: serviceStates.filter((s) => s.running && s.pid).map((s) => s.pid),
    branch: gitBranch(p.path),
    startedAt: rt.startedAt,
    tunnelUrl: rt.tunnelUrl,
    tunnelStatus: rt.tunnelStatus,
    tunnelKind: rt.tunnelKind,
    tunnelPid: rt.tunnelPid,
    passwordProtected: rt.passwordProtected,
    blockSensitiveFiles: rt.tunnelStatus !== 'idle'
      ? rt.blockSensitiveFiles
      : p.blockSensitiveFiles !== false,
    requestCount: rt.proxy && rt.proxy.getRequestCount ? rt.proxy.getRequestCount() : 0,
    logs: rt.logs
  };
}

function broadcastState() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('state:updated', projects.map(serializeProject));
  }
  updateTrayMenu();
}

function killPidTree(pid) {
  return new Promise((resolve) => {
    if (!pid) return resolve();
    if (process.platform === 'win32') {
      exec(`taskkill /pid ${pid} /T /F`, { windowsHide: true }, () => resolve());
    } else {
      try { process.kill(-pid, 'SIGKILL'); } catch {
        try { process.kill(pid, 'SIGKILL'); } catch { /* ignore */ }
      }
      resolve();
    }
  });
}

function parseEnv(envText) {
  if (envText && typeof envText === 'object') return { ...envText };
  const out = {};
  for (const line of String(envText || '').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq > 0) out[t.slice(0, eq).trim()] = t.slice(eq + 1).trim();
  }
  return out;
}

function startService(project, svc) {
  const rt = getRuntime(project.id);
  const existing = rt.services.get(svc.id);
  if (existing && existing.running) return;
  const workingDir = svc.cwd
    ? (path.isAbsolute(svc.cwd) ? svc.cwd : path.join(project.path, svc.cwd))
    : project.path;
  if (!fs.existsSync(workingDir)) {
    appendLog(project.id, `[${svc.name}] error: directory not found: ${workingDir}`);
    return;
  }
  appendLog(project.id, `[${svc.name}] starting: ${svc.command} (in ${workingDir})`);
  const proc = spawn(svc.command, [], {
    cwd: workingDir, shell: true, windowsHide: true,
    env: { ...process.env, ...parseEnv(svc.env), FORCE_COLOR: '0' }
  });
  const svcState = { proc, pid: proc.pid, running: true };
  rt.services.set(svc.id, svcState);
  if (!rt.startedAt) rt.startedAt = Date.now();
  const prefix = project.services.length > 1 ? `[${svc.name}] ` : '';
  const onData = (chunk) => {
    chunk.toString('utf8').split(/\r?\n/).forEach((line) => {
      if (line.trim()) appendLog(project.id, `${prefix}${line}`);
    });
  };
  proc.stdout.on('data', onData);
  proc.stderr.on('data', onData);
  proc.on('error', (err) => {
    appendLog(project.id, `[${svc.name}] failed to start: ${err.message}`);
    svcState.running = false; svcState.pid = null;
    broadcastState();
  });
  proc.on('exit', (code, signal) => {
    const wasRunning = svcState.running;
    svcState.running = false; svcState.pid = null;
    appendLog(project.id, `[${svc.name}] exited (code ${code ?? 'null'}${signal ? `, signal ${signal}` : ''})`);
    const anyRunning = [...rt.services.values()].some((s) => s.running);
    if (!anyRunning) rt.startedAt = null;
    broadcastState();
    const key = `${project.id}:${svc.id}`;
    if (wasRunning && project.restartOnCrash && !intentionalStops.has(key) && !isQuitting) {
      appendLog(project.id, `[${svc.name}] restarting in 2s (restart on crash)`);
      setTimeout(() => {
        const fresh = projects.find((p) => p.id === project.id);
        const freshSvc = fresh && fresh.services.find((s) => s.id === svc.id);
        if (fresh && freshSvc && !intentionalStops.has(key)) startService(fresh, freshSvc);
        broadcastState();
      }, 2000);
    }
  });
}

async function startProject(projectId) {
  const project = projects.find((p) => p.id === projectId);
  if (!project) return;
  for (const svc of project.services) intentionalStops.delete(`${projectId}:${svc.id}`);
  for (const svc of project.services) startService(project, svc);
  broadcastState();
}

async function closeProxy(rt) {
  if (rt.proxy) {
    try { await rt.proxy.close(); } catch { /* ignore */ }
    rt.proxy = null;
  }
  rt.passwordProtected = false;
}

async function terminateTunnel(projectId) {
  const rt = getRuntime(projectId);
  const pid = rt.tunnelPid || (rt.tunnelProc && rt.tunnelProc.pid);
  rt.tunnelProc = null; rt.tunnelPid = null; rt.tunnelUrl = null;
  rt.tunnelStatus = 'idle'; rt.tunnelKind = null;
  await closeProxy(rt);
  if (pid) {
    await killPidTree(pid);
    appendLog(projectId, '[tunnel] terminated');
  }
  broadcastState();
}

async function stopProject(projectId) {
  const project = projects.find((p) => p.id === projectId);
  if (!project) return;
  const rt = getRuntime(projectId);
  for (const svc of project.services) intentionalStops.add(`${projectId}:${svc.id}`);
  if (rt.tunnelStatus !== 'idle') await terminateTunnel(projectId);
  const kills = [];
  for (const [, svcState] of rt.services.entries()) {
    if (svcState.running && svcState.pid) {
      svcState.running = false;
      const pid = svcState.pid;
      svcState.pid = null;
      kills.push(killPidTree(pid));
    }
  }
  await Promise.all(kills);
  rt.startedAt = null;
  appendLog(projectId, 'project stopped');
  broadcastState();
}

async function requireCloudflared() {
  const resolved = await cloudflared.resolveCloudflaredBin(userDataDir());
  if (!resolved || !resolved.found || !resolved.path) {
    throw new Error('cloudflared is not installed. Install it from Settings → cloudflared, or run: winget install --id Cloudflare.cloudflared');
  }
  return resolved.path;
}

// options: {passwordEnabled, password, blockSensitiveFiles, kind: 'quick'|'named'}
async function createTunnel(projectId, options = {}) {
  const project = projects.find((p) => p.id === projectId);
  if (!project) throw new Error('Project not found');
  const kind = options.kind === 'named' ? 'named' : 'quick';
  // Validate the password first, before touching any live tunnel:
  // protection on + no password in the request = refuse outright.
  // (Only fall back to the stored password when the caller did not
  // express a choice at all; an explicitly empty field must not
  // silently reuse an old password or invent a new one.)
  const passwordEnabled = options.passwordEnabled !== undefined
    ? Boolean(options.passwordEnabled) : Boolean(project.passwordEnabled);
  const password = requireTunnelPassword(
    passwordEnabled,
    options.passwordEnabled !== undefined ? options.password : project.password
  );
  const bin = await requireCloudflared();
  const rt = getRuntime(projectId);
  if (rt.tunnelStatus !== 'idle') await terminateTunnel(projectId);

  const anyRunning = project.services.some((s) => {
    const st = rt.services.get(s.id);
    return st && st.running;
  });
  if (!anyRunning) await startProject(projectId);

  const blockSensitiveFiles = options.blockSensitiveFiles !== undefined
    ? Boolean(options.blockSensitiveFiles)
    : project.blockSensitiveFiles !== false;
  if (project.blockSensitiveFiles !== blockSensitiveFiles) {
    project.blockSensitiveFiles = blockSensitiveFiles;
    saveProjects();
  }
  if (passwordEnabled) {
    if (project.password !== password || project.passwordEnabled !== true) {
      project.password = password;
      project.passwordEnabled = true;
      saveProjects();
    }
  } else if (project.passwordEnabled) {
    // Remember the toggle is off (keep the stored password for reuse).
    project.passwordEnabled = false;
    saveProjects();
  }
  // The guard proxy always fronts the tunnel (even with no password
  // and blocking off) so the sensitive-files toggle can be flipped
  // live without restarting the tunnel, and request counting works.
  rt.proxy = await createPasswordProxy({
    targetPort: Number(project.port),
    password: passwordEnabled ? password : undefined,
    blockSensitiveFiles
  });
  rt.passwordProtected = passwordEnabled;
  rt.blockSensitiveFiles = blockSensitiveFiles;
  const targetUrl = rt.proxy.url;
  appendLog(projectId,
    `[tunnel] guard proxy on (password ${passwordEnabled ? 'on' : 'off'}, ` +
    `sensitive files ${blockSensitiveFiles ? 'blocked' : 'allowed'})`);

  let args;
  let publicUrl = null;
  if (kind === 'named') {
    const nt = project.namedTunnel;
    if (!nt || !nt.name || !nt.hostname) {
      await closeProxy(rt);
      throw new Error('Set up your own domain first (Configure → Own domain): log in to Cloudflare, choose a tunnel name and hostname.');
    }
    args = namedTunnel.namedTunnelRunArgs({ tunnel: nt.name, targetUrl });
    publicUrl = `https://${nt.hostname}`;
    appendLog(projectId, `[tunnel] starting named tunnel "${nt.name}" for ${targetUrl} -> ${publicUrl}`);
  } else {
    args = ['tunnel', '--url', targetUrl];
    appendLog(projectId, `[tunnel] starting quick tunnel for ${targetUrl}`);
  }

  rt.tunnelStatus = 'connecting';
  rt.tunnelKind = kind;
  rt.tunnelUrl = publicUrl;
  broadcastState();

  const proc = spawn(bin, args, { windowsHide: true, env: { ...process.env } });
  rt.tunnelProc = proc;
  rt.tunnelPid = proc.pid;
  const urlRegex = /https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/;

  const handleOutput = (chunk) => {
    for (const line of chunk.toString('utf8').split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const match = trimmed.match(urlRegex);
      if (kind === 'quick' && match && rt.tunnelStatus !== 'connected') {
        rt.tunnelUrl = match[0];
        rt.tunnelStatus = 'connected';
        appendLog(projectId, `[tunnel] public link: ${rt.tunnelUrl}`);
        broadcastState();
      } else if (kind === 'named' && /Registered tunnel connection/i.test(trimmed) && rt.tunnelStatus !== 'connected') {
        rt.tunnelStatus = 'connected';
        appendLog(projectId, `[tunnel] connected: ${rt.tunnelUrl}`);
        broadcastState();
      } else if (/ERR|failed|error/i.test(trimmed)) {
        appendLog(projectId, `[tunnel] ${trimmed}`);
      }
    }
  };
  proc.stdout.on('data', handleOutput);
  proc.stderr.on('data', handleOutput);
  proc.on('error', async (err) => {
    appendLog(projectId, `[tunnel] cloudflared error: ${err.message}`);
    rt.tunnelProc = null; rt.tunnelPid = null; rt.tunnelUrl = null;
    rt.tunnelStatus = 'idle'; rt.tunnelKind = null;
    await closeProxy(rt);
    broadcastState();
  });
  proc.on('exit', async (code) => {
    if (rt.tunnelProc === proc) {
      rt.tunnelProc = null; rt.tunnelPid = null; rt.tunnelUrl = null;
      rt.tunnelStatus = 'idle'; rt.tunnelKind = null;
      appendLog(projectId, `[tunnel] cloudflared exited (code ${code ?? 'null'})`);
      await closeProxy(rt);
      broadcastState();
    }
  });
  return serializeProject(project);
}

function parseLocalTarget(rawInput) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return null;
  const barePort = trimmed.replace(/^:/, '');
  if (/^\d{1,5}$/.test(barePort)) {
    const port = parseInt(barePort, 10);
    if (port >= 1 && port <= 65535) return { targetUrl: `http://localhost:${port}`, port };
    return null;
  }
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const parsed = new URL(withProto);
    const port = parsed.port ? parseInt(parsed.port, 10) : (parsed.protocol === 'https:' ? 443 : 80);
    if (!port || port < 1 || port > 65535) return null;
    return { targetUrl: `${parsed.protocol}//${parsed.hostname}:${port}`, port };
  } catch { return null; }
}

function serializeQuickTunnels() {
  return Array.from(quickTunnels.values()).map((qt) => ({
    id: qt.id, targetUrl: qt.targetUrl, port: qt.port,
    tunnelUrl: qt.tunnelUrl, tunnelStatus: qt.tunnelStatus,
    error: qt.error || null,
    passwordProtected: Boolean(qt.password),
    blockSensitiveFiles: qt.blockSensitiveFiles !== false,
    password: qt.password || ''
  }));
}
function broadcastQuickTunnels() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('quickTunnel:updated', serializeQuickTunnels());
  }
  updateTrayMenu();
}

async function terminateQuickTunnel(id) {
  const qt = quickTunnels.get(id);
  if (!qt) return serializeQuickTunnels();
  const pid = qt.tunnelPid || (qt.tunnelProc && qt.tunnelProc.pid);
  quickTunnels.delete(id);
  broadcastQuickTunnels();
  if (qt.proxy) { try { await qt.proxy.close(); } catch { /* ignore */ } }
  if (pid) await killPidTree(pid);
  return serializeQuickTunnels();
}

async function createQuickTunnel(rawInput, options = {}) {
  const parsed = parseLocalTarget(rawInput);
  if (!parsed) throw new Error('Enter a valid port (e.g. 3000) or localhost URL (e.g. http://localhost:3000)');
  const password = requireTunnelPassword(
    Boolean(options.passwordEnabled), options.password
  );
  const bin = await requireCloudflared();
  const { port } = parsed;
  let { targetUrl } = parsed;
  const id = `qt-${port}`;
  if (quickTunnels.has(id)) await terminateQuickTunnel(id);

  const qt = {
    id, targetUrl, port, tunnelProc: null, tunnelPid: null,
    tunnelUrl: null, tunnelStatus: 'connecting', error: null,
    proxy: null, password: '',
    blockSensitiveFiles: options.blockSensitiveFiles !== false
  };
  qt.password = password;
  // Guard proxy always fronts quick tunnels too (see createTunnel).
  qt.proxy = await createPasswordProxy({
    targetPort: port,
    password: qt.password || undefined,
    blockSensitiveFiles: qt.blockSensitiveFiles
  });
  targetUrl = qt.proxy.url;
  qt.targetUrl = `http://localhost:${port}`;
  quickTunnels.set(id, qt);
  broadcastQuickTunnels();

  const proc = spawn(bin, ['tunnel', '--url', targetUrl], { windowsHide: true, env: { ...process.env } });
  qt.tunnelProc = proc;
  qt.tunnelPid = proc.pid;
  const urlRegex = /https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/;
  const handleOutput = (chunk) => {
    for (const line of chunk.toString('utf8').split(/\r?\n/)) {
      const match = line.match(urlRegex);
      if (match && !qt.tunnelUrl) {
        qt.tunnelUrl = match[0];
        qt.tunnelStatus = 'connected';
        broadcastQuickTunnels();
      }
    }
  };
  proc.stdout.on('data', handleOutput);
  proc.stderr.on('data', handleOutput);
  proc.on('error', async (err) => {
    qt.error = err.message;
    qt.tunnelStatus = 'idle';
    qt.tunnelProc = null; qt.tunnelPid = null;
    if (qt.proxy) { try { await qt.proxy.close(); } catch { /* ignore */ } qt.proxy = null; }
    broadcastQuickTunnels();
  });
  proc.on('exit', async () => {
    if (qt.tunnelProc === proc && quickTunnels.get(id) === qt) {
      quickTunnels.delete(id);
      if (qt.proxy) { try { await qt.proxy.close(); } catch { /* ignore */ } }
      broadcastQuickTunnels();
    }
  });
  return serializeQuickTunnels();
}

function activeCounts() {
  let tunnels = 0;
  let runningProjects = 0;
  for (const p of projects) {
    const rt = getRuntime(p.id);
    if (rt.tunnelStatus !== 'idle') tunnels += 1;
    if ([...rt.services.values()].some((s) => s.running)) runningProjects += 1;
  }
  for (const qt of quickTunnels.values()) {
    if (qt.tunnelStatus !== 'idle') tunnels += 1;
  }
  return { tunnels, runningProjects };
}

async function stopAllTunnels() {
  const tasks = [];
  for (const p of projects) {
    const rt = getRuntime(p.id);
    if (rt.tunnelStatus !== 'idle') tasks.push(terminateTunnel(p.id));
  }
  for (const id of Array.from(quickTunnels.keys())) {
    tasks.push(terminateQuickTunnel(id));
  }
  await Promise.all(tasks);
  broadcastState();
  broadcastQuickTunnels();
  return activeCounts();
}

async function cleanupAllProcesses() {
  const tasks = [];
  for (const [, rt] of runtimeState.entries()) {
    if (rt.tunnelPid) tasks.push(killPidTree(rt.tunnelPid));
    for (const [, svc] of rt.services.entries()) {
      if (svc.running && svc.pid) tasks.push(killPidTree(svc.pid));
    }
    if (rt.proxy) tasks.push(rt.proxy.close().catch(() => {}));
    rt.tunnelStatus = 'idle'; rt.tunnelUrl = null; rt.tunnelPid = null; rt.tunnelKind = null;
  }
  for (const [, qt] of quickTunnels.entries()) {
    if (qt.tunnelPid) tasks.push(killPidTree(qt.tunnelPid));
    if (qt.proxy) tasks.push(qt.proxy.close().catch(() => {}));
    qt.tunnelStatus = 'idle'; qt.tunnelUrl = null; qt.tunnelPid = null;
  }
  await Promise.all(tasks);
}

function updateTrayMenu() {
  if (!tray) return;
  const { tunnels, runningProjects } = activeCounts();
  const status = tunnels || runningProjects
    ? `${tunnels} tunnel(s) · ${runningProjects} project(s) running`
    : 'Nothing running';
  tray.setToolTip(`Archbeam — ${status}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: status, enabled: false },
    { type: 'separator' },
    { label: 'Open Archbeam', click: () => showWindow() },
    { type: 'separator' },
    {
      label: 'Quit Archbeam',
      click: async () => {
        const counts = activeCounts();
        if (counts.tunnels || counts.runningProjects) {
          const ok = await confirmClose(counts, false);
          if (!ok) return;
        }
        closeConfirmed = true;
        isQuitting = true;
        await cleanupAllProcesses();
        app.quit();
      }
    }
  ]));
}

function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) { createWindow(); return; }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function appIcon() {
  // Generated at build time by scripts/generate-icon.js and shipped
  // in the app; falls back to the embedded PNG in dev checkouts.
  try {
    const iconPath = path.join(__dirname, 'assets', 'icon.png');
    if (fs.existsSync(iconPath)) {
      const img = nativeImage.createFromPath(iconPath);
      if (!img.isEmpty()) return img;
    }
  } catch { /* fall through */ }
  return nativeImage.createFromDataURL(`data:image/png;base64,${TRAY_ICON_B64}`);
}

function ensureTray() {
  if (tray || !settings.tray) return;
  try {
    const icon = appIcon();
    tray = new Tray(icon);
    tray.on('click', () => showWindow());
    tray.on('double-click', () => showWindow());
    updateTrayMenu();
  } catch (err) { console.error('Tray failed:', err); }
}
function destroyTray() {
  if (tray) { tray.destroy(); tray = null; }
}

// Returns true if user chose to close anyway.
async function confirmClose(counts, offerTray) {
  const parts = [];
  if (counts.tunnels) parts.push(`${counts.tunnels} active tunnel${counts.tunnels === 1 ? '' : 's'}`);
  if (counts.runningProjects) parts.push(`${counts.runningProjects} running project${counts.runningProjects === 1 ? '' : 's'}`);
  const buttons = offerTray
    ? ['Keep running in tray', 'Close anyway', 'Cancel']
    : ['Close anyway', 'Cancel'];
  const result = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    title: 'Close Archbeam?',
    message: `Closing Archbeam will terminate ${parts.join(' and ')}.`,
    detail: 'Your public link(s) will stop working immediately.',
    buttons,
    defaultId: 0,
    cancelId: buttons.length - 1,
    noLink: true
  });
  if (offerTray) {
    if (result.response === 0) { mainWindow.hide(); return false; }
    return result.response === 1;
  }
  return result.response === 0;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320, height: 860, minWidth: 960, minHeight: 640,
    title: 'Archbeam — Local Project Runner & Cloudflare Tunnel',
    autoHideMenuBar: true,
    backgroundColor: '#0a0d10',
    icon: appIcon(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.on('close', async (e) => {
    if (closeConfirmed || isQuitting) return;
    const counts = activeCounts();
    if (!counts.tunnels && !counts.runningProjects) {
      if (settings.tray) { e.preventDefault(); ensureTray(); mainWindow.hide(); }
      return;
    }
    e.preventDefault();
    const ok = await confirmClose(counts, Boolean(settings.tray));
    if (ok) {
      closeConfirmed = true;
      isQuitting = true;
      await cleanupAllProcesses();
      app.quit();
    }
  });
}

async function silentUpdateCheck() {
  const DAY = 24 * 60 * 60 * 1000;
  if (Date.now() - (settings.lastUpdateCheck || 0) < DAY) return;
  try {
    const result = await updater.checkForUpdate(app.getVersion());
    settings.lastUpdateCheck = Date.now();
    settings.updateAvailable = result.updateAvailable
      ? { version: result.latestVersion, url: result.releaseUrl }
      : null;
    saveSettings();
  } catch { /* offline etc. — stay silent */ }
}

app.setName('Archbeam');
if (process.platform === 'win32') {
  // Matches build.appId and the installer shortcut stamp so the
  // taskbar groups/pins Archbeam under its own name and icon instead
  // of "Electron".
  app.setAppUserModelId('com.archbeam.app');
}

// Single instance: a second launch focuses the existing window
// (restoring it from tray/minimised) instead of opening another one,
// so two windows can never fight over projects/tunnels.
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showWindow();
  });
}

app.whenReady().then(() => {
  migrateLegacyUserData();
  loadSettings();
  loadProjects();
  try {
    app.setLoginItemSettings({ openAtLogin: Boolean(settings.startWithWindows), openAsHidden: true });
  } catch { /* non-Windows */ }
  createWindow();
  ensureTray();
  reportPendingUpdateResult();
  setTimeout(silentUpdateCheck, 4000);
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
    else showWindow();
  });
});

app.on('before-quit', async (e) => {
  if (!isQuitting) {
    isQuitting = true;
    e.preventDefault();
    await cleanupAllProcesses();
    app.quit();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !settings.tray) app.quit();
});

// ---------- IPC: projects ----------
ipcMain.handle('projects:list', () => projects.map(serializeProject));

ipcMain.handle('projects:pick-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Select Project Folder', properties: ['openDirectory']
  });
  if (result.canceled || !result.filePaths.length) return null;
  return detectProjectConfig(result.filePaths[0]);
});

ipcMain.handle('projects:detect-path', (_event, folderPath) => {
  if (!folderPath || typeof folderPath !== 'string' || !fs.existsSync(folderPath)) return null;
  const stat = fs.statSync(folderPath);
  return detectProjectConfig(stat.isDirectory() ? folderPath : path.dirname(folderPath));
});

ipcMain.handle('projects:pick-file', async (_event, defaultPath) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Select Script or Entry File',
    defaultPath: defaultPath && fs.existsSync(defaultPath) ? defaultPath : undefined,
    properties: ['openFile']
  });
  if (result.canceled || !result.filePaths.length) return null;
  const filePath = result.filePaths[0];
  const ext = path.extname(filePath).toLowerCase();
  const base = path.basename(filePath);
  let suggestedCommand = `"${base}"`;
  if (ext === '.py') suggestedCommand = `python "${base}"`;
  else if (ext === '.js' || ext === '.mjs' || ext === '.cjs') suggestedCommand = `node "${base}"`;
  else if (ext === '.ts') suggestedCommand = `npx tsx "${base}"`;
  else if (ext === '.ps1') suggestedCommand = `powershell -ExecutionPolicy Bypass -File "${base}"`;
  return { filePath, dirPath: path.dirname(filePath), fileName: base, suggestedCommand };
});

function normalizeServices(services) {
  return services.map((s, idx) => ({
    id: s.id || `svc-${Date.now()}-${idx}`,
    name: (s.name || `Service ${idx + 1}`).trim(),
    command: (s.command || 'npm run dev').trim(),
    cwd: (s.cwd || '').trim(),
    env: typeof s.env === 'string' ? s.env : (s.env && typeof s.env === 'object' ? Object.entries(s.env).map(([k, v]) => `${k}=${v}`).join('\n') : '')
  }));
}

ipcMain.handle('projects:add', async (_event, data) => {
  const id = `${(data.name || 'project').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now()}`;
  const newProject = {
    id,
    name: (data.name || path.basename(data.path) || 'local-project').trim(),
    path: data.path,
    stack: (data.stack || 'Local Project').trim(),
    port: Number(data.port) || 3000,
    restartOnCrash: Boolean(data.restartOnCrash),
    passwordEnabled: Boolean(data.passwordEnabled),
    password: data.password || '',
    blockSensitiveFiles: data.blockSensitiveFiles !== false,
    namedTunnel: data.namedTunnel || null,
    services: Array.isArray(data.services) && data.services.length > 0
      ? normalizeServices(data.services)
      : [{ id: `svc-${Date.now()}`, name: 'App', command: 'npm run dev', cwd: '', env: '' }]
  };
  projects.unshift(newProject);
  saveProjects();
  appendLog(id, `opened folder ${newProject.path}`);
  if (data.autoRun) await startProject(id); else broadcastState();
  return serializeProject(newProject);
});

ipcMain.handle('projects:update', async (_event, data) => {
  const idx = projects.findIndex((p) => p.id === data.id);
  if (idx === -1) return null;
  const existing = projects[idx];
  projects[idx] = {
    ...existing,
    name: (data.name || existing.name).trim(),
    stack: (data.stack || existing.stack).trim(),
    port: Number(data.port) || existing.port,
    restartOnCrash: data.restartOnCrash !== undefined ? Boolean(data.restartOnCrash) : existing.restartOnCrash,
    passwordEnabled: data.passwordEnabled !== undefined ? Boolean(data.passwordEnabled) : existing.passwordEnabled,
    password: data.password !== undefined ? data.password : existing.password,
    blockSensitiveFiles: data.blockSensitiveFiles !== undefined
      ? Boolean(data.blockSensitiveFiles) : existing.blockSensitiveFiles !== false,
    namedTunnel: data.namedTunnel !== undefined ? data.namedTunnel : existing.namedTunnel,
    services: Array.isArray(data.services) && data.services.length > 0
      ? normalizeServices(data.services) : existing.services
  };
  saveProjects();
  broadcastState();
  return serializeProject(projects[idx]);
});

ipcMain.handle('projects:remove', async (_event, id) => {
  await stopProject(id);
  projects = projects.filter((p) => p.id !== id);
  runtimeState.delete(id);
  saveProjects();
  broadcastState();
  return true;
});
ipcMain.handle('projects:start', async (_event, id) => { await startProject(id); return true; });
ipcMain.handle('projects:stop', async (_event, id) => { await stopProject(id); return true; });
ipcMain.handle('projects:clear-logs', (_event, id) => {
  getRuntime(id).logs = [];
  broadcastState();
  return true;
});
ipcMain.handle('projects:export-logs', async (_event, id) => {
  const project = projects.find((p) => p.id === id);
  const rt = getRuntime(id);
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Export logs',
    defaultPath: `${project ? project.name : 'archbeam'}-logs.txt`,
    filters: [{ name: 'Text', extensions: ['txt', 'log'] }]
  });
  if (result.canceled || !result.filePath) return null;
  fs.writeFileSync(result.filePath, rt.logs.join('\n'), 'utf8');
  return result.filePath;
});
ipcMain.handle('projects:open-editor', async (_event, id) => {
  const project = projects.find((p) => p.id === id);
  if (!project) return false;
  return new Promise((resolve) => {
    exec(`code "${project.path}"`, { windowsHide: true }, (err) => {
      if (err) { shell.openPath(project.path).then(() => resolve(true)); }
      else resolve(true);
    });
  });
});

// ---------- IPC: tunnels ----------
ipcMain.handle('tunnel:create', async (_event, id, options) => createTunnel(id, options || {}));
ipcMain.handle('tunnel:terminate', async (_event, id) => { await terminateTunnel(id); return true; });
ipcMain.handle('tunnel:stop-all', async () => stopAllTunnels());
ipcMain.handle('tunnel:set-block-sensitive', async (_event, id, enabled) => {
  const project = projects.find((p) => p.id === id);
  if (!project) return false;
  const value = Boolean(enabled);
  project.blockSensitiveFiles = value;
  saveProjects();
  const rt = getRuntime(id);
  rt.blockSensitiveFiles = value;
  if (rt.proxy && rt.proxy.setBlockSensitiveFiles) {
    rt.proxy.setBlockSensitiveFiles(value);
    appendLog(id, `[tunnel] sensitive files ${value ? 'blocked' : 'allowed'} (live)`);
  }
  broadcastState();
  return true;
});
ipcMain.handle('quickTunnel:list', () => serializeQuickTunnels());
ipcMain.handle('quickTunnel:create', async (_event, input, options) => createQuickTunnel(input, options || {}));
ipcMain.handle('quickTunnel:terminate', async (_event, id) => terminateQuickTunnel(id));

// ---------- IPC: app / settings ----------
ipcMain.handle('app:open-external', async (_event, url) => {
  if (!url || typeof url !== 'string' || !/^https?:\/\//i.test(url)) return false;
  try { await shell.openExternal(url); return true; } catch { return false; }
});
ipcMain.handle('app:copy-text', (_event, text) => {
  if (typeof text !== 'string') return false;
  clipboard.writeText(text);
  return true;
});
ipcMain.handle('app:version', () => app.getVersion());
ipcMain.handle('app:generate-password', () => generatePassword());
ipcMain.handle('app:qr', async (_event, url) => {
  if (!QRCode || !url) return null;
  return QRCode.toDataURL(String(url), { width: 360, margin: 2, color: { dark: '#10151b', light: '#ffffff' } });
});
ipcMain.handle('settings:get', () => settings);
ipcMain.handle('settings:save', (_event, partial) => {
  if (partial && typeof partial === 'object') {
    const clean = { ...partial };
    if ('accent' in clean &&
        !(typeof clean.accent === 'string' && /^#[0-9a-fA-F]{6}$/.test(clean.accent))) {
      clean.accent = DEFAULT_SETTINGS.accent;
    }
    settings = { ...settings, ...clean };
    saveSettings();
    try {
      app.setLoginItemSettings({ openAtLogin: Boolean(settings.startWithWindows), openAsHidden: true });
    } catch { /* ignore */ }
    if (settings.tray) ensureTray(); else destroyTray();
  }
  return settings;
});

// ---------- IPC: ports ----------
ipcMain.handle('ports:scan', async () => {
  return portScanner.scanActivePorts({
    projectPorts: projects.map((p) => Number(p.port)).filter(Boolean),
    hiddenApps: settings.hiddenApps || [],
    unhiddenApps: settings.unhiddenApps || []
  });
});
ipcMain.handle('ports:set-visibility', (_event, key, hidden) => {
  const k = String(key || '').toLowerCase();
  if (!k) return settings;
  const hiddenApps = new Set(settings.hiddenApps || []);
  const unhiddenApps = new Set(settings.unhiddenApps || []);
  if (hidden) { hiddenApps.add(k); unhiddenApps.delete(k); }
  else { unhiddenApps.add(k); hiddenApps.delete(k); }
  settings.hiddenApps = [...hiddenApps];
  settings.unhiddenApps = [...unhiddenApps];
  saveSettings();
  return settings;
});

// ---------- IPC: cloudflared ----------
function sendCloudflaredProgress(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('cloudflared:progress', payload);
  }
}
ipcMain.handle('cloudflared:status', async () => cloudflared.getStatus(userDataDir()));
ipcMain.handle('cloudflared:install', async () => {
  const result = await cloudflared.installOrUpdate(userDataDir(), sendCloudflaredProgress);
  return { ...result, status: await cloudflared.getStatus(userDataDir()) };
});
ipcMain.handle('cloudflared:update', async () => {
  const result = await cloudflared.installOrUpdate(userDataDir(), sendCloudflaredProgress);
  return { ...result, status: await cloudflared.getStatus(userDataDir()) };
});
ipcMain.handle('cloudflared:check-update', async () => {
  const status = await cloudflared.getStatus(userDataDir());
  const latest = await cloudflared.checkLatest(status.version);
  return { currentVersion: status.version, ...latest };
});

// ---------- IPC: app updates ----------
ipcMain.handle('update:check', async () => {
  const result = await updater.checkForUpdate(app.getVersion());
  settings.lastUpdateCheck = Date.now();
  settings.updateAvailable = result.updateAvailable
    ? { version: result.latestVersion, url: result.releaseUrl } : null;
  saveSettings();
  return result;
});

function sendUpdateProgress(p) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('update:progress', p);
  }
}

// Installed (non-portable) layout: Archbeam.exe + Uninstall.exe +
// resources/app.asar side by side, and not the portable self-extract.
function installedLayout() {
  if (process.env.PORTABLE_EXECUTABLE_DIR) return null;
  const installDir = path.dirname(process.execPath);
  const asar = path.join(installDir, 'resources', 'app.asar');
  const uninstaller = path.join(installDir, 'Uninstall.exe');
  if (!app.isPackaged || !fs.existsSync(asar) || !fs.existsSync(uninstaller)) return null;
  return { installDir };
}

function verifyOptionsFor(asset, result) {
  return {
    assetName: asset.name,
    expectedSha256: asset.digest || undefined,
    checksumsUrl: result.checksums ? result.checksums.url : undefined
  };
}

function requireChecksumSource(asset, result) {
  const opts = verifyOptionsFor(asset, result);
  if (!opts.expectedSha256 && !opts.checksumsUrl) {
    throw new Error('The latest release has no published SHA-256 checksums, so Archbeam will not download the update automatically. Download it from the GitHub release page instead.');
  }
  return opts;
}

/**
 * Try the delta path: verified manifest -> hash installed payload ->
 * plan -> verified delta zip -> staged, hash-checked files.
 * Returns a pendingDeltaUpdate, or null when delta is not possible
 * (caller falls back to the full installer). Throws only on
 * verification failures, which must not silently fall back.
 */
async function tryStageDeltaUpdate(result) {
  const layout = installedLayout();
  if (!layout || !result.manifest || !result.delta) return null;

  const stageRoot = path.join(userDataDir(), 'update-stage');
  const manifestPath = path.join(stageRoot, result.manifest.name);
  await updater.downloadUpdate(
    result.manifest.url, manifestPath, null,
    requireChecksumSource(result.manifest, result));
  const manifest = deltaUpdate.parseManifest(
    await fs.promises.readFile(manifestPath, 'utf8'));
  if (manifest.version && manifest.version !== result.latestVersion) return null;

  const installed = await deltaUpdate.hashInstalledFiles(layout.installDir, manifest);
  const plan = deltaUpdate.planDelta(manifest, installed);
  if (!plan.eligible) return null;

  const deltaZipPath = path.join(stageRoot, result.delta.name);
  const downloaded = await updater.downloadUpdate(
    result.delta.url, deltaZipPath, sendUpdateProgress,
    requireChecksumSource(result.delta, result));
  const stageDir = path.join(stageRoot, 'files-' + result.latestVersion);
  await deltaUpdate.stageDeltaFiles(deltaZipPath, plan, stageDir);
  return {
    version: result.latestVersion,
    stageDir,
    installDir: layout.installDir,
    files: plan.changed.map((f) => ({ path: f.path, sha256: f.sha256 })),
    deletions: plan.deletions,
    downloadSize: downloaded.size
  };
}

ipcMain.handle('update:download', async () => {
  const result = await updater.checkForUpdate(app.getVersion());
  if (!result.updateAvailable || !result.asset) throw new Error('No update available to download.');
  pendingDeltaUpdate = null;
  downloadedUpdatePath = null;
  downloadedUpdateInfo = null;

  // Delta first: only the changed app files (a few MB) instead of
  // the full installer, when the Electron runtime is unchanged.
  try {
    const staged = await tryStageDeltaUpdate(result);
    if (staged) {
      pendingDeltaUpdate = staged;
      return {
        kind: 'delta', size: staged.downloadSize,
        version: result.latestVersion, verified: true
      };
    }
  } catch (err) {
    // Verification failures are fatal; anything else (missing asset,
    // malformed manifest) falls back to the full installer.
    if (/SHA-256|verification/i.test(err.message)) throw err;
  }

  const dest = path.join(app.getPath('downloads'), result.asset.name);
  const verifyOptions = requireChecksumSource(result.asset, result);
  const downloaded = await updater.downloadUpdate(
    result.asset.url, dest, sendUpdateProgress, verifyOptions);
  if (result.asset.size && downloaded.size !== result.asset.size) {
    await fs.promises.unlink(downloaded.path).catch(() => {});
    throw new Error(`Downloaded file size (${downloaded.size}) does not match the release asset (${result.asset.size}). Please try again.`);
  }
  downloadedUpdatePath = downloaded.path;
  downloadedUpdateInfo = {
    path: downloaded.path,
    assetName: result.asset.name,
    version: result.latestVersion,
    checksumsUrl: verifyOptions.checksumsUrl || null,
    expectedSha256: verifyOptions.expectedSha256 || null,
    sha256: downloaded.sha256
  };
  return {
    kind: 'full', path: downloaded.path, size: downloaded.size,
    version: result.latestVersion, verified: downloaded.verified,
    sha256: downloaded.sha256
  };
});

ipcMain.handle('update:verify', async () => {
  if (pendingDeltaUpdate) {
    return {
      ok: true, found: true, file: null, version: pendingDeltaUpdate.version,
      message: 'Verified — the update files match the official GitHub release checksums.'
    };
  }
  if (downloadedUpdateInfo && fs.existsSync(downloadedUpdateInfo.path)) {
    const result = await updater.verifyDownloadedUpdate(downloadedUpdateInfo.path, {
      assetName: downloadedUpdateInfo.assetName,
      expectedSha256: downloadedUpdateInfo.expectedSha256 || undefined,
      checksumsUrl: downloadedUpdateInfo.checksumsUrl || undefined
    });
    return {
      ...result,
      file: downloadedUpdateInfo.assetName,
      version: downloadedUpdateInfo.version,
      message: result.ok
        ? 'Verified — this download matches the official GitHub release checksum.'
        : result.found
          ? 'Checksum mismatch — this file does not match the official release. Do not run it; download it again.'
          : 'No published checksum found for this download in the official release.'
    };
  }
  const latest = await updater.checkForUpdate(app.getVersion());
  const available = Boolean(latest.checksums || (latest.asset && latest.asset.digest));
  return {
    ok: false,
    found: available,
    file: null,
    version: latest.latestVersion,
    message: available
      ? `No update downloaded yet. Archbeam v${latest.latestVersion} publishes SHA-256 checksums — downloads are verified automatically, and you can re-check here after downloading.`
      : 'No update downloaded yet, and the latest release does not publish SHA-256 checksums to verify against.'
  };
});

function updateResultPath() {
  return path.join(userDataDir(), 'update-result.json');
}

// After a silent update the helper/installer relaunches Archbeam and
// leaves a result file; surface failures instead of failing silently.
function reportPendingUpdateResult() {
  let result = null;
  try {
    result = JSON.parse(fs.readFileSync(updateResultPath(), 'utf8'));
    fs.unlinkSync(updateResultPath());
  } catch { return; }
  if (!result || result.ok) return;
  dialog.showMessageBox(mainWindow, {
    type: 'warning',
    title: 'Archbeam update did not finish',
    message: `The update to Archbeam ${result.version || ''} could not be applied, so your previous version was kept.`,
    detail: result.error ? String(result.error) : 'Please try updating again from Settings → Updates.',
    buttons: ['OK'],
    noLink: true
  }).catch(() => {});
}

async function confirmUpdateRestart() {
  const counts = activeCounts();
  if (!counts.tunnels && !counts.runningProjects) return true;
  const parts = [];
  if (counts.tunnels) parts.push(`${counts.tunnels} active tunnel${counts.tunnels === 1 ? '' : 's'}`);
  if (counts.runningProjects) parts.push(`${counts.runningProjects} running project${counts.runningProjects === 1 ? '' : 's'}`);
  const result = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    title: 'Restart Archbeam to update?',
    message: `Updating will close Archbeam and terminate ${parts.join(' and ')}.`,
    detail: 'Archbeam will reopen automatically when the update is installed.',
    buttons: ['Update and restart', 'Cancel'],
    defaultId: 0,
    cancelId: 1,
    noLink: true
  });
  return result.response === 0;
}

async function quitForUpdate() {
  closeConfirmed = true;
  isQuitting = true;
  await cleanupAllProcesses();
  app.quit();
}

/**
 * One-click silent update: quit, apply/install with no installer
 * window, relaunch automatically. Delta updates run the apply
 * helper (copied out of the install folder, run as Node via the
 * Electron binary); full updates run Setup with /S --launch.
 */
ipcMain.handle('update:install', async () => {
  if (!pendingDeltaUpdate && !downloadedUpdatePath) {
    throw new Error('Download the update first.');
  }
  if (!(await confirmUpdateRestart())) return { started: false };

  if (pendingDeltaUpdate) {
    const pending = pendingDeltaUpdate;
    const stageRoot = path.join(userDataDir(), 'update-stage');
    await fs.promises.mkdir(stageRoot, { recursive: true });
    // The helper must live outside the install folder (its own files
    // are about to be replaced) and outside the asar.
    const helperPath = path.join(stageRoot, 'deltaApply.js');
    const checksumPath = path.join(stageRoot, 'checksum.js');
    const deltaModulePath = path.join(stageRoot, 'deltaUpdate.js');
    // Read+write instead of copyFile: __dirname is inside app.asar in
    // packaged builds, where copyFile is not reliable.
    for (const [src, dest] of [
      ['deltaApply.js', helperPath],
      ['checksum.js', checksumPath],
      ['deltaUpdate.js', deltaModulePath]
    ]) {
      const code = await fs.promises.readFile(path.join(__dirname, src));
      await fs.promises.writeFile(dest, code);
    }
    const logPath = path.join(userDataDir(), 'update.log');
    const startedPath = path.join(stageRoot, 'helper-started.txt');
    await fs.promises.rm(startedPath, { force: true }).catch(() => {});
    const config = {
      installDir: pending.installDir,
      stageDir: pending.stageDir,
      backupDir: path.join(stageRoot, 'backup-' + pending.version),
      resultPath: updateResultPath(),
      logPath,
      startedPath,
      relaunchExe: process.execPath,
      waitPid: process.pid,
      version: pending.version,
      files: pending.files,
      deletions: pending.deletions
    };
    const configPath = path.join(stageRoot, 'apply-config.json');
    await fs.promises.writeFile(configPath, JSON.stringify(config, null, 2), 'utf8');
    const logUpdate = (message) => {
      try {
        fs.appendFileSync(logPath,
          new Date().toISOString() + ' [app] ' + message + '\n', 'utf8');
      } catch { /* ignore */ }
    };
    logUpdate('restart-to-update delta v' + pending.version +
      ' installDir=' + pending.installDir + ' exe=' + process.execPath);
    const child = spawn(process.execPath, [helperPath, configPath], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      cwd: stageRoot,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
    });
    let spawnError = null;
    child.on('error', (err) => {
      spawnError = err;
      logUpdate('helper spawn error: ' + err.message);
    });
    child.unref();
    // Handshake: only quit once the helper proves it is running.
    // If it never starts, stay open and tell the user instead of
    // closing with no update and no explanation.
    const deadline = Date.now() + 8000;
    let helperStarted = false;
    while (Date.now() < deadline) {
      if (spawnError) break;
      if (fs.existsSync(startedPath)) { helperStarted = true; break; }
      await new Promise((r) => setTimeout(r, 200));
    }
    logUpdate('helper handshake started=' + helperStarted +
      (spawnError ? ' spawnError=' + spawnError.message : ''));
    if (!helperStarted) {
      throw new Error(
        'The update helper could not start, so Archbeam was not closed. ' +
        'Please download the latest installer from the website and run it once. ' +
        '(Details were written to update.log in the Archbeam data folder.)');
    }
    await quitForUpdate();
    return { started: true, kind: 'delta' };
  }

  // Full installer, silent + relaunch. Re-verify right before running.
  if (downloadedUpdateInfo) {
    const result = await updater.verifyDownloadedUpdate(downloadedUpdateInfo.path, {
      assetName: downloadedUpdateInfo.assetName,
      expectedSha256: downloadedUpdateInfo.expectedSha256 || undefined,
      checksumsUrl: downloadedUpdateInfo.checksumsUrl || undefined
    });
    if (!result.ok) {
      throw new Error('The downloaded update no longer matches the official release checksum, so Archbeam will not install it. Please download it again.');
    }
  }
  const layout = installedLayout();
  const args = ['/S', '--launch'];
  if (layout) args.push('--dir=' + layout.installDir);
  const child = spawn(downloadedUpdatePath, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: true
  });
  child.unref();
  await quitForUpdate();
  return { started: true, kind: 'full' };
});

// ---------- IPC: named tunnels ----------
ipcMain.handle('named:login-status', () => namedTunnel.loginStatus());
ipcMain.handle('named:login', async () => {
  const bin = await requireCloudflared();
  return namedTunnel.login(bin, (line) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('named:output', line);
    }
  });
});
ipcMain.handle('named:list', async () => {
  const bin = await requireCloudflared();
  return namedTunnel.listTunnels(bin);
});
ipcMain.handle('named:setup', async (_event, { projectId, name, hostname } = {}) => {
  const nameCheck = namedTunnel.validateTunnelName(name || '');
  if (!nameCheck.valid) throw new Error(nameCheck.error || 'Invalid tunnel name');
  const hostCheck = namedTunnel.validateHostname(hostname || '');
  if (!hostCheck.valid) throw new Error(hostCheck.error || 'Invalid hostname');
  const status = namedTunnel.loginStatus();
  if (!status.loggedIn) throw new Error('Log in to Cloudflare first (this opens your browser).');
  const bin = await requireCloudflared();
  const output = [];
  try {
    const created = await namedTunnel.createTunnel(bin, name);
    output.push(`Created tunnel ${created.name} (${created.id})`);
  } catch (err) {
    if (/already exists/i.test(err.message)) output.push(`Tunnel "${name}" already exists — reusing it.`);
    else throw err;
  }
  const routed = await namedTunnel.routeDns(bin, name, hostname);
  output.push(routed.output || `DNS route created: ${hostname} -> tunnel ${name}`);
  const project = projects.find((p) => p.id === projectId);
  if (project) {
    project.namedTunnel = { name, hostname };
    saveProjects();
    appendLog(projectId, `[tunnel] own domain ready: https://${hostname}`);
    broadcastState();
  }
  return { name, hostname, output };
});
ipcMain.handle('named:start', async (_event, id, options) => createTunnel(id, { ...(options || {}), kind: 'named' }));
ipcMain.handle('named:stop', async (_event, id) => { await terminateTunnel(id); return true; });

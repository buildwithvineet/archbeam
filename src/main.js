const { app, BrowserWindow, ipcMain, dialog, shell, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn, exec } = require('child_process');
const { detectProjectConfig } = require('./projectDetector');

let mainWindow = null;
const MAX_LOGS = 250;

// Persisted project definitions
let projects = [];

// Live runtime state keyed by project id
// { services: Map<serviceId, { proc, pid, running }>, tunnelProc, tunnelPid, tunnelUrl, tunnelStatus, logs: string[] }
const runtimeState = new Map();

// Live quick tunnels (created from direct localhost/port input or detected active ports)
// Map<id, { id, targetUrl, port, tunnelProc, tunnelPid, tunnelUrl, tunnelStatus, error }>
const quickTunnels = new Map();

function getDataFilePath() {
  return path.join(app.getPath('userData'), 'projects.json');
}

function loadProjects() {
  try {
    const file = getDataFilePath();
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(parsed)) {
        projects = parsed.map((p) => ({
          ...p,
          services: Array.isArray(p.services) && p.services.length > 0
            ? p.services
            : [{ id: 'svc-1', name: 'App', command: p.command || 'npm run dev', cwd: '' }]
        }));
        return;
      }
    }
  } catch (err) {
    console.error('Failed to load projects:', err);
  }
  projects = [];
}

function saveProjects() {
  try {
    const file = getDataFilePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(projects, null, 2), 'utf8');
  } catch (err) {
    console.error('Failed to save projects:', err);
  }
}

function getRuntime(projectId) {
  if (!runtimeState.has(projectId)) {
    runtimeState.set(projectId, {
      services: new Map(),
      tunnelProc: null,
      tunnelPid: null,
      tunnelUrl: null,
      tunnelStatus: 'idle', // 'idle' | 'connecting' | 'connected'
      logs: []
    });
  }
  return runtimeState.get(projectId);
}

function timestamp() {
  const now = new Date();
  return now.toTimeString().slice(0, 8);
}

function appendLog(projectId, text) {
  const rt = getRuntime(projectId);
  const lines = String(text)
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.length > 0);

  if (lines.length === 0) return;

  const formatted = lines.map((line) => `[${timestamp()}] ${line}`);
  rt.logs.push(...formatted);
  if (rt.logs.length > MAX_LOGS) {
    rt.logs = rt.logs.slice(rt.logs.length - MAX_LOGS);
  }

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('log:appended', { projectId, lines: formatted });
  }
}

function serializeProject(p) {
  const rt = getRuntime(p.id);
  const serviceStates = (p.services || []).map((svc) => {
    const s = rt.services.get(svc.id);
    return {
      ...svc,
      running: Boolean(s && s.running),
      pid: s && s.running ? s.pid : null
    };
  });

  const running = serviceStates.some((s) => s.running);
  const pids = serviceStates.filter((s) => s.running && s.pid).map((s) => s.pid);

  return {
    ...p,
    services: serviceStates,
    running,
    pids,
    tunnelUrl: rt.tunnelUrl,
    tunnelStatus: rt.tunnelStatus,
    tunnelPid: rt.tunnelPid,
    logs: rt.logs
  };
}

function broadcastState() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('state:updated', projects.map(serializeProject));
  }
}

function killPidTree(pid) {
  return new Promise((resolve) => {
    if (!pid) return resolve();
    if (process.platform === 'win32') {
      exec(`taskkill /pid ${pid} /T /F`, { windowsHide: true }, () => resolve());
    } else {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // ignore
        }
      }
      resolve();
    }
  });
}

function resolveCloudflaredBin() {
  const candidates = [
    'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
    'C:\\Program Files\\cloudflared\\cloudflared.exe',
    path.join(process.env.LOCALAPPDATA || '', 'cloudflared', 'cloudflared.exe')
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return 'cloudflared';
}

function startService(project, svc) {
  const rt = getRuntime(project.id);
  const existing = rt.services.get(svc.id);
  if (existing && existing.running) return;

  const workingDir = svc.cwd
    ? path.isAbsolute(svc.cwd)
      ? svc.cwd
      : path.join(project.path, svc.cwd)
    : project.path;

  if (!fs.existsSync(workingDir)) {
    appendLog(project.id, `[${svc.name}] error: directory not found: ${workingDir}`);
    return;
  }

  appendLog(project.id, `[${svc.name}] starting: ${svc.command} (in ${workingDir})`);

  const proc = spawn(svc.command, [], {
    cwd: workingDir,
    shell: true,
    windowsHide: true,
    env: { ...process.env, FORCE_COLOR: '0' }
  });

  const svcState = { proc, pid: proc.pid, running: true };
  rt.services.set(svc.id, svcState);

  const prefix = project.services.length > 1 ? `[${svc.name}] ` : '';

  proc.stdout.on('data', (chunk) => {
    const text = chunk.toString('utf8');
    text.split(/\r?\n/).forEach((line) => {
      if (line.trim()) appendLog(project.id, `${prefix}${line}`);
    });
  });

  proc.stderr.on('data', (chunk) => {
    const text = chunk.toString('utf8');
    text.split(/\r?\n/).forEach((line) => {
      if (line.trim()) appendLog(project.id, `${prefix}${line}`);
    });
  });

  proc.on('error', (err) => {
    appendLog(project.id, `[${svc.name}] failed to start: ${err.message}`);
    svcState.running = false;
    svcState.pid = null;
    broadcastState();
  });

  proc.on('exit', (code, signal) => {
    svcState.running = false;
    svcState.pid = null;
    appendLog(project.id, `[${svc.name}] exited (code ${code ?? 'null'}${signal ? `, signal ${signal}` : ''})`);
    broadcastState();
  });
}

async function startProject(projectId) {
  const project = projects.find((p) => p.id === projectId);
  if (!project) return;

  for (const svc of project.services) {
    startService(project, svc);
  }
  broadcastState();
}

async function terminateTunnel(projectId) {
  const rt = getRuntime(projectId);
  const pid = rt.tunnelPid || (rt.tunnelProc && rt.tunnelProc.pid);
  if (pid) {
    rt.tunnelProc = null;
    rt.tunnelPid = null;
    rt.tunnelUrl = null;
    rt.tunnelStatus = 'idle';
    await killPidTree(pid);
    appendLog(projectId, 'cloudflared - tunnel terminated');
    broadcastState();
  } else {
    rt.tunnelProc = null;
    rt.tunnelPid = null;
    rt.tunnelUrl = null;
    rt.tunnelStatus = 'idle';
    broadcastState();
  }
}

async function stopProject(projectId) {
  const project = projects.find((p) => p.id === projectId);
  if (!project) return;

  const rt = getRuntime(projectId);
  if (rt.tunnelStatus !== 'idle') {
    await terminateTunnel(projectId);
  }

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
  appendLog(projectId, 'project stopped');
  broadcastState();
}

async function createTunnel(projectId) {
  const project = projects.find((p) => p.id === projectId);
  if (!project) return;

  const rt = getRuntime(projectId);

  // If tunnel already active or connecting, terminate first so user can recreate cleanly
  if (rt.tunnelStatus !== 'idle') {
    await terminateTunnel(projectId);
  }

  // Auto-start project services if not already running
  const anyRunning = project.services.some((s) => {
    const st = rt.services.get(s.id);
    return st && st.running;
  });
  if (!anyRunning) {
    await startProject(projectId);
  }

  const bin = resolveCloudflaredBin();
  const targetUrl = `http://localhost:${project.port}`;
  appendLog(projectId, `cloudflared - starting tunnel for ${targetUrl}`);

  rt.tunnelStatus = 'connecting';
  rt.tunnelUrl = null;
  broadcastState();

  const proc = spawn(bin, ['tunnel', '--url', targetUrl], {
    windowsHide: true,
    env: { ...process.env }
  });

  rt.tunnelProc = proc;
  rt.tunnelPid = proc.pid;

  const urlRegex = /https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/;

  const handleOutput = (chunk) => {
    const text = chunk.toString('utf8');
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      const match = trimmed.match(urlRegex);
      if (match && !rt.tunnelUrl) {
        rt.tunnelUrl = match[0];
        rt.tunnelStatus = 'connected';
        appendLog(projectId, `cloudflared - registered tunnel ${rt.tunnelUrl}`);
        broadcastState();
      } else if (trimmed.includes('ERR') || trimmed.includes('failed')) {
        appendLog(projectId, `cloudflared - ${trimmed}`);
      }
    }
  };

  proc.stdout.on('data', handleOutput);
  proc.stderr.on('data', handleOutput);

  proc.on('error', (err) => {
    appendLog(projectId, `cloudflared error: ${err.message}`);
    rt.tunnelProc = null;
    rt.tunnelPid = null;
    rt.tunnelUrl = null;
    rt.tunnelStatus = 'idle';
    broadcastState();
  });

  proc.on('exit', (code) => {
    if (rt.tunnelProc === proc) {
      rt.tunnelProc = null;
      rt.tunnelPid = null;
      rt.tunnelUrl = null;
      rt.tunnelStatus = 'idle';
      appendLog(projectId, `cloudflared - process exited (code ${code ?? 'null'})`);
      broadcastState();
    }
  });
}

async function cleanupAllProcesses() {
  const tasks = [];
  for (const [, rt] of runtimeState.entries()) {
    if (rt.tunnelPid) {
      tasks.push(killPidTree(rt.tunnelPid));
    }
    for (const [, svc] of rt.services.entries()) {
      if (svc.running && svc.pid) {
        tasks.push(killPidTree(svc.pid));
      }
    }
    rt.tunnelStatus = 'idle';
    rt.tunnelUrl = null;
    rt.tunnelPid = null;
  }
  for (const [, qt] of quickTunnels.entries()) {
    if (qt.tunnelPid) {
      tasks.push(killPidTree(qt.tunnelPid));
    }
    qt.tunnelStatus = 'idle';
    qt.tunnelUrl = null;
    qt.tunnelPid = null;
  }
  await Promise.all(tasks);
}

function parseLocalTarget(rawInput) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return null;

  // Bare port number like "3000" or ":3000"
  const barePort = trimmed.replace(/^:/, '');
  if (/^\d{1,5}$/.test(barePort)) {
    const port = parseInt(barePort, 10);
    if (port >= 1 && port <= 65535) {
      return { targetUrl: `http://localhost:${port}`, port };
    }
    return null;
  }

  // URL with or without protocol
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const parsed = new URL(withProto);
    const port = parsed.port
      ? parseInt(parsed.port, 10)
      : parsed.protocol === 'https:'
        ? 443
        : 80;
    if (!port || port < 1 || port > 65535) return null;
    return { targetUrl: `${parsed.protocol}//${parsed.hostname}:${port}`, port };
  } catch {
    return null;
  }
}

function serializeQuickTunnels() {
  return Array.from(quickTunnels.values()).map((qt) => ({
    id: qt.id,
    targetUrl: qt.targetUrl,
    port: qt.port,
    tunnelUrl: qt.tunnelUrl,
    tunnelStatus: qt.tunnelStatus,
    error: qt.error || null
  }));
}

function broadcastQuickTunnels() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('quickTunnel:updated', serializeQuickTunnels());
  }
}

async function terminateQuickTunnel(id) {
  const qt = quickTunnels.get(id);
  if (!qt) return;
  const pid = qt.tunnelPid || (qt.tunnelProc && qt.tunnelProc.pid);
  quickTunnels.delete(id);
  broadcastQuickTunnels();
  if (pid) {
    await killPidTree(pid);
  }
}

async function createQuickTunnel(rawInput) {
  const parsed = parseLocalTarget(rawInput);
  if (!parsed) {
    throw new Error('Enter a valid port (e.g. 3000) or localhost URL (e.g. http://localhost:3000)');
  }

  const { targetUrl, port } = parsed;
  const id = `qt-${port}`;

  if (quickTunnels.has(id)) {
    await terminateQuickTunnel(id);
  }

  const bin = resolveCloudflaredBin();
  const qt = {
    id,
    targetUrl,
    port,
    tunnelProc: null,
    tunnelPid: null,
    tunnelUrl: null,
    tunnelStatus: 'connecting',
    error: null
  };
  quickTunnels.set(id, qt);
  broadcastQuickTunnels();

  const proc = spawn(bin, ['tunnel', '--url', targetUrl], {
    windowsHide: true,
    env: { ...process.env }
  });
  qt.tunnelProc = proc;
  qt.tunnelPid = proc.pid;

  const urlRegex = /https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/;
  const handleOutput = (chunk) => {
    const lines = chunk.toString('utf8').split(/\r?\n/);
    for (const line of lines) {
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

  proc.on('error', (err) => {
    qt.error = err.message;
    qt.tunnelStatus = 'idle';
    qt.tunnelProc = null;
    qt.tunnelPid = null;
    broadcastQuickTunnels();
  });

  proc.on('exit', () => {
    if (qt.tunnelProc === proc) {
      quickTunnels.delete(id);
      broadcastQuickTunnels();
    }
  });

  return serializeQuickTunnels();
}

function execAsync(cmd) {
  return new Promise((resolve) => {
    exec(cmd, { windowsHide: true, maxBuffer: 2 * 1024 * 1024 }, (_err, stdout) => {
      resolve(stdout || '');
    });
  });
}

async function scanActivePorts() {
  if (process.platform !== 'win32') return [];

  const [netstatOut, tasklistOut] = await Promise.all([
    execAsync('netstat -ano -p TCP'),
    execAsync('tasklist /FO CSV /NH')
  ]);

  const pidToName = new Map();
  for (const line of tasklistOut.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^"([^"]+)","(\d+)"/);
    if (match) {
      pidToName.set(parseInt(match[2], 10), match[1]);
    }
  }

  const ignoredProcs = new Set([
    'system',
    'idle',
    'svchost.exe',
    'lsass.exe',
    'services.exe',
    'wininit.exe',
    'spoolsv.exe',
    'csrss.exe',
    'smss.exe',
    'registry',
    'memory compression',
    'cloudflared.exe',
    'portway.exe',
    'electron.exe'
  ]);
  const ignoredPorts = new Set([135, 445, 5040, 7680]);
  const portMap = new Map();

  for (const line of netstatOut.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 5) continue;
    const proto = parts[0];
    const localAddr = parts[1];
    const state = parts[3];
    const pid = parseInt(parts[4], 10);

    if (proto !== 'TCP' || state !== 'LISTENING' || !pid) continue;

    const portMatch = localAddr.match(/:(\d+)$/);
    if (!portMatch) continue;
    const port = parseInt(portMatch[1], 10);
    if (!port || ignoredPorts.has(port)) continue;

    const procName = pidToName.get(pid) || `PID ${pid}`;
    if (ignoredProcs.has(procName.toLowerCase())) continue;

    if (!portMap.has(port)) {
      portMap.set(port, {
        port,
        pid,
        processName: procName
      });
    }
  }

  return Array.from(portMap.values()).sort((a, b) => a.port - b.port);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: 'Portway — Local Project Runner & Cloudflare Tunnel',
    autoHideMenuBar: true,
    backgroundColor: '#F6FAF9',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(() => {
  loadProjects();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

let isQuitting = false;
app.on('before-quit', async (e) => {
  if (!isQuitting) {
    isQuitting = true;
    e.preventDefault();
    await cleanupAllProcesses();
    app.quit();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// IPC Handlers
ipcMain.handle('projects:list', () => {
  return projects.map(serializeProject);
});

ipcMain.handle('projects:pick-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Select Project Folder',
    properties: ['openDirectory']
  });
  if (result.canceled || !result.filePaths.length) {
    return null;
  }
  const folderPath = result.filePaths[0];
  return detectProjectConfig(folderPath);
});

ipcMain.handle('projects:pick-file', async (_event, defaultPath) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Select Script or Entry File',
    defaultPath: defaultPath && fs.existsSync(defaultPath) ? defaultPath : undefined,
    properties: ['openFile']
  });
  if (result.canceled || !result.filePaths.length) {
    return null;
  }
  const filePath = result.filePaths[0];
  const ext = path.extname(filePath).toLowerCase();
  const base = path.basename(filePath);
  let suggestedCommand = `"${base}"`;
  if (ext === '.py') suggestedCommand = `python "${base}"`;
  else if (ext === '.js' || ext === '.mjs' || ext === '.cjs') suggestedCommand = `node "${base}"`;
  else if (ext === '.ts') suggestedCommand = `npx tsx "${base}"`;
  else if (ext === '.ps1') suggestedCommand = `powershell -ExecutionPolicy Bypass -File "${base}"`;

  return {
    filePath,
    dirPath: path.dirname(filePath),
    fileName: base,
    suggestedCommand
  };
});

ipcMain.handle('projects:add', async (_event, data) => {
  const id = `${(data.name || 'project').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now()}`;
  const services = Array.isArray(data.services) && data.services.length > 0
    ? data.services.map((s, idx) => ({
        id: s.id || `svc-${Date.now()}-${idx}`,
        name: (s.name || `Service ${idx + 1}`).trim(),
        command: (s.command || 'npm run dev').trim(),
        cwd: (s.cwd || '').trim()
      }))
    : [{ id: `svc-${Date.now()}`, name: 'App', command: 'npm run dev', cwd: '' }];

  const newProject = {
    id,
    name: (data.name || path.basename(data.path) || 'local-project').trim(),
    path: data.path,
    stack: (data.stack || 'Local Project').trim(),
    port: Number(data.port) || 3000,
    services
  };

  projects.unshift(newProject);
  saveProjects();
  appendLog(id, `opened folder ${newProject.path}`);
  if (data.autoRun) {
    await startProject(id);
  } else {
    broadcastState();
  }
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
    services: Array.isArray(data.services) && data.services.length > 0
      ? data.services.map((s, i) => ({
          id: s.id || `svc-${Date.now()}-${i}`,
          name: (s.name || `Service ${i + 1}`).trim(),
          command: (s.command || 'npm run dev').trim(),
          cwd: (s.cwd || '').trim()
        }))
      : existing.services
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

ipcMain.handle('projects:start', async (_event, id) => {
  await startProject(id);
  return true;
});

ipcMain.handle('projects:stop', async (_event, id) => {
  await stopProject(id);
  return true;
});

ipcMain.handle('projects:clear-logs', (_event, id) => {
  const rt = getRuntime(id);
  rt.logs = [];
  broadcastState();
  return true;
});

ipcMain.handle('tunnel:create', async (_event, id) => {
  await createTunnel(id);
  return true;
});

ipcMain.handle('tunnel:terminate', async (_event, id) => {
  await terminateTunnel(id);
  return true;
});

ipcMain.handle('app:open-external', async (_event, url) => {
  if (!url || typeof url !== 'string') return false;
  try {
    await shell.openExternal(url);
    return true;
  } catch {
    return false;
  }
});

ipcMain.handle('app:copy-text', (_event, text) => {
  if (typeof text !== 'string') return false;
  clipboard.writeText(text);
  return true;
});

ipcMain.handle('ports:scan', async () => {
  return scanActivePorts();
});

ipcMain.handle('quickTunnel:list', () => {
  return serializeQuickTunnels();
});

ipcMain.handle('quickTunnel:create', async (_event, input) => {
  return createQuickTunnel(input);
});

ipcMain.handle('quickTunnel:terminate', async (_event, id) => {
  await terminateQuickTunnel(id);
  return serializeQuickTunnels();
});

'use strict';

/**
 * Port scanning + process classification for Archbeam.
 *
 * The old scanner listed every listening process, which meant installed
 * apps (Antigravity, Slack, ...) and MCP servers showed up next to real
 * dev servers. classifyProcess() sorts each listener into a category so
 * the UI can show dev servers by default and tuck the rest behind a
 * "show all" toggle (with a remembered hide/unhide list on top).
 *
 * Node built-ins only. Windows-only work is guarded so this module can
 * be required and unit-tested on Linux/macOS.
 */

const { execFile } = require('child_process');

const SYSTEM_PROCESSES = new Set([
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
  'archbeam.exe',
  'electron.exe'
]);

const IGNORED_PORTS = new Set([135, 445, 5040, 7680]);

// Dev-server markers looked for in the full command line. Matching uses
// non-alphanumeric boundaries so e.g. "next" matches "next-server" and
// "node_modules/.bin/next" but not "nextcloud", and "expo" does not
// match "export".
const DEV_MARKERS = [
  'vite',
  'next',
  'webpack',
  'astro',
  'nuxt',
  'remix',
  'react-scripts',
  'uvicorn',
  'flask',
  'manage.py runserver',
  'gunicorn',
  'php -S',
  'rails',
  'live-server',
  'http-server',
  'parcel',
  'svelte-kit',
  'dotnet run',
  'ng serve',
  'expo',
  'storybook',
  'wrangler'
];

const DEV_MARKER_RES = DEV_MARKERS.map((marker) => {
  const escaped = marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![a-z0-9])${escaped.toLowerCase()}(?![a-z0-9])`);
});

const MCP_RE = /modelcontextprotocol|mcp-server|@modelcontextprotocol/i;

// Runtimes that, when running a script, almost certainly mean a dev
// server (as opposed to a packaged GUI app).
const RUNTIME_EXES = new Set([
  'node',
  'python',
  'pythonw',
  'bun',
  'deno',
  'java',
  'php',
  'ruby'
]);

function baseName(p) {
  if (!p) return '';
  const parts = String(p).split(/[\\/]/);
  return parts[parts.length - 1] || '';
}

function labelFor(name) {
  const base = baseName(name || '');
  if (!base) return 'Unknown';
  return base.replace(/\.exe$/i, '') || base;
}

function hasDevMarker(commandLineLower) {
  return DEV_MARKER_RES.some((re) => re.test(commandLineLower));
}

/**
 * Does the command line show a runtime executing a script file?
 * e.g. `node C:\proj\server.js`, `python app.py`, `python -m myapp`,
 * `java -jar app.jar`, `deno run main.ts`.
 */
function runtimeRunsScript(commandLine) {
  if (!commandLine) return false;
  // Tokenise respecting double quotes (paths with spaces are common).
  const tokens = [];
  const re = /"([^"]+)"|(\S+)/g;
  let m;
  while ((m = re.exec(commandLine)) !== null) {
    tokens.push(m[1] !== undefined ? m[1] : m[2]);
  }
  // tokens[0] is the executable itself; look at the arguments.
  for (let i = 1; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === '-m' && tokens[i + 1]) return true; // python -m <module>
    if (tok === '-jar' && tokens[i + 1]) return true; // java -jar <file>
    if (tok.startsWith('-')) continue; // flags like --inspect, -S handled by markers
    // A bare word like "run" (deno/bun) is not a script; a path or a
    // file with a known script extension is.
    if (/\.(?:js|mjs|cjs|ts|mts|cts|tsx|jsx|py|rb|php|jar|pl|sh|ps1)$/i.test(tok)) {
      return true;
    }
    if (/[\\/]/.test(tok) && /\.[a-z0-9]+$/i.test(tok)) return true;
  }
  return false;
}

function isInstalledAppPath(executablePath) {
  if (!executablePath) return false;
  const p = String(executablePath).replace(/\//g, '\\').toLowerCase();
  return (
    p.includes('\\program files\\') ||
    p.includes('\\program files (x86)\\') ||
    p.includes('\\appdata\\local\\programs\\')
  );
}

/**
 * Classify one listening process.
 *
 * @param {object} info
 * @param {string} [info.name]            Process name, e.g. "node.exe"
 * @param {string} [info.commandLine]     Full command line
 * @param {string} [info.executablePath]  Full path to the executable
 * @param {number} [info.port]            Listening port
 * @param {number[]} [info.projectPorts]  Ports belonging to known projects
 * @returns {{category: 'dev'|'installed-app'|'mcp'|'system'|'unknown', label: string}}
 */
function classifyProcess(info = {}) {
  const { name, commandLine, executablePath, port, projectPorts } = info;
  const procName = (name || baseName(executablePath) || '').trim();
  const lowerName = procName.toLowerCase();
  const cmd = commandLine || '';
  const cmdLower = cmd.toLowerCase();
  const label = labelFor(procName);

  // 1. System / Archbeam's own processes are never dev servers, even if
  //    they happen to sit on a project port.
  if (SYSTEM_PROCESSES.has(lowerName)) {
    return { category: 'system', label };
  }

  // 2. MCP servers (usually `node .../@modelcontextprotocol/server-*`
  //    or an `mcp-server-*` package) are tooling, not shareable apps.
  if (MCP_RE.test(cmd)) {
    return { category: 'mcp', label: 'MCP server' };
  }

  // 3. A port Archbeam already knows belongs to a project is dev.
  if (port != null && Array.isArray(projectPorts) && projectPorts.includes(port)) {
    return { category: 'dev', label };
  }

  // 4. Known dev-server markers anywhere in the command line.
  if (cmd && hasDevMarker(cmdLower)) {
    return { category: 'dev', label };
  }

  // 5. A runtime executing a script file (node server.js, python app.py).
  //    Checked before the installed-app path test because node/python
  //    themselves usually live under Program Files.
  const runtimeName = lowerName.replace(/\.exe$/i, '');
  if (RUNTIME_EXES.has(runtimeName) && runtimeRunsScript(cmd)) {
    return { category: 'dev', label };
  }

  // 6. Packaged GUI apps installed in the usual Windows locations.
  if (isInstalledAppPath(executablePath)) {
    return { category: 'installed-app', label };
  }

  return { category: 'unknown', label };
}

/**
 * Parse `netstat -ano -p TCP` output. TCP LISTENING rows only,
 * de-duplicated by port+pid (IPv4 + IPv6 rows for one listener).
 *
 * @param {string} text
 * @returns {Array<{port: number, pid: number, localAddr: string}>}
 */
function parseNetstat(text) {
  const seen = new Set();
  const results = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 5) continue;
    const [proto, localAddr, , state, pidStr] = parts;
    if (proto.toUpperCase() !== 'TCP') continue;
    if (state.toUpperCase() !== 'LISTENING') continue;
    const pid = parseInt(pidStr, 10);
    const portMatch = localAddr.match(/:(\d+)$/);
    if (!portMatch || !Number.isInteger(pid)) continue;
    const port = parseInt(portMatch[1], 10);
    if (!port || port > 65535) continue;
    const key = `${port}:${pid}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push({ port, pid, localAddr });
  }
  return results;
}

/**
 * Parse `tasklist /FO CSV /NH` output into a Map of pid -> process name.
 *
 * @param {string} text
 * @returns {Map<number, string>}
 */
function parseTasklist(text) {
  const map = new Map();
  for (const line of String(text || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^"([^"]*)","(\d+)"/) || trimmed.match(/^([^,]+),(\d+)/);
    if (!match) continue;
    map.set(parseInt(match[2], 10), match[1]);
  }
  return map;
}

function execFileAsync(file, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { windowsHide: true, timeout: 15000, maxBuffer: 32 * 1024 * 1024, ...options },
      (err, stdout, stderr) => {
        if (err) {
          err.stdout = stdout;
          err.stderr = stderr;
          reject(err);
        } else {
          resolve(stdout || '');
        }
      }
    );
  });
}

/**
 * One PowerShell call that returns every process with its command line
 * and executable path — the data classification actually needs.
 * Returns a Map pid -> {name, commandLine, executablePath}, or null if
 * PowerShell/CIM is unavailable so the caller can fall back to tasklist.
 */
async function fetchProcessDetails() {
  const script =
    'Get-CimInstance Win32_Process | ' +
    'Select-Object ProcessId,Name,CommandLine,ExecutablePath | ' +
    'ConvertTo-Json -Compress';
  try {
    const out = await execFileAsync('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      script
    ]);
    const parsed = JSON.parse(out);
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    const map = new Map();
    for (const row of rows) {
      if (!row || row.ProcessId == null) continue;
      map.set(Number(row.ProcessId), {
        name: row.Name || '',
        commandLine: row.CommandLine || '',
        executablePath: row.ExecutablePath || ''
      });
    }
    return map.size ? map : null;
  } catch {
    return null;
  }
}

/**
 * Scan listening TCP ports and split them into dev servers vs hidden
 * (installed apps / MCP / unknown), honouring the user's remembered
 * hide/unhide lists (matched on lowercase process name).
 *
 * @param {object} [options]
 * @param {number[]} [options.projectPorts]
 * @param {string[]} [options.hiddenApps]    Process names to force-hide
 * @param {string[]} [options.unhiddenApps]  Process names to force-show
 * @returns {Promise<{dev: object[], hidden: object[], all: object[]}>}
 *   Entry: {port, pid, processName, commandLine, executablePath,
 *           category, label, key}
 */
async function scanActivePorts(options = {}) {
  const { projectPorts = [], hiddenApps = [], unhiddenApps = [] } = options || {};
  if (process.platform !== 'win32') {
    return { dev: [], hidden: [], all: [] };
  }

  const hiddenSet = new Set((hiddenApps || []).map((n) => String(n).toLowerCase()));
  const unhiddenSet = new Set((unhiddenApps || []).map((n) => String(n).toLowerCase()));

  const [netstatOut, details] = await Promise.all([
    execFileAsync('netstat', ['-ano', '-p', 'TCP']).catch(() => ''),
    fetchProcessDetails()
  ]);

  let pidToName = null;
  if (!details) {
    // Fallback: names only, no command lines (classification degrades
    // to system/project-port/installed-app-by-name heuristics).
    const tasklistOut = await execFileAsync('tasklist', ['/FO', 'CSV', '/NH']).catch(() => '');
    pidToName = parseTasklist(tasklistOut);
  }

  const entries = [];
  for (const { port, pid } of parseNetstat(netstatOut)) {
    if (IGNORED_PORTS.has(port)) continue;
    const detail = details ? details.get(pid) : null;
    const processName =
      (detail && detail.name) || (pidToName && pidToName.get(pid)) || `PID ${pid}`;
    const commandLine = (detail && detail.commandLine) || '';
    const executablePath = (detail && detail.executablePath) || '';

    const { category, label } = classifyProcess({
      name: processName,
      commandLine,
      executablePath,
      port,
      projectPorts
    });
    if (category === 'system') continue;

    entries.push({
      port,
      pid,
      processName,
      commandLine,
      executablePath,
      category,
      label,
      key: processName.toLowerCase()
    });
  }

  entries.sort((a, b) => a.port - b.port || a.pid - b.pid);

  const dev = [];
  const hidden = [];
  for (const entry of entries) {
    const show =
      unhiddenSet.has(entry.key) ||
      (entry.category === 'dev' && !hiddenSet.has(entry.key));
    (show ? dev : hidden).push(entry);
  }

  return { dev, hidden, all: entries };
}

module.exports = {
  classifyProcess,
  parseNetstat,
  parseTasklist,
  scanActivePorts
};

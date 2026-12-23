'use strict';
/* Archbeam renderer — vanilla JS, no framework, no remote assets. */
const api = window.archbeam || {};
const has = (name) => typeof api[name] === 'function';
async function call(name, ...args) {
  if (!has(name)) return undefined;
  return api[name](...args);
}

const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
const esc = (v) => String(v == null ? '' : v)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const state = {
  projects: [],
  quickTunnels: [],
  settings: {
    theme: 'dark', accent: '#f2a33c', tray: true, startWithWindows: false, hideNonDevPorts: true,
    hiddenApps: [], unhiddenApps: [], cloudflaredPromptDismissed: false,
    publicLinkConfirmed: false, autoInstallCloudflared: true,
    lastUpdateCheck: null, updateAvailable: null
  },
  view: 'project', // 'project' | 'ports' | 'settings'
  settingsTab: 'general',
  selectedId: null,
  search: '',
  logFilter: 'all', // all | app | tunnel | errors
  logSearch: '',
  tunnelOpts: {}, // projectId -> {passwordEnabled, password, ownDomain}
  ports: { dev: [], hidden: [], showAll: false, loading: false, scanned: false, error: null },
  cf: { status: null, check: null, busy: null, progress: null, error: null },
  update: { result: null, checking: false, downloading: false, progress: null, downloaded: false, installing: false, kind: null, size: null, error: null, verifyBusy: false, verifyResult: null },
  version: null,
  bannerDismissed: false,
  modal: null, // {type, ...}
  palette: null, // {query, index, items}
  share: null,
  configure: null,
  pendingPublicAction: null,
  busy: {} // action keys -> true
};

const WINGET_CMD = 'winget install --id Cloudflare.cloudflared -e';
const GITHUB_URL = 'https://github.com/buildwithvineet/archbeam';
const SITE_URL = 'https://buildwithvineet.github.io/archbeam';

function selectedProject() {
  return state.projects.find((p) => p.id === state.selectedId) || state.projects[0] || null;
}
function tunnelCount() {
  const active = (t) => t.tunnelStatus === 'connected' || t.tunnelStatus === 'connecting';
  return state.projects.filter(active).length +
    state.quickTunnels.filter(active).length;
}
function errMsg(e) {
  if (!e) return 'Something went wrong';
  return String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}
let toastTimer = null;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}
async function copyWithFeedback(text, btn) {
  try { await call('copyText', text); } catch (e) { /* fall through */ }
  if (btn) {
    const old = btn.innerHTML;
    btn.textContent = 'Copied';
    setTimeout(() => { btn.innerHTML = old; }, 1300);
  } else toast('Copied to clipboard');
}
function fmtUptime(startedAt) {
  if (!startedAt) return null;
  const ms = Date.now() - new Date(startedAt).getTime();
  if (!isFinite(ms) || ms < 0) return null;
  const m = Math.floor(ms / 60000);
  if (m < 1) return 'up <1m';
  if (m < 60) return `up ${m}m`;
  const h = Math.floor(m / 60);
  return `up ${h}h ${m % 60}m`;
}
function hostOf(url) {
  try { return new URL(url).host; } catch (e) { return String(url || '').replace(/^https?:\/\//, ''); }
}
function prettyUrl(url) {
  const host = hostOf(url);
  const i = host.indexOf('.');
  if (i < 0) return esc(host);
  return `${esc(host.slice(0, i))}<span class="dim">${esc(host.slice(i))}</span>`;
}
function logKind(line) {
  const s = String(line);
  if (/\[tunnel\]|cloudflared|trycloudflare/i.test(s)) return 'tunnel';
  if (/error|failed|exception|fatal|eaddrinuse|traceback/i.test(s)) return 'error';
  return 'app';
}
function logMatches(line) {
  const kind = logKind(line);
  if (state.logFilter === 'app' && kind === 'tunnel') return false;
  if (state.logFilter === 'tunnel' && kind !== 'tunnel') return false;
  if (state.logFilter === 'errors' && kind !== 'error') return false;
  if (state.logSearch && !String(line).toLowerCase().includes(state.logSearch.toLowerCase())) return false;
  return true;
}
function logLineHtml(line) {
  const kind = logKind(line);
  const cls = kind === 'tunnel' ? 'ln tunnel-ln' : kind === 'error' ? 'ln err' : 'ln';
  const html = esc(line).replace(/\[(app|tunnel|archbeam)\]/gi, '<span class="src">[$1]</span>');
  return `<div class="${cls}">${html}</div>`;
}

/* ---------- theme ---------- */
const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;
const DEFAULT_ACCENT = '#f2a33c';
const ACCENT_PRESETS = [
  { name: 'Amber', value: '#f2a33c' },
  { name: 'Teal', value: '#2dd4bf' },
  { name: 'Sky', value: '#38bdf8' },
  { name: 'Violet', value: '#a78bfa' },
  { name: 'Rose', value: '#fb7185' }
];
function validAccent(v) {
  return typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v)
    ? v.toLowerCase() : DEFAULT_ACCENT;
}
function hexRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function mixHex(a, b, t) {
  const A = hexRgb(a); const B = hexRgb(b);
  const c = A.map((v, i) => Math.round(v + (B[i] - v) * t));
  return '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
}
function luminance(hex) {
  const [r, g, b] = hexRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
// The accent drives the --amber* variables (the app's accent slots);
// live-status green stays separate. Derived shades keep tinted
// backgrounds/borders and button text readable in both themes.
function applyAccent(resolvedTheme) {
  const accent = validAccent(state.settings.accent);
  const light = resolvedTheme === 'light';
  const root = document.documentElement.style;
  root.setProperty('--amber', accent);
  root.setProperty('--amber2', light ? mixHex(accent, '#000000', 0.28) : mixHex(accent, '#ffffff', 0.3));
  root.setProperty('--amber-ink', luminance(accent) > 0.32 ? '#161006' : '#ffffff');
  root.setProperty('--amber-bg', mixHex(accent, light ? '#ffffff' : '#11161c', light ? 0.88 : 0.86));
  root.setProperty('--amber-line', mixHex(accent, light ? '#ffffff' : '#11161c', light ? 0.55 : 0.62));
}
function applyTheme() {
  const t = state.settings.theme || 'dark';
  const resolved = t === 'system' ? (mq && mq.matches ? 'light' : 'dark') : t;
  document.documentElement.setAttribute('data-theme', resolved);
  applyAccent(resolved);
}
if (mq && mq.addEventListener) mq.addEventListener('change', applyTheme);

async function saveSettings(partial) {
  Object.assign(state.settings, partial);
  applyTheme();
  try {
    const saved = await call('saveSettings', partial);
    if (saved && typeof saved === 'object') Object.assign(state.settings, saved);
  } catch (e) { toast(errMsg(e)); }
}

/* ---------- titlebar / banner / sidebar ---------- */
function renderTitlebar() {
  const p = selectedProject();
  let crumb = '';
  if (state.view === 'ports') crumb = '/ <b>running ports</b>';
  else if (state.view === 'settings') crumb = '/ <b>settings</b>';
  else if (p && state.projects.length) crumb = `/ <b>${esc(p.name)}</b>`;
  const n = tunnelCount();
  const cf = state.cf.status;
  const right = state.projects.length || n
    ? `<span class="pill"><span class="dot ${n ? '' : 'off'}"></span>${n} tunnel${n === 1 ? '' : 's'} active</span>`
    : (cf && cf.installed
      ? '<span class="pill"><span class="dot"></span>cloudflared ready</span>'
      : '<span class="pill"><span class="dot amber"></span>cloudflared not installed</span>');
  const stopAll = n >= 2
    ? '<button class="btn sm danger" data-action="stop-all-tunnels" title="Close every public tunnel (projects keep running locally)">Stop all tunnels</button>'
    : '';
  $('#titlebar').innerHTML = `
    <div class="logo"><div class="arch"></div>Archbeam</div>
    <div class="crumb">${crumb}</div>
    <div class="sp"></div>${right}${stopAll}
    <button class="kbd" data-action="open-palette" title="Command palette">Ctrl K</button>`;
}
function renderBanner() {
  const u = state.settings.updateAvailable || (state.update.result && state.update.result.updateAvailable ? state.update.result : null);
  const el = $('#banner');
  if (!u || state.bannerDismissed) { el.innerHTML = ''; return; }
  const v = u.version || u.latestVersion || '';
  el.innerHTML = `<div class="banner"><span class="dot amber"></span>
    <span>Archbeam ${esc(v)} is available.</span>
    <button class="btn sm primary" data-action="banner-update">View update</button>
    <span class="sp"></span>
    <button class="x" data-action="banner-dismiss" aria-label="Dismiss">✕</button></div>`;
}
function projectRow(p) {
  const live = p.tunnelStatus === 'connected';
  const sel = state.view === 'project' && selectedProject() && selectedProject().id === p.id;
  return `<button class="proj ${sel ? 'sel' : ''}" data-action="select-project" data-id="${esc(p.id)}">
    <span class="dot ${p.running ? '' : 'off'}"></span>
    <span class="mid">
      <span class="nm">${esc(p.name)}${live ? '<span class="tag">live</span>' : ''}</span>
      <span class="pth" style="display:block">${esc(p.path || '')}</span>
    </span>
    <span class="port ${p.running ? 'live' : ''}">:${esc(p.port || '')}</span>
  </button>`;
}
function quickRow(q) {
  const label = q.port ? `localhost:${q.port}` : (q.targetUrl || 'tunnel');
  const sub = q.tunnelStatus === 'connected' && q.tunnelUrl ? hostOf(q.tunnelUrl)
    : q.tunnelStatus === 'connecting' ? 'connecting…' : (q.error || 'stopped');
  return `<div class="proj">
    <span class="dot ${q.tunnelStatus === 'connected' ? '' : q.tunnelStatus === 'connecting' ? 'amber pulse' : 'off'}"></span>
    <span class="mid">
      <span class="nm mono" style="font-size:14px">${esc(label)}${q.passwordProtected ? '<span class="tag green">locked</span>' : ''}</span>
      <span class="pth" style="display:block">${esc(sub)}</span>
      ${q.error ? `<span class="qt-err" style="display:block">${esc(q.error)}</span>` : ''}
    </span>
    <span class="acts">
      ${q.tunnelUrl ? `<button data-action="copy" data-text="${esc(q.tunnelUrl)}">Copy</button>` : ''}
      <button class="danger" data-action="qt-terminate" data-id="${esc(q.id)}">Close</button>
    </span>
  </div>`;
}
function renderSidebar() {
  const side = $('#sidebar');
  if (!state.projects.length && state.view === 'project' && !state.quickTunnels.length) {
    side.classList.add('hidden');
    side.innerHTML = '';
    return;
  }
  side.classList.remove('hidden');
  const cf = state.cf.status;
  const cfLine = !cf ? 'cloudflared · checking…'
    : cf.installed ? `cloudflared ${esc(cf.version || '')} · ready`
    : 'cloudflared · not installed';
  const portsCnt = state.ports.scanned
    ? `${state.ports.dev.length} dev · ${state.ports.hidden.length} hidden` : '';
  side.innerHTML = `
    <button class="addbtn" data-action="add-project">＋&nbsp; Add project</button>
    <div class="search">⌕<input id="project-search" type="text" placeholder="Search projects" value="${esc(state.search)}" autocomplete="off"><span class="kbd">/</span></div>
    <div id="side-scroll">
      <div class="slabel"><span>Projects</span><span>${state.projects.length}</span></div>
      <div id="project-list"></div>
      <div class="slabel"><span>Quick tunnels</span><span>${state.quickTunnels.length}</span></div>
      <div class="quickrow">
        <input id="side-quick-input" type="text" placeholder="port — e.g. 5173" autocomplete="off">
        <button class="btn sm primary" data-action="side-quick-create">Tunnel</button>
      </div>
      <div id="quick-list" style="margin-top:6px"></div>
    </div>
    <div class="sidefoot">
      <button class="navrow ${state.view === 'ports' ? 'sel' : ''}" data-action="goto" data-view="ports">◎ Running ports<span class="sp"></span><span class="cnt">${portsCnt}</span></button>
      <button class="navrow ${state.view === 'settings' ? 'sel' : ''}" data-action="goto" data-view="settings">⚙ Settings</button>
      <button class="cfstat" data-action="goto-settings" data-tab="cloudflared"><span class="dot ${cf && cf.installed ? '' : 'amber'}"></span>${cfLine}</button>
    </div>`;
  renderProjectList();
  renderQuickList();
}
function renderProjectList() {
  const el = $('#project-list');
  if (!el) return;
  const q = state.search.trim().toLowerCase();
  const list = state.projects.filter((p) => !q ||
    `${p.name} ${p.path} ${p.stack} ${p.port}`.toLowerCase().includes(q));
  el.innerHTML = list.length ? list.map(projectRow).join('')
    : `<div class="empty-note">${state.projects.length ? 'No matching projects.' : 'No projects yet.'}</div>`;
}
function renderQuickList() {
  const el = $('#quick-list');
  if (!el) return;
  el.innerHTML = state.quickTunnels.map(quickRow).join('');
}

/* ---------- main views ---------- */
function render() {
  renderTitlebar();
  renderBanner();
  renderSidebar();
  renderMain();
}
function renderMain() {
  const main = $('#main');
  if (state.view === 'ports') { main.classList.remove('flush'); main.innerHTML = portsHtml(); return; }
  if (state.view === 'settings') { main.classList.remove('flush'); main.innerHTML = settingsHtml(); return; }
  const p = selectedProject();
  if (!p) { main.classList.add('flush'); main.innerHTML = emptyHtml(); return; }
  main.classList.remove('flush');
  main.innerHTML = projectHtml(p);
  const logBody = $('#log-body');
  if (logBody) logBody.scrollTop = logBody.scrollHeight;
}

function emptyHtml() {
  return `<div class="empty">
    <div class="arch big"></div>
    <h1>Run it here. Share it anywhere.</h1>
    <p>Point Archbeam at a project folder. It detects the stack, starts the dev server, and gives you a public link — no account, no deploy.</p>
    <div class="drop" id="drop-zone" data-action="add-project" role="button" tabindex="0">
      <div class="a">Drop a project folder here</div>
      <div class="b">or click to browse · Next.js, Vite, Django, Flask, FastAPI, static sites &amp; more</div>
    </div>
    <div class="or">already running something?</div>
    <div class="quick">
      <input id="empty-quick-input" type="text" placeholder="port or localhost link — e.g. 3000" autocomplete="off">
      <button class="btn primary" data-action="empty-quick-create" style="padding:12px 20px">Create tunnel</button>
    </div>
    <div class="stacks"><span>Auto-detects</span>${['Next.js', 'Vite', 'Astro', 'Django', 'FastAPI', 'Flask', '+ multi-service'].map((s) => `<span class="s">${s}</span>`).join('')}</div>
  </div>`;
}

function tunnelOptsFor(p) {
  if (!state.tunnelOpts[p.id]) {
    state.tunnelOpts[p.id] = {
      passwordEnabled: !!p.passwordEnabled,
      password: p.password || '',
      ownDomain: false,
      passwordError: false,
      showPassword: false,
      blockSensitiveFiles: p.blockSensitiveFiles !== false
    };
  }
  return state.tunnelOpts[p.id];
}
const PASSWORD_ALERT_TITLE = 'Enter a password first';
const PASSWORD_ALERT_BODY = 'Password protection is on, but no password is set.';
function passwordAlertHtml(opts) {
  if (!opts.passwordError) return '';
  return `<div class="pw-alert" role="alert"><div class="pw-alert-title">⚠ ${PASSWORD_ALERT_TITLE}</div>
    <div>${PASSWORD_ALERT_BODY} Type a password below, or turn Password protect off.</div></div>`;
}
function passwordAlertModalHtml() {
  return `<div class="modal narrow" role="alertdialog" aria-modal="true" aria-labelledby="pw-alert-heading">
    <div class="mh"><div><h2 id="pw-alert-heading" class="pw-alert-heading">⚠ ${PASSWORD_ALERT_TITLE}</h2>
      <div class="msub pw-alert-sub">${PASSWORD_ALERT_BODY}<br>
      The public link was not created. Type a password, or turn Password protect off, then try again.</div></div></div>
    <div class="mf"><span class="sp"></span>
      <button class="btn primary" data-action="password-alert-ok" data-autofocus>Enter password</button></div>
  </div>`;
}
/* Sync the password field from the DOM and block creation when
   protection is on but the field is empty. Returns true if blocked. */
function blockIfPasswordMissing(p) {
  const opts = tunnelOptsFor(p);
  const input = $('#tunnel-pw');
  if (input) opts.password = input.value;
  if (!opts.passwordEnabled || String(opts.password || '').trim()) {
    opts.passwordError = false;
    return false;
  }
  opts.passwordError = true;
  renderMain();
  state.modal = { type: 'password-alert' };
  renderModal();
  return true;
}
function tunnelTogglesHtml(p, opts, live) {
  const named = p.namedTunnel && p.namedTunnel.hostname;
  const dis = live ? 'disabled' : '';
  const disCls = live ? ' disabled' : '';
  return `<div class="opts">
      <label class="switch${disCls}"><button class="toggle ${opts.passwordEnabled ? 'on' : ''}" data-action="tunnel-pw-toggle" aria-label="Password protect" ${dis}></button>Password protect</label>
      ${opts.passwordEnabled && !live ? `<span class="inline-field">
        <input id="tunnel-pw" type="text" placeholder="Enter a password" value="${esc(opts.password)}" autocomplete="off" class="${opts.passwordError ? 'input-error' : ''}" aria-invalid="${opts.passwordError ? 'true' : 'false'}">
        <button class="btn sm" data-action="tunnel-pw-generate">Generate</button>
      </span>` : ''}
      <label class="switch${disCls}"><button class="toggle ${opts.ownDomain ? 'on' : ''}" data-action="tunnel-domain-toggle" aria-label="Use my own domain" ${dis}></button>Own domain${named ? ` <span class="mono" style="font-size:13px">${esc(p.namedTunnel.hostname)}</span>` : ''}</label>
      <label class="switch" title="Block .env, .git and private-key files from ever being served through the tunnel"><button class="toggle ${opts.blockSensitiveFiles ? 'on' : ''}" data-action="tunnel-block-toggle" aria-label="Block sensitive files"></button>Block sensitive files</label>
    </div>`;
}
function tunnelPanelHtml(p) {
  const opts = tunnelOptsFor(p);
  const localUrl = `http://localhost:${p.port}`;
  if (p.tunnelStatus === 'connected' && p.tunnelUrl) {
    const kind = p.tunnelKind === 'named' ? 'own domain' : 'quick tunnel · no account';
    return `<section class="tunnel live">
      <div class="tlabel"><span class="dot"></span>Public link — anyone with it can open this project
        ${p.passwordProtected ? '<span class="tag green">password protected</span>' : ''}
        <span class="right">${kind}</span></div>
      <div class="urlrow">
        <div class="url">${prettyUrl(p.tunnelUrl)}</div><span class="sp"></span>
        <button class="btn primary" data-action="copy" data-text="${esc(p.tunnelUrl)}">⧉ Copy link</button>
        <button class="btn" data-action="open-share">▦ QR &amp; share</button>
        <button class="btn danger" data-action="close-tunnel">Close tunnel</button>
      </div>
      <div class="flow"><span>localhost:${esc(p.port)}</span><span class="arr">→</span><span>cloudflared</span><span class="arr">→</span><span>internet</span>
        <span class="sp"></span>
        ${p.tunnelKind !== 'named' ? '<button data-action="new-link">new link ↻</button>' : ''}
      </div>
      ${p.passwordProtected ? `<div class="localrow pwrow"><span class="note">Password:</span>
        <span class="mono pw-value">${opts.showPassword ? esc(p.password || opts.password) : '••••••••'}</span>
        <button class="linkbtn" data-action="tunnel-pw-show" aria-label="${opts.showPassword ? 'Hide password' : 'Show password'}">${opts.showPassword ? '🙈 Hide' : '👁 Show'}</button>
        <button class="linkbtn" data-action="copy" data-text="${esc(p.password || opts.password)}">Copy</button>
      </div>` : ''}
      <div class="localrow"><span class="note">Local:</span>
        <span class="mono" style="font-size:13.5px">${esc(localUrl)}</span>
        <button class="linkbtn" data-action="copy" data-text="${esc(localUrl)}">Copy</button>
        <button class="linkbtn" data-action="open-local">Open ↗</button>
      </div>
      ${tunnelTogglesHtml(p, opts, true)}
      <div class="note" style="margin-top:8px">Password and domain are set when the tunnel is created. Sensitive-file blocking applies immediately.</div>
    </section>`;
  }
  if (p.tunnelStatus === 'connecting') {
    return `<section class="tunnel">
      <div class="tlabel"><span class="dot amber pulse"></span>Creating public link…</div>
      <div class="urlrow"><span class="btn" style="pointer-events:none"><span class="spin"></span>Connecting to Cloudflare</span>
      <span class="sp"></span><button class="btn danger" data-action="close-tunnel">Cancel</button></div>
      <div class="flow"><span>localhost:${esc(p.port)}</span><span class="arr">→</span><span>cloudflared</span><span class="arr">→</span><span>internet</span></div>
      ${tunnelTogglesHtml(p, opts, true)}
    </section>`;
  }
  if (!p.running) {
    return `<section class="tunnel">
      <div class="tlabel"><span class="dot off"></span>Project not running</div>
      <div class="warn">Start the project and its local link will appear here. Create a public link after that to share it.</div>
      ${passwordAlertHtml(opts)}
      ${tunnelTogglesHtml(p, opts, false)}
      <div class="urlrow">
        <button class="btn primary" data-action="start-project">▶ Start project</button>
      </div>
    </section>`;
  }
  const named = p.namedTunnel && p.namedTunnel.hostname;
  return `<section class="tunnel">
    <div class="tlabel"><span class="dot amber"></span>Local only — only on this PC</div>
    <div class="urlrow">
      <div class="url" style="font-size:17px">${esc(localUrl)}</div><span class="sp"></span>
      <button class="btn" data-action="copy" data-text="${esc(localUrl)}">⧉ Copy</button>
      <button class="btn" data-action="open-local">Open ↗</button>
    </div>
    <div class="warn">Not shared yet. Create a public link and anyone with it can open this project while the tunnel is open.</div>
    ${passwordAlertHtml(opts)}
    ${tunnelTogglesHtml(p, opts, false)}
    ${opts.ownDomain && !named ? `<div class="warn">Set up your domain in <button class="linkbtn" data-action="configure" style="color:var(--amber2)">Configure → Own domain</button> first. Quick tunnel needs no account.</div>` : ''}
    <div class="urlrow">
      ${opts.ownDomain && named
        ? '<button class="btn primary" data-action="start-named">Share on my domain</button>'
        : `<button class="btn primary" data-action="create-tunnel" ${opts.ownDomain ? 'disabled' : ''}>Create public link</button>`}
    </div>
  </section>`;
}
function factsHtml(p) {
  const svc = (p.services || [])[0] || {};
  const cmd = (p.services || []).map((s) => s.command).filter(Boolean).join('  ·  ') || '—';
  const pids = (p.pids && p.pids.length ? p.pids : (p.services || []).map((s) => s.pid).filter(Boolean));
  const proc = p.running && pids.length ? `PID ${pids.join(', ')}` : p.running ? 'running' : '—';
  const procSub = p.running ? `${(p.services || []).filter((s) => s.running).length || (p.services || []).length} service${(p.services || []).length === 1 ? '' : 's'}` : 'not running';
  return `<div class="facts">
    <div class="fact"><div class="k">Local</div><div class="v mono">http://localhost:${esc(p.port)}</div>
      <div class="sub"><button data-action="open-local">open in browser ↗</button></div></div>
    <div class="fact"><div class="k">Command</div><div class="v mono" title="${esc(cmd)}">${esc(cmd)}</div>
      <div class="sub">${esc(p.stack || 'detected')}${svc.name && (p.services || []).length > 1 ? ` · ${p.services.length} services` : ''}</div></div>
    <div class="fact"><div class="k">Process</div><div class="v mono">${esc(proc)}</div><div class="sub">${esc(procSub)}</div></div>
    <div class="fact"><div class="k">Requests via tunnel</div><div class="v">${esc(p.requestCount != null ? p.requestCount : 0)}</div>
      <div class="sub">${p.tunnelStatus === 'connected' ? 'tunnel open' : 'tunnel closed'}</div></div>
  </div>`;
}
function logsHtml(p) {
  const chip = (f, label) => `<button class="chip ${state.logFilter === f ? 'on' : ''}" data-action="log-filter" data-filter="${f}">${label}</button>`;
  const lines = (p.logs || []).filter(logMatches);
  return `<section class="logs">
    <div class="logshead"><span class="t">Output</span>
      ${chip('all', 'All')}${chip('app', 'App')}${chip('tunnel', 'Tunnel')}${chip('errors', 'Errors')}
      <span class="sp"></span>
      <input class="logsearch" id="log-search" type="text" placeholder="⌕ Search logs" value="${esc(state.logSearch)}" autocomplete="off">
      <button class="chip" data-action="export-logs">⤓ Export</button>
      <button class="chip" data-action="clear-logs">Clear</button>
    </div>
    <div class="logbody" id="log-body">${lines.length ? lines.map(logLineHtml).join('') : '<div class="empty">No output yet. Start the project to see logs here.</div>'}</div>
  </section>`;
}
function projectHtml(p) {
  const meta = [`<span class="mono">${esc(p.path || '')}</span>`];
  if (p.stack) meta.push(`<span>${esc(p.stack)}</span>`);
  if (p.branch) meta.push(`<span>${esc(p.branch)} branch</span>`);
  const up = p.running ? fmtUptime(p.startedAt) : null;
  if (up) meta.push(`<span data-uptime="${esc(p.startedAt)}">${up}</span>`);
  const busy = state.busy['run-' + p.id];
  return `
  <div class="headrow"><div style="min-width:0">
    <h1><span class="name">${esc(p.name)}</span>
      <span class="status ${p.running ? '' : 'off'}"><span class="dot ${p.running ? '' : 'off'}"></span>${p.running ? 'Project running' : 'Stopped'}</span>
      ${p.tunnelStatus === 'connected'
        ? '<span class="status"><span class="dot"></span>Tunnel live</span>'
        : p.tunnelStatus === 'connecting'
          ? '<span class="status off"><span class="dot amber pulse"></span>Tunnel connecting…</span>'
          : p.running
            ? '<span class="status off"><span class="dot off"></span>No public link</span>'
            : ''}</h1>
    <div class="meta">${meta.join('<span class="sep">·</span>')}</div>
  </div>
  <div class="hactions">
    ${has('openInEditor') ? '<button class="btn" data-action="open-editor">⌘ Open in editor</button>' : ''}
    <button class="btn" data-action="configure">⚙ Configure</button>
    ${p.running
      ? `<button class="btn danger" data-action="stop-project" ${busy ? 'disabled' : ''}>■ Stop</button>`
      : `<button class="btn primary" data-action="start-project" ${busy ? 'disabled' : ''}>▶ Start</button>`}
  </div></div>
  ${tunnelPanelHtml(p)}
  ${factsHtml(p)}
  ${logsHtml(p)}`;
}

/* ----- running ports ----- */
function badgeFor(item) {
  const c = String(item.category || '').toLowerCase();
  if (c.includes('mcp')) return '<span class="badge mcp">mcp server</span>';
  if (c.includes('app') || c.includes('installed')) return '<span class="badge app">installed app</span>';
  return '<span class="badge dev">dev server</span>';
}
function portRow(item, hiddenSection) {
  const qt = state.quickTunnels.find((q) => Number(q.port) === Number(item.port) && q.tunnelStatus === 'connected' && q.tunnelUrl);
  const connecting = state.quickTunnels.find((q) => Number(q.port) === Number(item.port) && q.tunnelStatus === 'connecting');
  let action;
  if (hiddenSection) {
    action = `<button class="btn sm ghost" data-action="port-unhide" data-key="${esc(item.key || item.port)}">Unhide</button>`;
  } else if (qt) {
    action = `<button class="btn sm primary" data-action="copy" data-text="${esc(qt.tunnelUrl)}">⧉ Copy public link</button>
      <button class="btn sm ghost" data-action="port-hide" data-key="${esc(item.key || item.port)}">Hide</button>`;
  } else if (connecting) {
    action = '<button class="btn sm" disabled><span class="spin"></span>Connecting…</button>';
  } else {
    action = `<button class="btn sm" data-action="port-tunnel" data-port="${esc(item.port)}">Create tunnel</button>
      <button class="btn sm ghost" data-action="port-hide" data-key="${esc(item.key || item.port)}">Hide</button>`;
  }
  const name = hiddenSection
    ? (item.processName || item.label || 'process')
    : (item.label || item.processName || 'process');
  return `<div class="trow">
    <div class="port">:${esc(item.port)}</div>
    <div class="who"><div class="a">${esc(name)} ${badgeFor(item)}</div>
      <div class="b" title="${esc(item.commandLine || '')}">${esc(item.commandLine || item.processName || '')}${item.pid ? ` · PID ${esc(item.pid)}` : ''}</div></div>
    <div class="rowacts">${action}</div>
  </div>`;
}
function portsHtml() {
  const { dev, hidden, showAll, loading, error } = state.ports;
  const mainRows = showAll ? dev.concat(hidden) : dev;
  return `
  <div class="ptitle">Running ports</div>
  <div class="psub">Dev servers on this PC. Installed apps and MCP servers are hidden automatically.</div>
  <div class="toolbar">
    <span class="chip on">Dev servers · ${dev.length}</span>
    <span class="chip">All listening · ${dev.length + hidden.length}</span>
    <span class="sp"></span>
    <label class="switch">Show everything
      <button class="toggle ${showAll ? 'on' : ''}" data-action="ports-show-all" aria-label="Show everything"></button></label>
    <button class="btn sm" data-action="ports-rescan" ${loading ? 'disabled' : ''}>${loading ? '<span class="spin"></span>Scanning…' : '↻ Rescan'}</button>
  </div>
  ${error ? `<div class="err-text" style="margin-top:14px">${esc(error)}</div>` : ''}
  <div class="table">
    <div class="trow head"><div style="width:74px">Port</div><div style="flex:1">Process</div><div>Action</div></div>
    ${mainRows.length ? mainRows.map((i) => portRow(i, showAll && hidden.includes(i))).join('')
      : `<div class="trow"><div class="who"><div class="a" style="font-weight:400;color:var(--mut)">${loading ? 'Scanning…' : 'No dev servers found. Start one, then rescan.'}</div></div></div>`}
  </div>
  ${!showAll && hidden.length ? `
  <div class="toolbar" style="margin-top:26px">
    <span class="section-label">Hidden — not dev servers · ${hidden.length}</span>
    <span class="sp"></span><span class="note">unhidden apps are remembered</span>
  </div>
  <div class="table">${hidden.map((i) => portRow(i, true)).join('')}</div>` : ''}`;
}
async function scanPorts() {
  state.ports.loading = true;
  state.ports.error = null;
  if (state.view === 'ports') renderMain();
  try {
    const res = await call('scanActivePorts');
    if (Array.isArray(res)) { // legacy shape
      state.ports.dev = res.map((r) => typeof r === 'object' ? r : { port: r });
      state.ports.hidden = [];
    } else if (res) {
      state.ports.dev = res.dev || [];
      state.ports.hidden = res.hidden || [];
    }
    state.ports.scanned = true;
  } catch (e) {
    state.ports.error = errMsg(e);
  }
  state.ports.loading = false;
  renderTitlebar(); renderSidebar();
  if (state.view === 'ports') renderMain();
}

/* ----- settings ----- */
function switchRow(title, desc, on, action, extra) {
  return `<div class="optrow"><div><div class="a">${title}</div>${desc ? `<div class="b">${desc}</div>` : ''}</div>
    <span class="sp"></span>${extra || ''}
    <button class="toggle ${on ? 'on' : ''}" data-action="${action}" aria-label="${esc(title)}"></button></div>`;
}
function progressHtml(prog, busyLabel) {
  if (!prog && !busyLabel) return '';
  const pct = prog && typeof prog.percent === 'number' ? Math.max(0, Math.min(100, prog.percent)) : null;
  const msg = (prog && (prog.message || prog.stage || prog.status)) || busyLabel || '';
  return `<div style="padding:4px 0 12px">
    ${msg ? `<div class="note">${esc(msg)}${pct != null ? ` · ${Math.round(pct)}%` : ''}</div>` : ''}
    <div class="progress ${pct == null ? 'indet' : ''}"><i style="width:${pct == null ? 40 : pct}%"></i></div></div>`;
}
function settingsHtml() {
  const tabs = [
    ['general', 'General'], ['cloudflared', 'cloudflared'], ['ports', 'Ports & scanning'],
    ['appearance', 'Appearance'], ['updates', 'Updates'], ['about', 'About']
  ];
  const v = state.version ? `v${String(state.version).replace(/^v/, '')}` : '';
  return `
  <div class="ptitle">Settings</div>
  <div class="psub">Archbeam ${esc(v)} · MIT · built by Vineet Singh</div>
  <div class="setgrid">
    <div class="setnav">${tabs.map(([id, label]) =>
      `<button class="n ${state.settingsTab === id ? 'sel' : ''}" data-action="settings-tab" data-tab="${id}">${label}</button>`).join('')}
    </div>
    <div class="setmain">${settingsTabHtml()}</div>
  </div>`;
}
function settingsTabHtml() {
  const s = state.settings;
  switch (state.settingsTab) {
    case 'general':
      return `<div class="setcard"><div class="ch">Behaviour</div>
        ${switchRow('Keep running in system tray', 'Closing the window keeps projects and tunnels alive.', !!s.tray, 'set-tray')}
        ${switchRow('Start with Windows', 'Launch Archbeam minimised when you sign in.', !!s.startWithWindows, 'set-startup')}
      </div>`;
    case 'cloudflared': return cfSettingsHtml();
    case 'ports': {
      const hiddenApps = s.hiddenApps || [];
      const rows = hiddenApps.map((h) => {
        const key = typeof h === 'string' ? h : (h.key || h.name || h.label || '');
        const label = typeof h === 'string' ? h : (h.label || h.name || h.key || '');
        return `<div class="hrow"><span class="mono">${esc(label)}</span>
          <button class="btn sm ghost" data-action="settings-unhide" data-key="${esc(key)}">Unhide</button></div>`;
      }).join('');
      return `<div class="setcard"><div class="ch">Ports &amp; scanning</div>
        ${switchRow('Hide installed apps &amp; MCP servers', 'Running ports shows dev servers only.', !!s.hideNonDevPorts, 'set-hide-nondev')}
        <div class="optrow"><div><div class="a">Hidden apps</div>
          <div class="b">${hiddenApps.length} remembered. Unhide to show one in Running ports again.</div></div>
          <span class="sp"></span><button class="btn sm" data-action="goto" data-view="ports">Open Running ports</button></div>
        ${hiddenApps.length ? `<div class="hidden-list">${rows}</div>` : ''}
      </div>`;
    }
    case 'appearance': {
      const seg = (id, label) => `<button class="${(s.theme || 'dark') === id ? 'on' : ''}" data-action="set-theme" data-theme-choice="${id}">${label}</button>`;
      const accent = validAccent(s.accent);
      const isPreset = ACCENT_PRESETS.some((p) => p.value === accent);
      const swatches = ACCENT_PRESETS.map((p) =>
        `<button class="swatch ${accent === p.value ? 'sel' : ''}" style="background:${p.value}"
          data-action="set-accent" data-accent="${p.value}" title="${p.name}" aria-label="Accent ${p.name}"></button>`).join('');
      return `<div class="setcard"><div class="ch">Appearance</div>
        <div class="optrow"><div><div class="a">Theme</div><div class="b">Dark, light, or follow Windows.</div></div>
        <span class="sp"></span><span class="seg">${seg('dark', 'Dark')}${seg('light', 'Light')}${seg('system', 'System')}</span></div>
        <div class="optrow"><div><div class="a">Accent</div><div class="b">Colour for buttons, highlights and the arch.</div></div>
        <span class="sp"></span>
        <span class="accent-row">${swatches}
          <label class="swatch custom ${isPreset ? '' : 'sel'}" title="Custom colour" aria-label="Custom accent colour">
            <span class="custom-dot" style="background:${accent}"></span>
            <input type="color" id="accent-custom" value="${accent}">
          </label>
          <span class="accent-hex mono" id="accent-hex">${accent}</span>
          ${accent !== DEFAULT_ACCENT ? '<button class="btn sm ghost" data-action="set-accent" data-accent="' + DEFAULT_ACCENT + '">Reset</button>' : ''}
        </span></div>
      </div>`;
    }
    case 'updates': return updatesHtml();
    case 'about':
      return `<div class="setcard"><div class="ch">About</div>
        <div class="optrow"><div><div class="a">Archbeam ${state.version ? esc('v' + String(state.version).replace(/^v/, '')) : ''}</div>
          <div class="b">Run local projects and share them through Cloudflare Tunnels.</div></div></div>
        <div class="optrow"><div><div class="a">License</div><div class="b">MIT</div></div></div>
        <div class="optrow"><div><div class="a">Author</div><div class="b">Vineet Singh</div></div></div>
        <div class="optrow"><div><div class="a">Links</div><div class="b">Source code and website.</div></div>
          <span class="sp"></span>
          <button class="btn sm" data-action="open-external" data-url="${GITHUB_URL}">GitHub ↗</button>
          <button class="btn sm" data-action="open-external" data-url="${SITE_URL}">Website ↗</button></div>
        <div class="optrow"><div><div class="b">Archbeam is not affiliated with Cloudflare. cloudflared is a Cloudflare product; tunnels run under Cloudflare's terms.</div></div></div>
      </div>`;
    default: return '';
  }
}
function cfSettingsHtml() {
  const cf = state.cf;
  const st = cf.status;
  let statusRow;
  if (!st) {
    statusRow = `<div class="optrow"><div><div class="a">Checking…</div></div></div>`;
  } else if (st.installed) {
    statusRow = `<div class="optrow"><div>
      <div class="a"><span class="dot" style="margin-right:8px"></span>Installed and ready</div>
      <div class="b mono">${esc(st.path || '')}${st.version ? ` · ${esc(st.version)}` : ''} · ${st.managed ? 'managed by Archbeam' : 'system install'}</div></div>
      <span class="sp"></span>
      <button class="btn sm" data-action="cf-check-update" ${cf.busy ? 'disabled' : ''}>${cf.busy === 'check' ? '<span class="spin"></span>Checking…' : 'Check for update'}</button>
      ${cf.check && cf.check.updateAvailable ? `<button class="btn sm primary" data-action="cf-update" ${cf.busy ? 'disabled' : ''}>Update to ${esc(cf.check.latestVersion || '')}</button>` : ''}
    </div>
    ${cf.check && !cf.check.updateAvailable ? '<div class="note" style="padding-bottom:10px">cloudflared is up to date.</div>' : ''}`;
  } else {
    statusRow = `<div class="optrow"><div>
      <div class="a"><span class="dot red" style="margin-right:8px"></span>Not installed</div>
      <div class="b">cloudflared creates your public links. Archbeam can install it for you.</div></div>
      <span class="sp"></span>
      <button class="btn sm primary" data-action="cf-install" ${cf.busy ? 'disabled' : ''}>${cf.busy === 'install' ? '<span class="spin"></span>Installing…' : 'Install cloudflared'}</button>
    </div>`;
  }
  return `<div class="setcard"><div class="ch">cloudflared</div>
    ${statusRow}
    ${cf.busy === 'install' || cf.busy === 'update' ? progressHtml(cf.progress, cf.busy === 'install' ? 'Installing cloudflared…' : 'Updating cloudflared…') : ''}
    ${cf.error ? `<div class="err-text" style="padding:6px 0 10px">${esc(cf.error)}</div>` : ''}
    ${switchRow('Install automatically if missing', 'Download cloudflared on first launch so Share just works.', !!state.settings.autoInstallCloudflared, 'set-auto-install')}
    <div class="optrow"><div><div class="a">Install manually</div>
      <div class="b">If the automatic install fails, run this in a terminal, then restart Archbeam.</div></div></div>
    <div class="codebox" style="margin-bottom:12px"><span>${WINGET_CMD}</span><span class="sp"></span>
      <button class="btn sm" data-action="copy" data-text="${WINGET_CMD}">Copy</button></div>
  </div>`;
}
function updatesHtml() {
  const u = state.update;
  const r = u.result;
  const last = state.settings.lastUpdateCheck
    ? new Date(state.settings.lastUpdateCheck).toLocaleString() : 'never';
  let body = '';
  if (u.error) body += `<div class="err-text" style="padding:6px 0 10px">${esc(u.error)}</div>`;
  if (r && !r.updateAvailable && !u.checking) {
    body += `<div class="optrow"><div><div class="a"><span class="dot" style="margin-right:8px"></span>You're up to date</div>
      <div class="b">Archbeam ${esc(r.currentVersion || state.version || '')} is the latest version.</div></div></div>`;
  }
  if (r && r.updateAvailable) {
    body += `<div class="optrow"><div><div class="a">Archbeam ${esc(r.latestVersion || '')} is available</div>
      <div class="b">You're on ${esc(r.currentVersion || state.version || '')}.${u.downloaded ? ' Archbeam will close, update silently and reopen.' : ''}</div></div>
      <span class="sp"></span>
      ${u.downloaded
        ? `<button class="btn sm primary" data-action="update-install" ${u.installing ? 'disabled' : ''}>${u.installing ? '<span class="spin"></span>Updating…' : 'Restart to update'}</button>`
        : `<button class="btn sm primary" data-action="update-download" ${u.downloading ? 'disabled' : ''}>${u.downloading ? '<span class="spin"></span>Downloading…' : 'Download update'}</button>`}
      ${r.releaseUrl ? `<button class="btn sm" data-action="open-external" data-url="${esc(r.releaseUrl)}">Release notes ↗</button>` : ''}
    </div>
    ${u.downloading ? progressHtml(u.progress, 'Downloading update…') : ''}
    ${r.notes ? `<div class="notes-box">${esc(String(r.notes).slice(0, 2000))}</div>` : ''}`;
  }
  const vr = u.verifyResult;
  const verifyRow = `<div class="optrow"><div><div class="a">Verify download</div>
      <div class="b">Downloads are SHA-256 checked against the official GitHub release automatically. Re-check the downloaded file any time.</div></div>
      <span class="sp"></span>
      <button class="btn sm" data-action="update-verify" ${u.verifyBusy ? 'disabled' : ''}>${u.verifyBusy ? '<span class="spin"></span>Verifying…' : 'Verify download'}</button></div>
    ${vr ? `<div class="note" style="padding:2px 0 10px;${vr.ok ? 'color:var(--green)' : ''}">${vr.ok ? '✓ ' : ''}${esc(vr.message || (vr.ok ? 'Verified' : 'Not verified'))}</div>` : ''}`;
  return `<div class="setcard"><div class="ch">Updates</div>
    <div class="optrow"><div><div class="a">Current version</div>
      <div class="b mono">${esc(state.version ? 'v' + String(state.version).replace(/^v/, '') : '—')}</div></div>
      <span class="sp"></span>
      <button class="btn sm" data-action="update-check" ${u.checking ? 'disabled' : ''}>${u.checking ? '<span class="spin"></span>Checking…' : 'Check for updates'}</button></div>
    ${body}
    ${verifyRow}
    <div class="optrow"><div><div class="b">Last checked: ${esc(last)}</div></div></div>
  </div>`;
}

/* ---------- modals ---------- */
function renderModal() {
  const root = $('#modal-root');
  if (!state.modal) { root.innerHTML = ''; return; }
  const m = state.modal;
  let inner = '';
  if (m.type === 'configure') inner = configureHtml();
  else if (m.type === 'share') inner = shareHtml();
  else if (m.type === 'cf-prompt') inner = cfPromptHtml();
  else if (m.type === 'public-confirm') inner = publicConfirmHtml();
  else if (m.type === 'password-alert') inner = passwordAlertModalHtml();
  root.innerHTML = `<div class="scrim" data-action="scrim">${inner}</div>`;
  const focusEl = root.querySelector('[data-autofocus]') || root.querySelector('input');
  if (focusEl && m.type !== 'share') focusEl.focus();
}
function closeModal() {
  state.modal = null;
  state.configure = null;
  state.share = null;
  renderModal();
}

/* ----- configure ----- */
function envToText(env) {
  if (!env) return '';
  if (typeof env === 'string') return env;
  return Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n');
}
function envFromText(text, original) {
  const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
  if (typeof original === 'string') return lines.join('\n');
  const obj = {};
  for (const line of lines) {
    const i = line.indexOf('=');
    if (i > 0) obj[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return obj;
}
function openConfigure(mode, data) {
  state.configure = {
    mode,
    id: mode === 'edit' ? data.id : null,
    name: data.name || '',
    path: data.path || '',
    stack: data.stack || '',
    port: data.port || 3000,
    restartOnCrash: !!data.restartOnCrash,
    services: (Array.isArray(data.services) && data.services.length ? data.services : [{ name: 'App', command: 'npm run dev', cwd: '', env: {} }])
      .map((s) => ({ id: s.id, name: s.name || '', command: s.command || '', cwd: s.cwd || '', envText: envToText(s.env), envOriginal: s.env, running: s.running })),
    named: {
      name: (data.namedTunnel && data.namedTunnel.name) || '',
      hostname: (data.namedTunnel && data.namedTunnel.hostname) || '',
      configured: !!(data.namedTunnel && data.namedTunnel.hostname),
      login: null, busy: null, error: null, status: null, output: []
    },
    error: null
  };
  state.modal = { type: 'configure' };
  renderModal();
  refreshCfLogin();
}
function readConfigureDom() {
  const c = state.configure;
  if (!c) return;
  const get = (id) => { const el = $(id); return el ? el.value : undefined; };
  if (get('#cfg-name') !== undefined) c.name = get('#cfg-name');
  if (get('#cfg-stack') !== undefined) c.stack = get('#cfg-stack');
  if (get('#cfg-port') !== undefined) c.port = get('#cfg-port');
  if (get('#cfg-named-name') !== undefined) c.named.name = get('#cfg-named-name');
  if (get('#cfg-named-host') !== undefined) c.named.hostname = get('#cfg-named-host');
  $$('.svc-row').forEach((row, i) => {
    if (!c.services[i]) return;
    c.services[i].name = row.querySelector('.svc-name').value;
    c.services[i].command = row.querySelector('.svc-command').value;
    c.services[i].cwd = row.querySelector('.svc-cwd').value;
    c.services[i].envText = row.querySelector('.svc-env').value;
  });
}
function configureHtml() {
  const c = state.configure;
  const isEdit = c.mode === 'edit';
  const svcRows = c.services.map((s, i) => `
    <div class="svc svc-row">
      <div class="sh"><span class="dot ${s.running ? '' : 'off'}"></span>
        <span>${esc(s.name || `Service ${i + 1}`)}</span>
        ${i === 0 ? '<span class="tag">detected</span>' : ''}
        <span class="sp"></span>
        ${has('pickFile') ? `<button class="linkbtn" data-action="cfg-pick-file" data-index="${i}">pick file</button>` : ''}
        <button class="linkbtn danger" data-action="cfg-remove-service" data-index="${i}">remove</button>
      </div>
      <div class="frow">
        <div class="field"><label>Service name</label>
          <div class="finput"><input class="svc-name" value="${esc(s.name)}" placeholder="Web"></div></div>
        <div class="field" style="flex:2"><label>Start command</label>
          <div class="finput mono"><input class="svc-command" value="${esc(s.command)}" placeholder="npm run dev"></div></div>
      </div>
      <div class="field"><label>Working folder (relative, optional)</label>
        <div class="finput mono"><input class="svc-cwd" value="${esc(s.cwd)}" placeholder="project root"></div></div>
      <div class="field"><label>Environment variables</label>
        <div class="finput"><textarea class="svc-env" placeholder="KEY=VALUE — one per line">${esc(s.envText)}</textarea></div></div>
    </div>`).join('');
  const n = c.named;
  const loginLine = n.login == null ? 'Checking Cloudflare login…'
    : n.login.loggedIn ? `Logged in${n.login.account ? ` · ${esc(n.login.account)}` : ''}`
    : 'Not logged in to Cloudflare';
  return `<div class="modal" role="dialog" aria-modal="true">
    <div class="mh"><div><h2>${isEdit ? `Configure ${esc(c.name)}` : 'Add project'}</h2>
      <div class="msub">${c.stack ? `Detected as ${esc(c.stack)} · ` : ''}changes apply on next start</div></div>
      <button class="x" data-action="close-modal" aria-label="Close">✕</button></div>
    <div class="mb">
      <div class="field"><label>Project folder</label>
        <div class="finput mono"><input id="cfg-path" readonly value="${esc(c.path)}">
        ${!isEdit ? '<button class="hint" data-action="cfg-browse">Browse…</button>' : ''}</div></div>
      <div class="frow">
        <div class="field"><label>Project name</label>
          <div class="finput"><input id="cfg-name" data-autofocus value="${esc(c.name)}"></div></div>
        <div class="field"><label>Stack</label>
          <div class="finput"><input id="cfg-stack" value="${esc(c.stack)}" placeholder="Next.js, Django…"></div></div>
        <div class="field" style="flex:0 0 130px"><label>Port</label>
          <div class="finput mono"><input id="cfg-port" type="number" min="1" max="65535" value="${esc(c.port)}"></div></div>
      </div>
      <div class="subhead">Services</div>
      ${svcRows}
      <div style="margin-top:11px"><button class="btn sm" data-action="cfg-add-service">＋ Add service</button></div>
      <div class="optrow" style="margin-top:10px"><div><div class="a">Restart on crash</div>
        <div class="b">Bring the service and its tunnel back automatically.</div></div>
        <span class="sp"></span>
        <button class="toggle ${c.restartOnCrash ? 'on' : ''}" data-action="cfg-restart-toggle" aria-label="Restart on crash"></button></div>
      <div class="subhead">Own domain (named tunnel)</div>
      <div class="optrow" style="border-top:none;padding-top:6px"><div>
        <div class="a">Cloudflare login</div><div class="b">${loginLine}</div></div>
        <span class="sp"></span>
        ${n.login && n.login.loggedIn
          ? '<span class="tag green">logged in</span>'
          : `<button class="btn sm" data-action="named-login" ${n.busy ? 'disabled' : ''}>${n.busy === 'login' ? '<span class="spin"></span>Waiting for browser…' : 'Log in to Cloudflare'}</button>`}
      </div>
      <div class="frow">
        <div class="field"><label>Tunnel name</label>
          <div class="finput mono"><input id="cfg-named-name" value="${esc(n.name)}" placeholder="my-project"></div></div>
        <div class="field"><label>Hostname</label>
          <div class="finput mono"><input id="cfg-named-host" value="${esc(n.hostname)}" placeholder="dev.example.com"></div></div>
      </div>
      ${n.error ? `<div class="err-text" style="margin-top:12px">${esc(n.error)}</div>` : ''}
      ${n.status ? `<div class="note" style="margin-top:12px;color:var(--green)">${esc(n.status)}</div>` : ''}
      ${n.output.length ? `<div class="codebox" style="margin-top:12px;white-space:pre-wrap">${esc(n.output.slice(-6).join('\n'))}</div>` : ''}
      <div style="display:flex;gap:9px;margin-top:16px;flex-wrap:wrap">
        <button class="btn sm" data-action="named-setup" ${n.busy || !isEdit ? 'disabled' : ''} title="${isEdit ? '' : 'Save the project first'}">
          ${n.busy === 'setup' ? '<span class="spin"></span>Setting up…' : 'Set up own domain'}</button>
        ${n.configured && isEdit ? `<button class="btn sm primary" data-action="named-start-from-cfg">Share on my domain</button>
        <button class="btn sm danger" data-action="named-stop">Stop named tunnel</button>` : ''}
        ${!isEdit ? '<span class="note">Save the project first, then set up your domain here.</span>' : ''}
      </div>
      ${c.error ? `<div class="err-text" style="margin-top:14px">${esc(c.error)}</div>` : ''}
    </div>
    <div class="mf">
      ${isEdit ? '<button class="btn ghost" data-action="cfg-remove-project" style="color:var(--red)">Remove from Archbeam</button>' : '<span class="note">Saved per project · stored locally</span>'}
      <span class="sp"></span>
      <button class="btn ghost" data-action="close-modal">Cancel</button>
      ${isEdit
        ? '<button class="btn primary" data-action="cfg-save">Save changes</button>'
        : '<button class="btn" data-action="cfg-save">Add project</button><button class="btn primary" data-action="cfg-save-run">Add &amp; start</button>'}
    </div>
  </div>`;
}
async function refreshCfLogin() {
  if (!has('cfLoginStatus')) { if (state.configure) state.configure.named.login = { loggedIn: false }; return; }
  try {
    const res = await call('cfLoginStatus');
    const login = typeof res === 'boolean' ? { loggedIn: res } : (res || { loggedIn: false });
    if (state.configure) {
      state.configure.named.login = login;
      if (state.modal && state.modal.type === 'configure') { readConfigureDom(); renderModal(); }
    }
  } catch (e) { /* leave as checking */ }
}
async function saveConfigure(autoRun) {
  readConfigureDom();
  const c = state.configure;
  const name = c.name.trim();
  const port = parseInt(c.port, 10);
  if (!name) { c.error = 'Give the project a name.'; renderModal(); return; }
  if (!port || port < 1 || port > 65535) { c.error = 'Port must be between 1 and 65535.'; renderModal(); return; }
  const services = c.services
    .filter((s) => s.command.trim())
    .map((s, i) => ({
      id: s.id || `svc-${Date.now()}-${i}`,
      name: s.name.trim() || `Service ${i + 1}`,
      command: s.command.trim(),
      cwd: s.cwd.trim(),
      env: envFromText(s.envText, s.envOriginal)
    }));
  if (!services.length) { c.error = 'Add at least one service with a start command.'; renderModal(); return; }
  const namedTunnel = (c.named.name.trim() || c.named.hostname.trim())
    ? { name: c.named.name.trim(), hostname: c.named.hostname.trim() } : null;
  const data = {
    name, path: c.path, stack: c.stack.trim() || 'Local Project', port,
    services, restartOnCrash: c.restartOnCrash, namedTunnel
  };
  try {
    if (c.mode === 'edit') {
      await call('updateProject', { id: c.id, ...data });
      toast(`Updated ${name}`);
    } else {
      const added = await call('addProject', { ...data, autoRun: !!autoRun });
      if (added && added.id) state.selectedId = added.id;
      state.view = 'project';
      toast(autoRun ? `Added and started ${name}` : `Added ${name}`);
    }
    closeModal();
    await refreshProjects();
  } catch (e) {
    c.error = errMsg(e);
    renderModal();
  }
}

/* ----- share sheet ----- */
async function openShare(ctx) {
  state.share = {
    url: ctx.url, title: ctx.title || 'project', projectId: ctx.projectId || null,
    qr: null, qrError: null,
    passwordEnabled: !!ctx.passwordEnabled, password: ctx.password || '',
    protectedNow: !!ctx.passwordEnabled, busy: null, error: null
  };
  state.modal = { type: 'share' };
  renderModal();
  if (has('qrCode')) {
    try {
      const res = await call('qrCode', ctx.url);
      state.share.qr = typeof res === 'string' ? res : (res && (res.dataUrl || res.url));
    } catch (e) { state.share.qrError = errMsg(e); }
    if (state.modal && state.modal.type === 'share') renderModal();
  }
}
function shareHtml() {
  const s = state.share;
  const p = s.projectId ? state.projects.find((x) => x.id === s.projectId) : null;
  const tunnelRunning = !!(p && p.tunnelStatus === 'connected');
  const needsRecreate = tunnelRunning && s.passwordEnabled && !s.protectedNow;
  return `<div class="modal wide" role="dialog" aria-modal="true">
    <div class="mh"><div><h2>Share ${esc(s.title)}</h2>
      <div class="msub">Scan to open on your phone, or send the link to anyone.</div></div>
      <button class="x" data-action="close-modal" aria-label="Close">✕</button></div>
    <div class="mb"><div class="sharewrap">
      <div class="qr">${s.qr ? `<img src="${esc(s.qr)}" alt="QR code for ${esc(s.url)}">`
        : s.qrError ? 'QR unavailable' : 'Generating QR…'}</div>
      <div class="share-side">
        <div class="field"><label>Public link</label>
          <div class="finput mono"><input readonly value="${esc(s.url)}">
          <button class="hint" data-action="copy" data-text="${esc(s.url)}" style="color:var(--amber2);font-weight:700">Copy</button></div></div>
        <div class="share-btns">
          <button class="btn sm" data-action="share-via" data-via="whatsapp">WhatsApp</button>
          <button class="btn sm" data-action="share-via" data-via="telegram">Telegram</button>
          <button class="btn sm" data-action="share-via" data-via="email">Email</button>
        </div>
        <div class="optrow" style="margin-top:8px"><div><div class="a">Password protect</div>
          <div class="b">Visitors enter a password before the project loads.${tunnelRunning && !s.protectedNow ? ' Applies when the tunnel restarts.' : ''}</div></div>
          <span class="sp"></span>
          <button class="toggle ${s.passwordEnabled ? 'on' : ''}" data-action="share-pw-toggle" aria-label="Password protect"></button></div>
        ${s.passwordEnabled ? `<div class="inline-field" style="margin-top:4px">
          <input id="share-pw" type="text" placeholder="password" value="${esc(s.password)}" autocomplete="off" style="flex:1">
          <button class="btn sm" data-action="share-pw-generate">Generate</button>
          <button class="btn sm" data-action="share-pw-copy">Copy</button>
        </div>
        ${needsRecreate ? `<div style="margin-top:12px"><button class="btn sm primary" data-action="share-recreate-pw" ${s.busy ? 'disabled' : ''}>
          ${s.busy ? '<span class="spin"></span>Recreating…' : 'Restart tunnel with password'}</button>
          <span class="note" style="margin-left:8px">The link will change.</span></div>` : ''}` : ''}
        <div class="optrow"><div><div class="a">Auto-close</div>
          <div class="b">The tunnel closes when the project stops or you close it here. Quick-tunnel links stop working after that.</div></div></div>
        ${s.error ? `<div class="err-text" style="margin-top:10px">${esc(s.error)}</div>` : ''}
      </div>
    </div></div>
    <div class="mf"><span class="note">⚠ Anyone with this link can reach your dev server while it's open.</span>
      <span class="sp"></span>
      ${tunnelRunning ? '<button class="btn danger" data-action="share-close-tunnel">Close tunnel</button>' : ''}
      <button class="btn primary" data-action="close-modal">Done</button></div>
  </div>`;
}

/* ----- cloudflared prompt / public-link confirm ----- */
function cfPromptHtml() {
  const cf = state.cf;
  return `<div class="modal narrow" role="dialog" aria-modal="true">
    <div class="mh"><div><div class="arch" style="margin-bottom:14px"></div>
      <h2>Install cloudflared</h2>
      <div class="msub">Public links run through Cloudflare's tunnel tool, cloudflared. It's a one-time install — no account needed for quick tunnels.</div></div></div>
    <div class="mb">
      ${cf.busy === 'install' ? progressHtml(cf.progress, 'Installing cloudflared…') : ''}
      ${cf.error ? `<div class="err-text" style="margin-bottom:12px">${esc(cf.error)}</div>` : ''}
      <div class="note" style="margin-bottom:8px">Or install it yourself:</div>
      <div class="codebox"><span>${WINGET_CMD}</span><span class="sp"></span>
        <button class="btn sm" data-action="copy" data-text="${WINGET_CMD}">Copy</button></div>
    </div>
    <div class="mf"><button class="btn ghost" data-action="cf-prompt-dismiss">Not now</button>
      <span class="sp"></span>
      <button class="btn primary" data-action="cf-install" ${cf.busy ? 'disabled' : ''}>
        ${cf.busy === 'install' ? '<span class="spin"></span>Installing…' : 'Install cloudflared'}</button></div>
  </div>`;
}
function publicConfirmHtml() {
  return `<div class="modal narrow" role="dialog" aria-modal="true">
    <div class="mh"><div><h2>Create a public link?</h2>
      <div class="msub">Anyone with the link can open this project from the internet while the tunnel is open — including anything your dev server exposes. Close the tunnel when you're done, and use a password for anything sensitive.</div></div></div>
    <div class="mf"><button class="btn ghost" data-action="close-modal">Cancel</button>
      <span class="sp"></span>
      <button class="btn primary" data-action="public-confirm-yes">Create public link</button></div>
  </div>`;
}
function gatePublicLink(action) {
  if (state.settings.publicLinkConfirmed) { action(); return; }
  state.pendingPublicAction = action;
  state.modal = { type: 'public-confirm' };
  renderModal();
}
function handleTunnelError(e) {
  const msg = errMsg(e);
  if (/cloudflared/i.test(msg)) {
    state.cf.error = null;
    state.modal = { type: 'cf-prompt' };
    renderModal();
    refreshCfStatus();
  } else {
    toast(msg);
  }
}

/* ---------- command palette ---------- */
function paletteActions() {
  const p = selectedProject();
  const acts = [
    { label: 'Add project…', hint: 'folder', run: () => addProjectFlow() },
    { label: 'Go to running ports', hint: 'ports', run: () => { state.view = 'ports'; render(); scanPorts(); } },
    { label: 'Rescan ports', hint: 'ports', run: () => { state.view = 'ports'; render(); scanPorts(); } },
    { label: 'Go to settings', hint: 'settings', run: () => { state.view = 'settings'; render(); } },
    { label: 'Quick tunnel for a port…', hint: 'tunnel', run: () => {
        const input = $('#side-quick-input') || $('#empty-quick-input');
        if (input) input.focus(); else { state.view = 'ports'; render(); scanPorts(); }
      } }
  ];
  if (p) {
    acts.push(p.running
      ? { label: `Stop ${p.name}`, hint: 'project', run: () => toggleRun(p, false) }
      : { label: `Start ${p.name}`, hint: 'project', run: () => toggleRun(p, true) });
    acts.push({ label: `Configure ${p.name}`, hint: 'project', run: () => openConfigure('edit', p) });
    if (p.tunnelStatus === 'connected' && p.tunnelUrl) {
      acts.push({ label: 'Copy public link', hint: hostOf(p.tunnelUrl), run: () => copyWithFeedback(p.tunnelUrl) });
      acts.push({ label: 'QR & share', hint: 'tunnel', run: () => openShare({ url: p.tunnelUrl, title: p.name, projectId: p.id, passwordEnabled: p.passwordProtected, password: p.password }) });
      acts.push({ label: 'Close tunnel', hint: 'tunnel', run: () => closeTunnel(p) });
    } else {
      acts.push({ label: `Create public link for ${p.name}`, hint: 'tunnel', run: () => createProjectTunnel(p) });
    }
  }
  state.projects.forEach((proj) => {
    if (!p || proj.id !== p.id) {
      acts.push({ label: `Open ${proj.name}`, hint: `:${proj.port}`, run: () => { state.selectedId = proj.id; state.view = 'project'; render(); } });
    }
  });
  return acts;
}
function fuzzyMatch(query, text) {
  const q = query.toLowerCase().replace(/\s+/g, '');
  const t = text.toLowerCase();
  let i = 0;
  for (const ch of t) { if (ch === q[i]) i++; if (i === q.length) return true; }
  return q.length === 0;
}
function openPalette() {
  state.palette = { query: '', index: 0, items: paletteActions() };
  renderPalette();
  const input = $('#palette-input');
  if (input) input.focus();
}
function closePalette() { state.palette = null; $('#palette-root').innerHTML = ''; }
function renderPalette() {
  const root = $('#palette-root');
  if (!state.palette) { root.innerHTML = ''; return; }
  const items = state.palette.items;
  root.innerHTML = `<div class="palette-scrim" data-action="palette-scrim"><div class="palette">
    <input id="palette-input" type="text" placeholder="Type a command…" value="${esc(state.palette.query)}" autocomplete="off">
    <div class="items">${items.length
      ? items.map((a, i) => `<button class="item ${i === state.palette.index ? 'sel' : ''}" data-action="palette-run" data-index="${i}">
          <span>${esc(a.label)}</span><span class="hint">${esc(a.hint || '')}</span></button>`).join('')
      : '<div class="none">No matching commands</div>'}
    </div></div></div>`;
}

/* ---------- actions / flows ---------- */
async function refreshProjects() {
  try {
    const list = await call('listProjects');
    if (Array.isArray(list)) state.projects = list;
  } catch (e) { /* keep current */ }
  if (!state.projects.find((p) => p.id === state.selectedId)) {
    state.selectedId = state.projects.length ? state.projects[0].id : null;
  }
  render();
}
async function refreshQuickTunnels() {
  try {
    const list = await call('listQuickTunnels');
    if (Array.isArray(list)) state.quickTunnels = list;
  } catch (e) { /* keep */ }
  renderTitlebar(); renderSidebar();
  if (state.view === 'ports') renderMain();
}
async function refreshCfStatus() {
  if (!has('cloudflaredStatus')) return null;
  try {
    state.cf.status = await call('cloudflaredStatus');
  } catch (e) { state.cf.status = { installed: false }; }
  renderTitlebar(); renderSidebar();
  if (state.view === 'settings' && state.settingsTab === 'cloudflared') renderMain();
  return state.cf.status;
}
async function addProjectFlow() {
  try {
    const detected = await call('pickFolder');
    if (!detected) return;
    openConfigure('add', detected);
  } catch (e) { toast(errMsg(e)); }
}
async function toggleRun(p, start) {
  state.busy['run-' + p.id] = true;
  renderMain();
  try {
    await call(start ? 'startProject' : 'stopProject', p.id);
  } catch (e) { toast(errMsg(e)); }
  state.busy['run-' + p.id] = false;
  await refreshProjects();
}
function createProjectTunnel(p) {
  if (blockIfPasswordMissing(p)) return;
  const opts = tunnelOptsFor(p);
  gatePublicLink(async () => {
    try {
      await call('createTunnel', p.id, {
        passwordEnabled: !!opts.passwordEnabled,
        password: opts.passwordEnabled ? String(opts.password).trim() : undefined,
        blockSensitiveFiles: opts.blockSensitiveFiles !== false
      });
    } catch (e) { handleTunnelError(e); }
    await refreshProjects();
  });
}
async function closeTunnel(p) {
  try {
    if (p.tunnelKind === 'named' && has('stopNamedTunnel')) await call('stopNamedTunnel', p.id);
    else await call('terminateTunnel', p.id);
  } catch (e) { toast(errMsg(e)); }
  await refreshProjects();
}
function createQuick(input, options) {
  const value = String(input || '').trim();
  if (!value) { toast('Enter a port or localhost link'); return; }
  gatePublicLink(async () => {
    try {
      await call('createQuickTunnel', value, options || {});
    } catch (e) { handleTunnelError(e); }
    await refreshQuickTunnels();
    if (!state.projects.length) render();
  });
}
async function generatePasswordInto(apply) {
  let pw = null;
  try { pw = await call('generatePassword'); } catch (e) { /* fallback below */ }
  if (!pw || typeof pw !== 'string') {
    const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';
    pw = Array.from({ length: 14 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  }
  apply(pw);
}
async function cfInstallOrUpdate(kind) {
  state.cf.busy = kind;
  state.cf.error = null;
  state.cf.progress = null;
  if (state.modal && state.modal.type === 'cf-prompt') renderModal();
  if (state.view === 'settings') renderMain();
  try {
    await call(kind === 'install' ? 'cloudflaredInstall' : 'cloudflaredUpdate');
    state.cf.check = null;
    await refreshCfStatus();
    if (state.cf.status && state.cf.status.installed) {
      toast('cloudflared ready');
      if (state.modal && state.modal.type === 'cf-prompt') closeModal();
    }
  } catch (e) {
    state.cf.error = errMsg(e);
  }
  state.cf.busy = null;
  state.cf.progress = null;
  if (state.modal && state.modal.type === 'cf-prompt') renderModal();
  render();
}
function validTunnelName(name) { return /^[a-z0-9][a-z0-9-]{0,62}$/i.test(name); }
function validHostname(host) {
  return /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i.test(host);
}

const actions = {
  'open-palette': () => openPalette(),
  'banner-dismiss': () => { state.bannerDismissed = true; renderBanner(); },
  'banner-update': () => { state.view = 'settings'; state.settingsTab = 'updates'; render(); },
  'add-project': () => addProjectFlow(),
  'select-project': (el) => { state.selectedId = el.dataset.id; state.view = 'project'; state.logFilter = 'all'; state.logSearch = ''; render(); },
  'goto': (el) => {
    state.view = el.dataset.view;
    render();
    if (state.view === 'ports') scanPorts();
  },
  'goto-settings': (el) => { state.view = 'settings'; state.settingsTab = el.dataset.tab || 'general'; render(); },
  'settings-tab': (el) => { state.settingsTab = el.dataset.tab; renderMain(); },
  'copy': (el) => copyWithFeedback(el.dataset.text, el),
  'open-external': (el) => call('openExternal', el.dataset.url).catch((e) => toast(errMsg(e))),

  'side-quick-create': () => { const i = $('#side-quick-input'); createQuick(i && i.value); if (i) i.value = ''; },
  'empty-quick-create': () => { const i = $('#empty-quick-input'); createQuick(i && i.value); },
  'qt-terminate': async (el) => {
    try { await call('terminateQuickTunnel', el.dataset.id); } catch (e) { toast(errMsg(e)); }
    await refreshQuickTunnels();
    if (!state.projects.length) render();
  },

  'start-project': () => { const p = selectedProject(); if (p) toggleRun(p, true); },
  'stop-project': () => { const p = selectedProject(); if (p) toggleRun(p, false); },
  'configure': () => { const p = selectedProject(); if (p) openConfigure('edit', p); },
  'open-editor': async () => {
    const p = selectedProject(); if (!p) return;
    try { await call('openInEditor', p.id); } catch (e) { toast(errMsg(e)); }
  },
  'open-local': () => { const p = selectedProject(); if (p) call('openExternal', `http://localhost:${p.port}`); },

  'tunnel-pw-toggle': () => { const p = selectedProject(); const o = tunnelOptsFor(p); o.passwordEnabled = !o.passwordEnabled; o.passwordError = false; renderMain(); if (o.passwordEnabled) { const i = $('#tunnel-pw'); if (i) i.focus(); } },
  'tunnel-pw-show': () => { const p = selectedProject(); if (!p) return; const o = tunnelOptsFor(p); o.showPassword = !o.showPassword; renderMain(); },
  'password-alert-ok': () => { closeModal(); const i = $('#tunnel-pw'); if (i) { i.focus(); i.select(); } },
  'tunnel-domain-toggle': () => { const p = selectedProject(); const o = tunnelOptsFor(p); o.ownDomain = !o.ownDomain; renderMain(); },
  'tunnel-block-toggle': async () => {
    const p = selectedProject(); if (!p) return;
    const o = tunnelOptsFor(p);
    o.blockSensitiveFiles = !o.blockSensitiveFiles;
    renderMain();
    try { await call('setBlockSensitiveFiles', p.id, o.blockSensitiveFiles); }
    catch (e) { toast(errMsg(e)); }
    await refreshProjectsSilent();
    renderTitlebar(); renderSidebar();
    if (!state.modal) renderMain();
  },
  'stop-all-tunnels': async () => {
    try {
      await call('stopAllTunnels');
      toast('All tunnels closed — projects keep running locally');
    } catch (e) { toast(errMsg(e)); }
    await refreshProjects();
    await refreshQuickTunnels();
  },
  'tunnel-pw-generate': () => {
    const p = selectedProject(); const o = tunnelOptsFor(p);
    generatePasswordInto((pw) => { o.password = pw; o.passwordError = false; const i = $('#tunnel-pw'); if (i) { i.value = pw; i.classList.remove('input-error'); } const a = $('.pw-alert'); if (a) a.remove(); });
  },
  'create-tunnel': () => { const p = selectedProject(); if (p) createProjectTunnel(p); },
  'new-link': async () => {
    const p = selectedProject(); if (!p) return;
    await closeTunnel(p);
    createProjectTunnel(selectedProject() || p);
  },
  'close-tunnel': () => { const p = selectedProject(); if (p) closeTunnel(p); },
  'start-named': () => {
    const p = selectedProject(); if (!p) return;
    if (blockIfPasswordMissing(p)) return;
    const opts = tunnelOptsFor(p);
    gatePublicLink(async () => {
      try {
        await call('startNamedTunnel', p.id, {
          passwordEnabled: !!opts.passwordEnabled,
          password: opts.passwordEnabled ? String(opts.password).trim() : undefined,
          blockSensitiveFiles: opts.blockSensitiveFiles !== false
        });
      }
      catch (e) { handleTunnelError(e); }
      await refreshProjects();
    });
  },
  'open-share': () => {
    const p = selectedProject();
    if (p && p.tunnelUrl) openShare({ url: p.tunnelUrl, title: p.name, projectId: p.id, passwordEnabled: p.passwordProtected, password: p.password });
  },

  'log-filter': (el) => { state.logFilter = el.dataset.filter; renderMain(); },
  'clear-logs': async () => {
    const p = selectedProject(); if (!p) return;
    try { await call('clearLogs', p.id); } catch (e) { toast(errMsg(e)); }
    p.logs = [];
    renderMain();
  },
  'export-logs': async () => {
    const p = selectedProject(); if (!p) return;
    if (has('exportLogs')) {
      try {
        const res = await call('exportLogs', p.id);
        toast(typeof res === 'string' ? `Logs exported to ${res}` : 'Logs exported');
      } catch (e) { toast(errMsg(e)); }
    } else {
      const blob = new Blob([(p.logs || []).join('\n')], { type: 'text/plain' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${p.name}-logs.txt`;
      a.click();
      URL.revokeObjectURL(a.href);
    }
  },

  /* ports */
  'ports-rescan': () => scanPorts(),
  'ports-show-all': () => { state.ports.showAll = !state.ports.showAll; renderMain(); },
  'port-tunnel': (el) => createQuick(el.dataset.port),
  'port-hide': async (el) => {
    try { await call('setPortVisibility', el.dataset.key, true); } catch (e) { toast(errMsg(e)); }
    scanPorts();
  },
  'port-unhide': async (el) => {
    try { await call('setPortVisibility', el.dataset.key, false); } catch (e) { toast(errMsg(e)); }
    scanPorts();
  },

  /* settings */
  'set-tray': async () => { await saveSettings({ tray: !state.settings.tray }); renderMain(); },
  'set-startup': async () => { await saveSettings({ startWithWindows: !state.settings.startWithWindows }); renderMain(); },
  'set-hide-nondev': async () => { await saveSettings({ hideNonDevPorts: !state.settings.hideNonDevPorts }); renderMain(); },
  'set-auto-install': async () => { await saveSettings({ autoInstallCloudflared: !state.settings.autoInstallCloudflared }); renderMain(); },
  'set-theme': async (el) => { await saveSettings({ theme: el.dataset.themeChoice }); renderMain(); },
  'set-accent': async (el) => { await saveSettings({ accent: validAccent(el.dataset.accent) }); renderMain(); },
  'settings-unhide': async (el) => {
    const key = el.dataset.key;
    try { await call('setPortVisibility', key, false); } catch (e) { /* still update settings */ }
    const hiddenApps = (state.settings.hiddenApps || []).filter((h) =>
      (typeof h === 'string' ? h : (h.key || h.name || h.label)) !== key);
    const unhiddenApps = Array.from(new Set([...(state.settings.unhiddenApps || []), key]));
    await saveSettings({ hiddenApps, unhiddenApps });
    renderMain();
    if (state.ports.scanned) scanPorts();
  },
  'cf-install': () => cfInstallOrUpdate('install'),
  'cf-update': () => cfInstallOrUpdate('update'),
  'cf-check-update': async () => {
    state.cf.busy = 'check'; state.cf.error = null; renderMain();
    try { state.cf.check = await call('cloudflaredCheckUpdate'); }
    catch (e) { state.cf.error = errMsg(e); }
    state.cf.busy = null;
    renderMain();
  },
  'cf-prompt-dismiss': async () => {
    await saveSettings({ cloudflaredPromptDismissed: true });
    closeModal();
  },
  'update-check': async () => {
    state.update.checking = true; state.update.error = null; renderMain();
    try {
      state.update.result = await call('checkAppUpdate');
      const patch = { lastUpdateCheck: new Date().toISOString() };
      if (state.update.result && state.update.result.updateAvailable) {
        patch.updateAvailable = {
          version: state.update.result.latestVersion,
          url: state.update.result.releaseUrl || null
        };
        state.bannerDismissed = false;
      } else patch.updateAvailable = null;
      await saveSettings(patch);
    } catch (e) { state.update.error = errMsg(e); }
    state.update.checking = false;
    renderBanner(); renderMain();
  },
  'update-download': async () => {
    state.update.downloading = true; state.update.error = null; state.update.progress = null; renderMain();
    try {
      const res = await call('downloadAppUpdate');
      state.update.downloaded = true;
      state.update.kind = res && res.kind;
      state.update.size = res && res.size;
      state.update.verifyResult = res && res.verified
        ? { ok: true, message: 'Verified — this download matches the official GitHub release checksum.' }
        : null;
      toast(res && res.kind === 'delta'
        ? `Update downloaded (${Math.max(1, Math.round((res.size || 0) / 1048576))} MB) and verified`
        : 'Update downloaded and verified');
    } catch (e) { state.update.error = errMsg(e); }
    state.update.downloading = false; state.update.progress = null;
    renderMain();
  },
  'update-verify': async () => {
    state.update.verifyBusy = true; state.update.verifyResult = null; renderMain();
    try {
      state.update.verifyResult = await call('verifyDownloadedUpdate');
    } catch (e) {
      state.update.verifyResult = { ok: false, message: errMsg(e) };
    }
    state.update.verifyBusy = false;
    renderMain();
  },
  'update-install': async () => {
    state.update.installing = true; state.update.error = null; renderMain();
    try {
      const res = await call('installAppUpdate');
      if (res && !res.started) state.update.installing = false;
    } catch (e) {
      state.update.installing = false;
      state.update.error = errMsg(e);
    }
    renderMain();
  },

  /* modals */
  'close-modal': () => closeModal(),
  'scrim': (el, ev) => { if (ev.target === el) closeModal(); },
  'public-confirm-yes': async () => {
    const action = state.pendingPublicAction;
    state.pendingPublicAction = null;
    closeModal();
    await saveSettings({ publicLinkConfirmed: true });
    if (action) action();
  },
  'cfg-browse': async () => {
    try {
      const detected = await call('pickFolder');
      if (detected) openConfigure('add', detected);
    } catch (e) { toast(errMsg(e)); }
  },
  'cfg-add-service': () => {
    readConfigureDom();
    state.configure.services.push({ name: `Service ${state.configure.services.length + 1}`, command: '', cwd: '', envText: '', envOriginal: {} });
    renderModal();
  },
  'cfg-remove-service': (el) => {
    readConfigureDom();
    if (state.configure.services.length <= 1) { toast('At least one service is required'); return; }
    state.configure.services.splice(Number(el.dataset.index), 1);
    renderModal();
  },
  'cfg-pick-file': async (el) => {
    readConfigureDom();
    const i = Number(el.dataset.index);
    try {
      const picked = await call('pickFile', state.configure.path);
      if (!picked) return;
      const svc = state.configure.services[i];
      svc.command = picked.suggestedCommand || picked.command || svc.command;
      if (!svc.name.trim() && picked.fileName) svc.name = picked.fileName;
      const root = state.configure.path;
      if (root && picked.dirPath && picked.dirPath.toLowerCase().startsWith(root.toLowerCase())) {
        svc.cwd = picked.dirPath.slice(root.length).replace(/^[\\/]+/, '');
      }
      renderModal();
    } catch (e) { toast(errMsg(e)); }
  },
  'cfg-restart-toggle': () => {
    readConfigureDom();
    state.configure.restartOnCrash = !state.configure.restartOnCrash;
    renderModal();
  },
  'cfg-save': () => saveConfigure(false),
  'cfg-save-run': () => saveConfigure(true),
  'cfg-remove-project': async () => {
    const c = state.configure;
    try { await call('removeProject', c.id); } catch (e) { toast(errMsg(e)); return; }
    closeModal();
    state.selectedId = null;
    await refreshProjects();
    toast('Removed from Archbeam');
  },
  'named-login': async () => {
    readConfigureDom();
    const c = state.configure;
    c.named.busy = 'login'; c.named.error = null; renderModal();
    try {
      await call('cfLogin');
      c.named.status = 'Login finished — checking status…';
    } catch (e) { c.named.error = errMsg(e); }
    c.named.busy = null;
    renderModal();
    refreshCfLogin();
  },
  'named-setup': async () => {
    readConfigureDom();
    const c = state.configure;
    const name = c.named.name.trim();
    const hostname = c.named.hostname.trim().toLowerCase();
    if (!validTunnelName(name)) { c.named.error = 'Tunnel name: letters, numbers and hyphens only (e.g. my-project).'; renderModal(); return; }
    if (!validHostname(hostname)) { c.named.error = 'Hostname must be a domain you control on Cloudflare (e.g. dev.example.com).'; renderModal(); return; }
    c.named.busy = 'setup'; c.named.error = null; c.named.status = null; renderModal();
    try {
      await call('namedTunnelSetup', { projectId: c.id, name, hostname });
      c.named.configured = true;
      c.named.status = `Own domain ready: https://${hostname}`;
      await refreshProjectsSilent();
    } catch (e) {
      const msg = errMsg(e);
      if (/cloudflared/i.test(msg)) { closeModal(); handleTunnelError(e); return; }
      c.named.error = msg;
    }
    c.named.busy = null;
    if (state.modal && state.modal.type === 'configure') renderModal();
  },
  'named-start-from-cfg': () => {
    const id = state.configure.id;
    closeModal();
    const p = state.projects.find((x) => x.id === id);
    if (p) { state.selectedId = p.id; state.view = 'project'; render(); actions['start-named'](); }
  },
  'named-stop': async () => {
    const c = state.configure;
    try { await call('stopNamedTunnel', c.id); toast('Named tunnel stopped'); }
    catch (e) { c.named.error = errMsg(e); renderModal(); }
    await refreshProjectsSilent();
  },

  /* share */
  'share-via': (el) => {
    const s = state.share;
    const text = encodeURIComponent(`${s.title} — ${s.url}`);
    const url = encodeURIComponent(s.url);
    const links = {
      whatsapp: `https://wa.me/?text=${text}`,
      telegram: `https://t.me/share/url?url=${url}&text=${encodeURIComponent(s.title)}`,
      email: `mailto:?subject=${encodeURIComponent(`Archbeam: ${s.title}`)}&body=${text}`
    };
    call('openExternal', links[el.dataset.via]).catch((e) => toast(errMsg(e)));
  },
  'share-pw-toggle': () => {
    const i = $('#share-pw');
    if (i) state.share.password = i.value;
    state.share.passwordEnabled = !state.share.passwordEnabled;
    renderModal();
  },
  'share-pw-generate': () => generatePasswordInto((pw) => {
    state.share.password = pw;
    const i = $('#share-pw'); if (i) i.value = pw;
  }),
  'share-pw-copy': (el) => {
    const i = $('#share-pw');
    const pw = i ? i.value : state.share.password;
    if (pw) copyWithFeedback(pw, el);
  },
  'share-recreate-pw': async () => {
    const s = state.share;
    const i = $('#share-pw');
    if (i) s.password = i.value;
    s.password = String(s.password || '').trim();
    if (!s.password) { s.error = 'Enter a password first. Password protection is on, but no password is set.'; renderModal(); const i2 = $('#share-pw'); if (i2) i2.focus(); return; }
    s.busy = true; s.error = null; renderModal();
    try {
      await call('terminateTunnel', s.projectId);
      const proj = state.projects.find((x) => x.id === s.projectId);
      await call('createTunnel', s.projectId, {
        passwordEnabled: true,
        password: s.password,
        blockSensitiveFiles: proj ? proj.blockSensitiveFiles !== false : true
      });
      await refreshProjectsSilent();
      const p = state.projects.find((x) => x.id === s.projectId);
      if (p && p.tunnelUrl) {
        s.url = p.tunnelUrl;
        s.protectedNow = true;
        s.qr = null;
        if (has('qrCode')) {
          const res = await call('qrCode', s.url);
          s.qr = typeof res === 'string' ? res : (res && (res.dataUrl || res.url));
        }
        toast('Tunnel restarted with password — new link');
      } else {
        s.error = 'Tunnel is restarting; the new link will appear on the project page.';
      }
    } catch (e) { s.error = errMsg(e); }
    s.busy = null;
    if (state.modal && state.modal.type === 'share') renderModal();
    render();
  },
  'share-close-tunnel': async () => {
    const s = state.share;
    const p = state.projects.find((x) => x.id === s.projectId);
    closeModal();
    if (p) await closeTunnel(p);
  },

  /* palette */
  'palette-scrim': (el, ev) => { if (ev.target === el) closePalette(); },
  'palette-run': (el) => runPaletteItem(Number(el.dataset.index))
};
async function refreshProjectsSilent() {
  try {
    const list = await call('listProjects');
    if (Array.isArray(list)) state.projects = list;
  } catch (e) { /* keep */ }
}
function runPaletteItem(index) {
  const item = state.palette && state.palette.items[index];
  closePalette();
  if (item) item.run();
}

/* ---------- event wiring ---------- */
document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-action]');
  if (!el) return;
  const fn = actions[el.dataset.action];
  if (fn) fn(el, ev);
});
document.addEventListener('input', (ev) => {
  const id = ev.target.id;
  if (id === 'project-search') { state.search = ev.target.value; renderProjectList(); }
  else if (id === 'log-search') {
    state.logSearch = ev.target.value;
    const p = selectedProject();
    const body = $('#log-body');
    if (p && body) {
      const lines = (p.logs || []).filter(logMatches);
      body.innerHTML = lines.length ? lines.map(logLineHtml).join('') : '<div class="empty">No matching output.</div>';
      body.scrollTop = body.scrollHeight;
    }
  } else if (id === 'tunnel-pw') {
    const p = selectedProject();
    if (p) {
      const o = tunnelOptsFor(p);
      o.password = ev.target.value;
      if (o.passwordError && ev.target.value.trim()) {
        o.passwordError = false;
        ev.target.classList.remove('input-error');
        const a = $('.pw-alert'); if (a) a.remove();
      }
    }
  } else if (id === 'accent-custom') {
    // Live preview while picking; saved on change (picker close).
    state.settings.accent = validAccent(ev.target.value);
    applyTheme();
    const hex = $('#accent-hex');
    if (hex) hex.textContent = state.settings.accent;
    const dot = $('.custom-dot');
    if (dot) dot.style.background = state.settings.accent;
  } else if (id === 'share-pw') {
    if (state.share) state.share.password = ev.target.value;
  } else if (id === 'palette-input') {
    state.palette.query = ev.target.value;
    state.palette.items = paletteActions().filter((a) => fuzzyMatch(state.palette.query, a.label));
    state.palette.index = 0;
    const pos = ev.target.selectionStart;
    renderPalette();
    const input = $('#palette-input');
    input.focus();
    input.setSelectionRange(pos, pos);
  }
});
document.addEventListener('change', async (ev) => {
  if (ev.target.id === 'accent-custom') {
    await saveSettings({ accent: validAccent(ev.target.value) });
    renderMain();
  }
});
document.addEventListener('keydown', (ev) => {
  const tag = (ev.target.tagName || '').toLowerCase();
  const typing = tag === 'input' || tag === 'textarea' || ev.target.isContentEditable;
  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'k') {
    ev.preventDefault();
    if (state.palette) closePalette(); else openPalette();
    return;
  }
  if (state.palette) {
    if (ev.key === 'Escape') { ev.preventDefault(); closePalette(); }
    else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      const n = state.palette.items.length;
      if (n) {
        state.palette.index = (state.palette.index + (ev.key === 'ArrowDown' ? 1 : -1) + n) % n;
        const q = state.palette.query;
        renderPalette();
        const input = $('#palette-input');
        input.focus();
        input.setSelectionRange(q.length, q.length);
        const sel = $('.palette .item.sel');
        if (sel) sel.scrollIntoView({ block: 'nearest' });
      }
    } else if (ev.key === 'Enter') {
      ev.preventDefault();
      runPaletteItem(state.palette.index);
    }
    return;
  }
  if (ev.key === 'Escape' && state.modal) { closeModal(); return; }
  if (ev.key === '/' && !typing) {
    const input = $('#project-search');
    if (input) { ev.preventDefault(); input.focus(); input.select(); }
    return;
  }
  if (ev.key === 'Enter' && !typing && ev.target.id === 'drop-zone') { addProjectFlow(); return; }
  if (ev.key === 'Enter' && ev.target.id === 'side-quick-input') { actions['side-quick-create'](); return; }
  if (ev.key === 'Enter' && ev.target.id === 'empty-quick-input') { actions['empty-quick-create'](); }
});

/* drag & drop a project folder */
let dragDepth = 0;
window.addEventListener('dragenter', (ev) => {
  ev.preventDefault();
  dragDepth++;
  $('#drop-overlay').hidden = false;
  const zone = $('#drop-zone');
  if (zone) zone.classList.add('over');
});
window.addEventListener('dragover', (ev) => ev.preventDefault());
window.addEventListener('dragleave', (ev) => {
  ev.preventDefault();
  if (--dragDepth <= 0) {
    dragDepth = 0;
    $('#drop-overlay').hidden = true;
    const zone = $('#drop-zone');
    if (zone) zone.classList.remove('over');
  }
});
window.addEventListener('drop', async (ev) => {
  ev.preventDefault();
  dragDepth = 0;
  $('#drop-overlay').hidden = true;
  const files = ev.dataTransfer && ev.dataTransfer.files;
  const file = files && files[0];
  const path = file && file.path;
  if (path && has('detectPath')) {
    try {
      const detected = await call('detectPath', path);
      if (detected) { openConfigure('add', detected); return; }
      toast('Could not detect a project in that folder');
      return;
    } catch (e) { toast(errMsg(e)); return; }
  }
  addProjectFlow();
});

/* ---------- live updates from main ---------- */
function subscribe() {
  if (has('onStateUpdated')) {
    api.onStateUpdated((payload) => {
      const list = Array.isArray(payload) ? payload : (payload && payload.projects);
      if (!Array.isArray(list)) return;
      state.projects = list;
      if (!state.projects.find((p) => p.id === state.selectedId)) {
        state.selectedId = state.projects.length ? state.projects[0].id : null;
      }
      renderTitlebar(); renderSidebar();
      if (!state.modal) renderMain();
    });
  }
  if (has('onLogAppended')) {
    api.onLogAppended((payload) => {
      if (!payload) return;
      const projectId = payload.projectId || payload.id;
      const lines = payload.lines || (payload.line ? [payload.line] : []);
      const p = state.projects.find((x) => x.id === projectId);
      if (p) {
        p.logs = (p.logs || []).concat(lines).slice(-2000);
      }
      const sel = selectedProject();
      if (!sel || sel.id !== projectId || state.view !== 'project' || state.modal) return;
      const body = $('#log-body');
      if (!body) return;
      const nearBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 80;
      const emptyEl = body.querySelector('.empty');
      const visible = lines.filter(logMatches);
      if (visible.length) {
        if (emptyEl) body.innerHTML = '';
        body.insertAdjacentHTML('beforeend', visible.map(logLineHtml).join(''));
        if (nearBottom) body.scrollTop = body.scrollHeight;
      }
    });
  }
  if (has('onQuickTunnelsUpdated')) {
    api.onQuickTunnelsUpdated((payload) => {
      const list = Array.isArray(payload) ? payload : (payload && payload.quickTunnels);
      if (!Array.isArray(list)) return;
      const wasEmpty = !state.projects.length && !state.quickTunnels.length;
      state.quickTunnels = list;
      renderTitlebar();
      if (wasEmpty !== (!state.projects.length && !state.quickTunnels.length)) render();
      else {
        renderSidebar();
        if (state.view === 'ports' && !state.modal) renderMain();
      }
    });
  }
  if (has('onCloudflaredProgress')) {
    api.onCloudflaredProgress((payload) => {
      state.cf.progress = typeof payload === 'number' ? { percent: payload } : payload;
      if (state.modal && state.modal.type === 'cf-prompt') renderModal();
      else if (state.view === 'settings' && state.settingsTab === 'cloudflared') renderMain();
    });
  }
  if (has('onUpdateProgress')) {
    api.onUpdateProgress((payload) => {
      state.update.progress = typeof payload === 'number' ? { percent: payload } : payload;
      if (state.view === 'settings' && state.settingsTab === 'updates') renderMain();
    });
  }
  if (has('onNamedOutput')) {
    api.onNamedOutput((payload) => {
      const line = typeof payload === 'string' ? payload : (payload && (payload.line || payload.message));
      if (line && state.configure) {
        state.configure.named.output.push(String(line));
        if (state.modal && state.modal.type === 'configure') { readConfigureDom(); renderModal(); }
      }
    });
  }
}
setInterval(() => {
  $$('[data-uptime]').forEach((el) => {
    const up = fmtUptime(el.dataset.uptime);
    if (up) el.textContent = up;
  });
}, 30000);

/* ---------- init ---------- */
(async function init() {
  applyTheme();
  render();
  subscribe();
  try {
    const settings = await call('getSettings');
    if (settings && typeof settings === 'object') Object.assign(state.settings, settings);
  } catch (e) { /* defaults */ }
  applyTheme();
  try {
    const v = await call('appVersion');
    if (v) state.version = typeof v === 'string' ? v : (v.version || null);
  } catch (e) { /* optional */ }
  await refreshProjects();
  await refreshQuickTunnels();
  render();
  const cf = await refreshCfStatus();
  if (cf && !cf.installed && !state.settings.cloudflaredPromptDismissed && !state.modal) {
    state.modal = { type: 'cf-prompt' };
    renderModal();
  }
})();

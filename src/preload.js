const { contextBridge, ipcRenderer } = require('electron');

function on(channel, callback) {
  const handler = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('portway', {
  // Projects
  listProjects: () => ipcRenderer.invoke('projects:list'),
  pickFolder: () => ipcRenderer.invoke('projects:pick-folder'),
  pickFile: (defaultPath) => ipcRenderer.invoke('projects:pick-file', defaultPath),
  detectPath: (path) => ipcRenderer.invoke('projects:detect-path', path),
  addProject: (projectData) => ipcRenderer.invoke('projects:add', projectData),
  updateProject: (projectData) => ipcRenderer.invoke('projects:update', projectData),
  removeProject: (id) => ipcRenderer.invoke('projects:remove', id),
  startProject: (id) => ipcRenderer.invoke('projects:start', id),
  stopProject: (id) => ipcRenderer.invoke('projects:stop', id),
  clearLogs: (id) => ipcRenderer.invoke('projects:clear-logs', id),
  openInEditor: (id) => ipcRenderer.invoke('projects:open-editor', id),
  exportLogs: (id) => ipcRenderer.invoke('projects:export-logs', id),

  // Tunnels
  createTunnel: (id, options) => ipcRenderer.invoke('tunnel:create', id, options),
  terminateTunnel: (id) => ipcRenderer.invoke('tunnel:terminate', id),
  stopAllTunnels: () => ipcRenderer.invoke('tunnel:stop-all'),
  setBlockSensitiveFiles: (id, enabled) => ipcRenderer.invoke('tunnel:set-block-sensitive', id, enabled),
  listQuickTunnels: () => ipcRenderer.invoke('quickTunnel:list'),
  createQuickTunnel: (input, options) => ipcRenderer.invoke('quickTunnel:create', input, options),
  terminateQuickTunnel: (id) => ipcRenderer.invoke('quickTunnel:terminate', id),

  // App helpers
  openExternal: (url) => ipcRenderer.invoke('app:open-external', url),
  copyText: (text) => ipcRenderer.invoke('app:copy-text', text),
  appVersion: () => ipcRenderer.invoke('app:version'),
  qrCode: (url) => ipcRenderer.invoke('app:qr', url),
  generatePassword: () => ipcRenderer.invoke('app:generate-password'),

  // Ports
  scanActivePorts: () => ipcRenderer.invoke('ports:scan'),
  setPortVisibility: (key, hidden) => ipcRenderer.invoke('ports:set-visibility', key, hidden),

  // Settings
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (partial) => ipcRenderer.invoke('settings:save', partial),

  // cloudflared
  cloudflaredStatus: () => ipcRenderer.invoke('cloudflared:status'),
  cloudflaredInstall: () => ipcRenderer.invoke('cloudflared:install'),
  cloudflaredCheckUpdate: () => ipcRenderer.invoke('cloudflared:check-update'),
  cloudflaredUpdate: () => ipcRenderer.invoke('cloudflared:update'),

  // App updates
  checkAppUpdate: () => ipcRenderer.invoke('update:check'),
  downloadAppUpdate: () => ipcRenderer.invoke('update:download'),
  openDownloadedUpdate: () => ipcRenderer.invoke('update:open'),
  verifyDownloadedUpdate: () => ipcRenderer.invoke('update:verify'),

  // Named tunnels (own domain)
  cfLoginStatus: () => ipcRenderer.invoke('named:login-status'),
  cfLogin: () => ipcRenderer.invoke('named:login'),
  namedTunnelList: () => ipcRenderer.invoke('named:list'),
  namedTunnelSetup: (data) => ipcRenderer.invoke('named:setup', data),
  startNamedTunnel: (id, options) => ipcRenderer.invoke('named:start', id, options),
  stopNamedTunnel: (id) => ipcRenderer.invoke('named:stop', id),

  // Events
  onStateUpdated: (cb) => on('state:updated', cb),
  onLogAppended: (cb) => on('log:appended', cb),
  onQuickTunnelsUpdated: (cb) => on('quickTunnel:updated', cb),
  onCloudflaredProgress: (cb) => on('cloudflared:progress', cb),
  onUpdateProgress: (cb) => on('update:progress', cb),
  onNamedOutput: (cb) => on('named:output', cb)
});

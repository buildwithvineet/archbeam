const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('portway', {
  listProjects: () => ipcRenderer.invoke('projects:list'),
  pickFolder: () => ipcRenderer.invoke('projects:pick-folder'),
  pickFile: (defaultPath) => ipcRenderer.invoke('projects:pick-file', defaultPath),
  addProject: (projectData) => ipcRenderer.invoke('projects:add', projectData),
  updateProject: (projectData) => ipcRenderer.invoke('projects:update', projectData),
  removeProject: (id) => ipcRenderer.invoke('projects:remove', id),
  startProject: (id) => ipcRenderer.invoke('projects:start', id),
  stopProject: (id) => ipcRenderer.invoke('projects:stop', id),
  clearLogs: (id) => ipcRenderer.invoke('projects:clear-logs', id),
  createTunnel: (id) => ipcRenderer.invoke('tunnel:create', id),
  terminateTunnel: (id) => ipcRenderer.invoke('tunnel:terminate', id),
  openExternal: (url) => ipcRenderer.invoke('app:open-external', url),
  copyText: (text) => ipcRenderer.invoke('app:copy-text', text),
  scanActivePorts: () => ipcRenderer.invoke('ports:scan'),
  listQuickTunnels: () => ipcRenderer.invoke('quickTunnel:list'),
  createQuickTunnel: (input) => ipcRenderer.invoke('quickTunnel:create', input),
  terminateQuickTunnel: (id) => ipcRenderer.invoke('quickTunnel:terminate', id),
  onQuickTunnelsUpdated: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('quickTunnel:updated', handler);
    return () => ipcRenderer.removeListener('quickTunnel:updated', handler);
  },
  onStateUpdated: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('state:updated', handler);
    return () => ipcRenderer.removeListener('state:updated', handler);
  },
  onLogAppended: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('log:appended', handler);
    return () => ipcRenderer.removeListener('log:appended', handler);
  }
});

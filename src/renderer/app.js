(function () {
  let projects = [];
  let activeId = null;
  let searchQuery = '';
  let toastTimer = null;
  let submitAutoRun = true;
  let activePorts = [];
  let quickTunnels = [];

  // DOM refs
  const projectListEl = document.getElementById('project-list');
  const projectCountEl = document.getElementById('project-count');
  const emptySearchEl = document.getElementById('project-empty-search');
  const searchInputEl = document.getElementById('project-search-input');
  const searchFormEl = document.getElementById('project-search-form');

  const emptyWorkspaceEl = document.getElementById('empty-workspace');
  const activeWorkspaceEl = document.getElementById('active-workspace');

  const headerActiveNameEl = document.getElementById('header-active-name');
  const globalTunnelIndicatorEl = document.getElementById('global-tunnel-indicator');
  const activeTitleEl = document.getElementById('active-project-title');
  const activeStatusPillEl = document.getElementById('active-status-pill');
  const activePathEl = document.getElementById('active-project-path');
  const activeStackEl = document.getElementById('active-project-stack');

  const editProjectBtn = document.getElementById('edit-project-btn');
  const toggleRunBtn = document.getElementById('toggle-run-btn');
  const toggleRunIcon = document.getElementById('toggle-run-icon');
  const toggleRunLabel = document.getElementById('toggle-run-label');
  const removeProjectBtn = document.getElementById('remove-project-btn');

  const localUrlLinkEl = document.getElementById('local-url-link');
  const activeCommandsSummaryEl = document.getElementById('active-commands-summary');
  const activePortEl = document.getElementById('active-port');

  const tunnelHeaderIconEl = document.getElementById('tunnel-header-icon');
  const tunnelStateBadgeEl = document.getElementById('tunnel-state-badge');
  const tunnelSubtitleEl = document.getElementById('tunnel-subtitle');
  const tunnelActivePanelEl = document.getElementById('tunnel-active-panel');
  const tunnelInactivePanelEl = document.getElementById('tunnel-inactive-panel');
  const tunnelInactiveHintEl = document.getElementById('tunnel-inactive-hint');
  const tunnelUrlLinkEl = document.getElementById('tunnel-url-link');
  const tunnelMetaTextEl = document.getElementById('tunnel-meta-text');
  const createTunnelBtn = document.getElementById('create-tunnel-btn');
  const createTunnelLabel = document.getElementById('create-tunnel-label');
  const cancelConnectingBtn = document.getElementById('cancel-connecting-btn');
  const recreateTunnelBtn = document.getElementById('recreate-tunnel-btn');
  const terminateTunnelBtn = document.getElementById('terminate-tunnel-btn');
  const copyTunnelBtn = document.getElementById('copy-tunnel-btn');
  const copyTunnelLabel = document.getElementById('copy-tunnel-label');
  const copyTunnelIcon = document.getElementById('copy-tunnel-icon');

  const shareTriggerBtn = document.getElementById('share-trigger-btn');
  const shareMenuEl = document.getElementById('share-menu');
  const processLogsEl = document.getElementById('process-logs');
  const logStatusTextEl = document.getElementById('log-status-text');
  const clearLogsBtn = document.getElementById('clear-logs-btn');

  const themeToggleBtn = document.getElementById('theme-toggle-btn');
  const themeToggleIcon = document.getElementById('theme-toggle-icon');

  const pickFolderBtn = document.getElementById('pick-folder-btn');
  const emptyPickFolderBtn = document.getElementById('empty-pick-folder-btn');

  // Quick tunnel & active ports refs
  const quickTunnelFormEl = document.getElementById('quick-tunnel-form');
  const quickTunnelInputEl = document.getElementById('quick-tunnel-input');
  const activePortsListEl = document.getElementById('active-ports-list');
  const refreshPortsBtn = document.getElementById('refresh-ports-btn');
  const quickTunnelsListEl = document.getElementById('quick-tunnels-list');

  // Modal refs
  const projectModalEl = document.getElementById('project-modal');
  const projectModalTitleEl = document.getElementById('project-modal-title');
  const closeProjectModalBtn = document.getElementById('close-project-modal');
  const cancelProjectModalBtn = document.getElementById('cancel-project-modal');
  const projectFormEl = document.getElementById('project-form');
  const modalProjectIdEl = document.getElementById('modal-project-id');
  const modalFolderPathEl = document.getElementById('modal-folder-path');
  const modalChangeFolderBtn = document.getElementById('modal-change-folder-btn');
  const modalProjectNameEl = document.getElementById('modal-project-name');
  const modalProjectStackEl = document.getElementById('modal-project-stack');
  const modalProjectPortEl = document.getElementById('modal-project-port');
  const servicesEditorListEl = document.getElementById('services-editor-list');
  const addServiceRowBtn = document.getElementById('add-service-row-btn');
  const saveOnlyBtn = document.getElementById('save-only-btn');
  const saveAndRunBtn = document.getElementById('save-and-run-btn');

  const statusToastEl = document.getElementById('status-toast');
  const statusToastTextEl = document.getElementById('status-toast-text');

  function showToast(message) {
    statusToastTextEl.textContent = message;
    statusToastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      statusToastEl.hidden = true;
    }, 2600);
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getActiveProject() {
    if (!projects.length) return null;
    return projects.find((p) => p.id === activeId) || projects[0];
  }

  function renderSidebar() {
    const q = searchQuery.trim().toLowerCase();
    const filtered = projects.filter((p) => {
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.path.toLowerCase().includes(q) ||
        p.stack.toLowerCase().includes(q)
      );
    });

    projectCountEl.textContent = String(filtered.length);
    projectListEl.innerHTML = '';

    if (filtered.length === 0) {
      emptySearchEl.classList.remove('hidden');
      return;
    }
    emptySearchEl.classList.add('hidden');

    filtered.forEach((project) => {
      const isSelected = activeId === project.id;
      const card = document.createElement('div');
      card.setAttribute('role', 'button');
      card.setAttribute('tabindex', '0');
      card.className = isSelected
        ? 'group rounded-sm bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest border border-light-primary dark:border-dark-primary px-gutter-md py-gutter-sm cursor-pointer transition-colors duration-state-change'
        : 'group rounded-sm bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest border border-light-outline-variant dark:border-dark-outline-variant hover:border-light-primary/60 dark:hover:border-dark-primary/60 px-gutter-md py-gutter-sm cursor-pointer transition-colors duration-state-change';

      const statusDotClass = project.running
        ? 'w-2 h-2 rounded-full bg-light-primary dark:bg-dark-primary shrink-0'
        : 'w-2 h-2 rounded-full bg-light-outline-variant dark:bg-dark-outline-variant shrink-0';

      const tunnelBadge = project.tunnelUrl
        ? '<span class="material-symbols-outlined text-[15px] text-light-secondary dark:text-dark-secondary shrink-0" title="Tunnel active">cloud_done</span>'
        : project.tunnelStatus === 'connecting'
          ? '<span class="material-symbols-outlined text-[15px] text-light-tertiary dark:text-dark-tertiary shrink-0 animate-pulse" title="Connecting...">cloud_sync</span>'
          : '';

      const quickBtnLabel = project.tunnelUrl ? 'Stop' : 'Tunnel';
      const quickBtnTitle = project.tunnelUrl ? 'Terminate Cloudflare tunnel' : 'Create Cloudflare tunnel in 1 click';

      card.innerHTML = `
        <div class="flex items-center justify-between gap-gutter-sm">
          <div class="flex items-center gap-gutter-sm min-w-0">
            <span class="${statusDotClass}"></span>
            <span class="font-title text-title-md text-light-on-surface dark:text-dark-on-surface truncate">${escapeHtml(project.name)}</span>
          </div>
          <div class="flex items-center gap-gutter-xs shrink-0">
            ${tunnelBadge}
            <span class="font-mono text-mono-sm text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">:${project.port}</span>
            <button type="button" data-quick-tunnel="${escapeHtml(project.id)}" title="${quickBtnTitle}" class="ml-1 px-1.5 py-0.5 rounded-sm text-[11px] font-label border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-primary hover:text-light-on-primary dark:hover:bg-dark-primary dark:hover:text-dark-on-primary hover:border-transparent transition-colors cursor-pointer">${quickBtnLabel}</button>
          </div>
        </div>
        <p class="font-mono text-mono-sm text-light-on-surface-variant dark:text-dark-on-surface-variant truncate mt-gutter-xs">${escapeHtml(project.path)}</p>
      `;

      const quickBtn = card.querySelector('[data-quick-tunnel]');
      quickBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        activeId = project.id;
        closeShareMenu();
        renderAll();
        if (project.tunnelUrl || project.tunnelStatus === 'connecting') {
          await window.portway.terminateTunnel(project.id);
          showToast(`Tunnel terminated for ${project.name}`);
        } else {
          showToast(`Creating tunnel for ${project.name}...`);
          await window.portway.createTunnel(project.id);
        }
      });

      const selectProject = () => {
        activeId = project.id;
        closeShareMenu();
        renderAll();
      };

      card.addEventListener('click', selectProject);
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          selectProject();
        }
      });

      projectListEl.appendChild(card);
    });
  }

  function renderLogs(project) {
    const wasAtBottom =
      processLogsEl.scrollHeight - processLogsEl.scrollTop - processLogsEl.clientHeight < 40;

    processLogsEl.innerHTML = (project.logs || [])
      .map((line) => `<span class="break-all">${escapeHtml(line)}</span>`)
      .join('');

    if (wasAtBottom || project.logs.length <= 20) {
      processLogsEl.scrollTop = processLogsEl.scrollHeight;
    }
  }

  function updateGlobalTunnelCount() {
    const projectTunnels = projects.filter((p) => Boolean(p.tunnelUrl)).length;
    const directTunnels = quickTunnels.filter((qt) => Boolean(qt.tunnelUrl)).length;
    const activeTunnelCount = projectTunnels + directTunnels;
    globalTunnelIndicatorEl.textContent =
      activeTunnelCount === 1 ? '1 tunnel active' : `${activeTunnelCount} tunnels active`;
  }

  function renderWorkspace() {
    updateGlobalTunnelCount();

    const project = getActiveProject();
    if (!project) {
      headerActiveNameEl.textContent = 'No project selected';
      emptyWorkspaceEl.hidden = false;
      activeWorkspaceEl.hidden = true;
      return;
    }

    activeId = project.id;
    emptyWorkspaceEl.hidden = true;
    activeWorkspaceEl.hidden = false;

    headerActiveNameEl.textContent = project.name;
    activeTitleEl.textContent = project.name;
    activePathEl.textContent = project.path;
    activeStackEl.textContent = project.stack || 'Local Project';
    activePortEl.textContent = String(project.port);

    const localUrl = `http://localhost:${project.port}`;
    localUrlLinkEl.textContent = localUrl;
    localUrlLinkEl.dataset.url = localUrl;

    // Render services / commands summary
    activeCommandsSummaryEl.innerHTML = (project.services || [])
      .map((svc) => {
        const dot = svc.running
          ? '<span class="w-1.5 h-1.5 rounded-full bg-light-primary dark:bg-dark-primary inline-block shrink-0"></span>'
          : '<span class="w-1.5 h-1.5 rounded-full bg-light-outline-variant dark:bg-dark-outline-variant inline-block shrink-0"></span>';
        const label = project.services.length > 1 ? `<span class="text-light-on-surface-variant dark:text-dark-on-surface-variant">${escapeHtml(svc.name)}:</span> ` : '';
        return `<div class="flex items-center gap-gutter-xs truncate">${dot}${label}<code class="truncate">${escapeHtml(svc.command)}</code></div>`;
      })
      .join('');

    if (project.running) {
      activeStatusPillEl.className =
        'inline-flex items-center gap-gutter-xs px-gutter-sm py-gutter-xs rounded-full bg-light-primary/10 dark:bg-dark-primary/15 text-light-primary dark:text-dark-primary font-label text-label-sm';
      activeStatusPillEl.innerHTML =
        '<span class="w-2 h-2 rounded-full bg-light-primary dark:bg-dark-primary"></span><span>Running</span>';
      toggleRunIcon.textContent = 'stop';
      toggleRunLabel.textContent = 'Stop project';
      const pidList = (project.pids || []).join(', ');
      logStatusTextEl.textContent = pidList ? `PID ${pidList}` : 'Running';
    } else {
      activeStatusPillEl.className =
        'inline-flex items-center gap-gutter-xs px-gutter-sm py-gutter-xs rounded-full bg-light-surface-container dark:bg-dark-surface-container text-light-on-surface-variant dark:text-dark-on-surface-variant font-label text-label-sm';
      activeStatusPillEl.innerHTML =
        '<span class="w-2 h-2 rounded-full bg-light-outline dark:bg-dark-outline"></span><span>Stopped</span>';
      toggleRunIcon.textContent = 'play_arrow';
      toggleRunLabel.textContent = 'Run project';
      logStatusTextEl.textContent = 'Idle';
    }

    // Tunnel panel states
    if (project.tunnelUrl) {
      tunnelHeaderIconEl.textContent = 'cloud_done';
      tunnelStateBadgeEl.textContent = 'Connected';
      tunnelStateBadgeEl.className =
        'font-label text-label-sm px-gutter-sm py-gutter-xs rounded-sm bg-light-surface-container dark:bg-dark-surface-container text-light-primary dark:text-dark-primary border border-light-outline-variant dark:border-dark-outline-variant shrink-0';
      tunnelSubtitleEl.textContent =
        'Public HTTPS tunnel active for this local port. Click the link to open it in your browser or share it directly.';
      tunnelActivePanelEl.classList.remove('hidden');
      tunnelInactivePanelEl.classList.add('hidden');
      tunnelUrlLinkEl.textContent = project.tunnelUrl;
      tunnelUrlLinkEl.dataset.url = project.tunnelUrl;
      tunnelMetaTextEl.textContent = `cloudflared tunnel --url http://localhost:${project.port}`;
    } else if (project.tunnelStatus === 'connecting') {
      tunnelHeaderIconEl.textContent = 'cloud_sync';
      tunnelStateBadgeEl.textContent = 'Connecting...';
      tunnelStateBadgeEl.className =
        'font-label text-label-sm px-gutter-sm py-gutter-xs rounded-sm bg-light-surface-container dark:bg-dark-surface-container text-light-tertiary dark:text-dark-tertiary border border-light-outline-variant dark:border-dark-outline-variant shrink-0';
      tunnelSubtitleEl.textContent = 'Starting cloudflared and waiting for public trycloudflare.com URL...';
      tunnelActivePanelEl.classList.add('hidden');
      tunnelInactivePanelEl.classList.remove('hidden');
      tunnelInactiveHintEl.textContent = `Binding tunnel to http://localhost:${project.port}...`;
      createTunnelBtn.disabled = true;
      createTunnelBtn.classList.add('opacity-50', 'cursor-not-allowed');
      createTunnelLabel.textContent = 'Connecting...';
      cancelConnectingBtn.hidden = false;
    } else {
      tunnelHeaderIconEl.textContent = 'cloud';
      tunnelStateBadgeEl.textContent = 'Inactive';
      tunnelStateBadgeEl.className =
        'font-label text-label-sm px-gutter-sm py-gutter-xs rounded-sm bg-light-surface-container dark:bg-dark-surface-container text-light-on-surface-variant dark:text-dark-on-surface-variant border border-light-outline-variant dark:border-dark-outline-variant shrink-0';
      tunnelSubtitleEl.textContent =
        'Expose this local project over HTTPS with a temporary Cloudflare Tunnel URL.';
      tunnelActivePanelEl.classList.add('hidden');
      tunnelInactivePanelEl.classList.remove('hidden');
      tunnelInactiveHintEl.textContent = project.running
        ? 'Local server is running. Create a Cloudflare Tunnel to share it.'
        : `Click Create Cloudflare tunnel to start ${project.name} and expose port ${project.port} in one click.`;
      createTunnelBtn.disabled = false;
      createTunnelBtn.classList.remove('opacity-50', 'cursor-not-allowed');
      createTunnelLabel.textContent = 'Create Cloudflare tunnel';
      cancelConnectingBtn.hidden = true;
    }

    renderLogs(project);
  }

  function renderAll() {
    renderSidebar();
    renderWorkspace();
  }

  // Clickable links -> open in default Windows browser
  localUrlLinkEl.addEventListener('click', (e) => {
    e.preventDefault();
    const url = localUrlLinkEl.dataset.url;
    if (url) window.portway.openExternal(url);
  });

  tunnelUrlLinkEl.addEventListener('click', (e) => {
    e.preventDefault();
    const url = tunnelUrlLinkEl.dataset.url;
    if (url) window.portway.openExternal(url);
  });

  // Search filtering
  searchInputEl.addEventListener('input', (e) => {
    searchQuery = e.target.value;
    renderSidebar();
  });
  searchFormEl.addEventListener('submit', (e) => e.preventDefault());

  // Run / Stop project
  toggleRunBtn.addEventListener('click', async () => {
    const project = getActiveProject();
    if (!project) return;
    if (project.running) {
      await window.portway.stopProject(project.id);
      showToast(`Stopped ${project.name}`);
    } else {
      await window.portway.startProject(project.id);
      showToast(`Started ${project.name}`);
    }
  });

  // Remove project
  removeProjectBtn.addEventListener('click', async () => {
    const project = getActiveProject();
    if (!project) return;
    await window.portway.removeProject(project.id);
    activeId = null;
    showToast(`Removed ${project.name}`);
  });

  // Clear logs
  clearLogsBtn.addEventListener('click', async () => {
    const project = getActiveProject();
    if (!project) return;
    await window.portway.clearLogs(project.id);
  });

  // Tunnel actions
  createTunnelBtn.addEventListener('click', async () => {
    const project = getActiveProject();
    if (!project) return;
    await window.portway.createTunnel(project.id);
  });

  recreateTunnelBtn.addEventListener('click', async () => {
    const project = getActiveProject();
    if (!project) return;
    showToast('Creating fresh Cloudflare Tunnel...');
    await window.portway.createTunnel(project.id);
  });

  cancelConnectingBtn.addEventListener('click', async () => {
    const project = getActiveProject();
    if (!project) return;
    await window.portway.terminateTunnel(project.id);
    showToast('Tunnel creation cancelled');
  });

  terminateTunnelBtn.addEventListener('click', async () => {
    const project = getActiveProject();
    if (!project) return;
    closeShareMenu();
    await window.portway.terminateTunnel(project.id);
    showToast('Cloudflare Tunnel terminated');
  });

  // Copy Tunnel Link
  copyTunnelBtn.addEventListener('click', async () => {
    const project = getActiveProject();
    if (!project || !project.tunnelUrl) return;
    await window.portway.copyText(project.tunnelUrl);
    copyTunnelIcon.textContent = 'check';
    copyTunnelLabel.textContent = 'Copied';
    showToast('Tunnel link copied to clipboard');
    setTimeout(() => {
      copyTunnelIcon.textContent = 'content_copy';
      copyTunnelLabel.textContent = 'Copy';
    }, 1600);
  });

  // Share Dropdown
  function openShareMenu() {
    shareMenuEl.hidden = false;
    shareTriggerBtn.setAttribute('aria-expanded', 'true');
  }

  function closeShareMenu() {
    shareMenuEl.hidden = true;
    shareTriggerBtn.setAttribute('aria-expanded', 'false');
  }

  shareTriggerBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (shareMenuEl.hidden) openShareMenu();
    else closeShareMenu();
  });

  document.addEventListener('click', (e) => {
    const dropdown = document.getElementById('share-dropdown');
    if (!shareMenuEl.hidden && dropdown && !dropdown.contains(e.target)) {
      closeShareMenu();
    }
  });

  document.querySelectorAll('.share-option').forEach((item) => {
    item.addEventListener('click', async () => {
      const project = getActiveProject();
      if (!project || !project.tunnelUrl) return;
      const encodedUrl = encodeURIComponent(project.tunnelUrl);
      const encodedText = encodeURIComponent(`Preview ${project.name}: ${project.tunnelUrl}`);
      const app = item.getAttribute('data-share-app');
      closeShareMenu();

      if (app === 'whatsapp') {
        await window.portway.openExternal(`https://wa.me/?text=${encodedText}`);
        showToast('Opened WhatsApp share');
      } else if (app === 'telegram') {
        await window.portway.openExternal(`https://t.me/share/url?url=${encodedUrl}&text=${encodeURIComponent(project.name)}`);
        showToast('Opened Telegram share');
      } else if (app === 'instagram') {
        await window.portway.copyText(project.tunnelUrl);
        await window.portway.openExternal('https://www.instagram.com/direct/inbox/');
        showToast('Link copied & opened Instagram');
      }
    });
  });

  // Services Editor (Multi-file / Multi-command support)
  function createServiceRow(svc = { name: 'App', command: 'npm run dev', cwd: '' }) {
    const row = document.createElement('div');
    row.className = 'service-row p-gutter-md rounded-sm bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant flex flex-col gap-gutter-sm';
    row.innerHTML = `
      <div class="grid grid-cols-1 sm:grid-cols-[130px_1fr_auto] gap-gutter-sm items-center">
        <input type="text" class="svc-name px-gutter-sm py-1.5 rounded-sm bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest text-light-on-surface dark:text-dark-on-surface border border-light-outline-variant dark:border-dark-outline-variant font-label text-label-sm" placeholder="Label (e.g. API)" value="${escapeHtml(svc.name || '')}">
        <input type="text" class="svc-command px-gutter-sm py-1.5 rounded-sm bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest text-light-on-surface dark:text-dark-on-surface border border-light-outline-variant dark:border-dark-outline-variant font-mono text-mono-sm" placeholder="Command (e.g. python server.py)" value="${escapeHtml(svc.command || '')}" required>
        <div class="flex items-center gap-gutter-xs">
          <button type="button" class="svc-pick-file px-gutter-sm py-1.5 rounded-sm bg-light-surface-container dark:bg-dark-surface-container text-light-on-surface dark:text-dark-on-surface border border-light-outline-variant dark:border-dark-outline-variant font-label text-label-sm cursor-pointer" title="Pick a file with Windows Explorer">Pick file</button>
          <button type="button" class="svc-remove w-7 h-7 rounded-sm inline-flex items-center justify-center text-light-on-surface-variant dark:text-dark-on-surface-variant hover:text-light-error dark:hover:text-dark-error cursor-pointer" title="Remove command">
            <span class="material-symbols-outlined text-[16px]">close</span>
          </button>
        </div>
      </div>
      <div class="flex items-center gap-gutter-sm">
        <span class="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant shrink-0">Subfolder (optional):</span>
        <input type="text" class="svc-cwd flex-1 px-gutter-sm py-1 rounded-sm bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest text-light-on-surface dark:text-dark-on-surface border border-light-outline-variant dark:border-dark-outline-variant font-mono text-mono-sm" placeholder="Leave blank for project root, or e.g. backend" value="${escapeHtml(svc.cwd || '')}">
      </div>
    `;

    row.querySelector('.svc-pick-file').addEventListener('click', async () => {
      const rootFolder = modalFolderPathEl.value.trim();
      const picked = await window.portway.pickFile(rootFolder);
      if (!picked) return;
      row.querySelector('.svc-command').value = picked.suggestedCommand;
      if (!row.querySelector('.svc-name').value.trim()) {
        row.querySelector('.svc-name').value = picked.fileName;
      }
      if (rootFolder && picked.dirPath.toLowerCase().startsWith(rootFolder.toLowerCase())) {
        let rel = picked.dirPath.slice(rootFolder.length).replace(/^[\\/]+/, '');
        row.querySelector('.svc-cwd').value = rel;
      }
    });

    row.querySelector('.svc-remove').addEventListener('click', () => {
      if (servicesEditorListEl.querySelectorAll('.service-row').length > 1) {
        row.remove();
      } else {
        showToast('At least one run command is required');
      }
    });

    servicesEditorListEl.appendChild(row);
  }

  function openProjectModal(mode, data) {
    modalProjectIdEl.value = mode === 'edit' ? data.id : '';
    projectModalTitleEl.textContent = mode === 'edit' ? `Configure ${data.name}` : 'Add project folder';
    modalFolderPathEl.value = data.path || '';
    modalProjectNameEl.value = data.name || '';
    modalProjectStackEl.value = data.stack || 'Local Project';
    modalProjectPortEl.value = String(data.port || 3000);
    modalChangeFolderBtn.hidden = mode === 'edit';

    servicesEditorListEl.innerHTML = '';
    const list = Array.isArray(data.services) && data.services.length > 0
      ? data.services
      : [{ name: 'App', command: 'npm run dev', cwd: '' }];
    list.forEach((svc) => createServiceRow(svc));

    projectModalEl.hidden = false;
    modalProjectNameEl.focus();
  }

  function closeProjectModal() {
    projectModalEl.hidden = true;
  }

  async function handlePickFolder() {
    const detected = await window.portway.pickFolder();
    if (!detected) return;
    openProjectModal('add', detected);
  }

  pickFolderBtn.addEventListener('click', handlePickFolder);
  emptyPickFolderBtn.addEventListener('click', handlePickFolder);

  modalChangeFolderBtn.addEventListener('click', async () => {
    const detected = await window.portway.pickFolder();
    if (!detected) return;
    openProjectModal('add', detected);
  });

  addServiceRowBtn.addEventListener('click', () => {
    const count = servicesEditorListEl.querySelectorAll('.service-row').length + 1;
    createServiceRow({ name: `Service ${count}`, command: '', cwd: '' });
  });

  closeProjectModalBtn.addEventListener('click', closeProjectModal);
  cancelProjectModalBtn.addEventListener('click', closeProjectModal);

  saveOnlyBtn.addEventListener('click', () => {
    submitAutoRun = false;
  });
  saveAndRunBtn.addEventListener('click', () => {
    submitAutoRun = true;
  });

  projectFormEl.addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = modalProjectIdEl.value.trim();
    const folderPath = modalFolderPathEl.value.trim();
    const name = modalProjectNameEl.value.trim();
    const stack = modalProjectStackEl.value.trim() || 'Local Project';
    const port = parseInt(modalProjectPortEl.value, 10) || 3000;

    const services = Array.from(servicesEditorListEl.querySelectorAll('.service-row')).map((row, idx) => ({
      id: `svc-${Date.now()}-${idx}`,
      name: row.querySelector('.svc-name').value.trim() || `Service ${idx + 1}`,
      command: row.querySelector('.svc-command').value.trim() || 'npm run dev',
      cwd: row.querySelector('.svc-cwd').value.trim()
    }));

    if (id) {
      await window.portway.updateProject({ id, name, stack, port, services });
      if (submitAutoRun) {
        await window.portway.stopProject(id);
        await window.portway.startProject(id);
      }
      showToast(`Updated ${name}`);
    } else {
      const added = await window.portway.addProject({
        name,
        path: folderPath,
        stack,
        port,
        services,
        autoRun: submitAutoRun
      });
      if (added && added.id) activeId = added.id;
      showToast(submitAutoRun ? `Added and started ${name}` : `Added ${name}`);
    }

    closeProjectModal();
  });

  editProjectBtn.addEventListener('click', () => {
    const project = getActiveProject();
    if (!project) return;
    openProjectModal('edit', project);
  });

  // Theme Toggle with Circular Ripple Animation & persistence
  function applyThemeState(isDark) {
    document.documentElement.classList.toggle('dark', isDark);
    themeToggleIcon.textContent = isDark ? 'light_mode' : 'dark_mode';
    themeToggleBtn.setAttribute(
      'aria-label',
      isDark ? 'Switch to light mode' : 'Switch to dark mode'
    );
    try {
      localStorage.setItem('portway-theme', isDark ? 'dark' : 'light');
    } catch {
      // ignore
    }
  }

  themeToggleBtn.addEventListener('click', () => {
    const nextIsDark = !document.documentElement.classList.contains('dark');
    const prefersReduced =
      window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (prefersReduced || typeof document.startViewTransition !== 'function') {
      applyThemeState(nextIsDark);
      return;
    }

    const rect = themeToggleBtn.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const endRadius = Math.hypot(
      Math.max(x, window.innerWidth - x),
      Math.max(y, window.innerHeight - y)
    );

    const transition = document.startViewTransition(() => {
      applyThemeState(nextIsDark);
    });

    transition.ready.then(() => {
      document.documentElement.animate(
        {
          clipPath: [
            `circle(0px at ${x}px ${y}px)`,
            `circle(${endRadius}px at ${x}px ${y}px)`
          ]
        },
        {
          duration: 650,
          easing: 'cubic-bezier(0.4, 0, 0.2, 1)',
          pseudoElement: '::view-transition-new(root)'
        }
      );
    });
  });

  // Restore saved theme
  try {
    const savedTheme = localStorage.getItem('portway-theme');
    if (savedTheme === 'dark') {
      applyThemeState(true);
    }
  } catch {
    // ignore
  }

  // Subscribe to Electron main process updates
  window.portway.onStateUpdated((updatedProjects) => {
    projects = updatedProjects;
    renderAll();
  });

  window.portway.onLogAppended(({ projectId, lines }) => {
    const p = projects.find((item) => item.id === projectId);
    if (p) {
      p.logs = [...(p.logs || []), ...lines].slice(-250);
      if (activeId === projectId) {
        renderLogs(p);
      }
    }
  });

  // Quick Tunnel & Active Ports rendering
  function renderActivePorts() {
    if (!activePorts.length) {
      activePortsListEl.innerHTML =
        '<span class="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">No active local servers detected</span>';
      return;
    }

    activePortsListEl.innerHTML = '';
    activePorts.forEach((item) => {
      const existingQt = quickTunnels.find((qt) => qt.port === item.port);
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.title = existingQt
        ? `Tunnel active on port ${item.port}`
        : `Click to create Cloudflare tunnel for http://localhost:${item.port} (${item.processName})`;

      if (existingQt && existingQt.tunnelUrl) {
        pill.className =
          'inline-flex items-center gap-1.5 px-gutter-sm py-1 rounded-sm bg-light-primary/10 dark:bg-dark-primary/15 text-light-primary dark:text-dark-primary border border-light-primary/40 dark:border-dark-primary/40 font-mono text-mono-sm cursor-pointer';
        pill.innerHTML = `<span>:${item.port}</span><span class="font-body text-[11.5px] opacity-80">${escapeHtml(item.processName)}</span><span class="material-symbols-outlined text-[14px]">cloud_done</span>`;
      } else if (existingQt && existingQt.tunnelStatus === 'connecting') {
        pill.className =
          'inline-flex items-center gap-1.5 px-gutter-sm py-1 rounded-sm bg-light-surface-container dark:bg-dark-surface-container text-light-tertiary dark:text-dark-tertiary border border-light-outline-variant dark:border-dark-outline-variant font-mono text-mono-sm cursor-pointer';
        pill.innerHTML = `<span>:${item.port}</span><span class="font-body text-[11.5px] opacity-80">${escapeHtml(item.processName)}</span><span class="font-label text-[11px]">Connecting...</span>`;
      } else {
        pill.className =
          'inline-flex items-center gap-1.5 px-gutter-sm py-1 rounded-sm bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest text-light-on-surface dark:text-dark-on-surface border border-light-outline-variant dark:border-dark-outline-variant hover:border-light-primary dark:hover:border-dark-primary hover:text-light-primary dark:hover:text-dark-primary font-mono text-mono-sm cursor-pointer transition-colors';
        pill.innerHTML = `<span>:${item.port}</span><span class="font-body text-[11.5px] text-light-on-surface-variant dark:text-dark-on-surface-variant">${escapeHtml(item.processName)}</span><span class="font-label text-[11px] text-light-primary dark:text-dark-primary">+ Tunnel</span>`;
      }

      pill.addEventListener('click', async () => {
        if (existingQt && (existingQt.tunnelUrl || existingQt.tunnelStatus === 'connecting')) {
          showToast(`Tunnel already active on port ${item.port}`);
          return;
        }
        showToast(`Creating Cloudflare tunnel for :${item.port}...`);
        await window.portway.createQuickTunnel(String(item.port));
      });

      activePortsListEl.appendChild(pill);
    });
  }

  function renderQuickTunnels() {
    updateGlobalTunnelCount();
    if (!quickTunnels.length) {
      quickTunnelsListEl.hidden = true;
      quickTunnelsListEl.innerHTML = '';
      return;
    }

    quickTunnelsListEl.hidden = false;
    quickTunnelsListEl.innerHTML = '';

    quickTunnels.forEach((qt) => {
      const row = document.createElement('div');
      row.className =
        'flex flex-col sm:flex-row sm:items-center justify-between gap-gutter-sm px-gutter-md py-gutter-sm rounded-sm bg-light-surface-container-lowest dark:bg-dark-surface-container-lowest border border-light-outline-variant dark:border-dark-outline-variant';

      const statusHtml = qt.tunnelUrl
        ? `<a href="#" data-qt-open="${escapeHtml(qt.tunnelUrl)}" class="font-mono text-mono-sm text-light-secondary dark:text-dark-secondary hover:underline truncate">${escapeHtml(qt.tunnelUrl)}</a>`
        : `<span class="font-body text-body-sm text-light-tertiary dark:text-dark-tertiary">Connecting cloudflared to ${escapeHtml(qt.targetUrl)}...</span>`;

      const actionsHtml = qt.tunnelUrl
        ? `
          <button type="button" data-qt-copy="${escapeHtml(qt.tunnelUrl)}" class="inline-flex items-center gap-1 px-gutter-sm py-1 rounded-sm bg-light-surface-container-low dark:bg-dark-surface-container-low text-light-on-surface dark:text-dark-on-surface border border-light-outline-variant dark:border-dark-outline-variant hover:bg-light-surface-container dark:hover:bg-dark-surface-container font-label text-label-sm cursor-pointer">
            <span class="material-symbols-outlined text-[14px]">content_copy</span>
            <span>Copy</span>
          </button>
          <button type="button" data-qt-share="${escapeHtml(qt.tunnelUrl)}" class="inline-flex items-center gap-1 px-gutter-sm py-1 rounded-sm bg-light-surface-container-low dark:bg-dark-surface-container-low text-light-on-surface dark:text-dark-on-surface border border-light-outline-variant dark:border-dark-outline-variant hover:bg-light-surface-container dark:hover:bg-dark-surface-container font-label text-label-sm cursor-pointer">
            <span class="material-symbols-outlined text-[14px]">share</span>
            <span>WhatsApp</span>
          </button>
        `
        : '';

      row.innerHTML = `
        <div class="flex items-center gap-gutter-sm min-w-0">
          <span class="font-mono text-mono-sm px-1.5 py-0.5 rounded-sm bg-light-surface-container dark:bg-dark-surface-container text-light-on-surface-variant dark:text-dark-on-surface-variant shrink-0">:${qt.port}</span>
          ${statusHtml}
        </div>
        <div class="flex items-center gap-gutter-xs shrink-0">
          ${actionsHtml}
          <button type="button" data-qt-stop="${escapeHtml(qt.id)}" class="inline-flex items-center gap-1 px-gutter-sm py-1 rounded-sm bg-light-error-container dark:bg-dark-error-container text-light-on-error-container dark:text-dark-on-error-container hover:bg-light-error hover:text-light-on-error dark:hover:bg-dark-error dark:hover:text-dark-on-error font-label text-label-sm cursor-pointer">
            <span class="material-symbols-outlined text-[14px]">link_off</span>
            <span>Terminate</span>
          </button>
        </div>
      `;

      const openLink = row.querySelector('[data-qt-open]');
      if (openLink) {
        openLink.addEventListener('click', (e) => {
          e.preventDefault();
          window.portway.openExternal(openLink.dataset.qtOpen);
        });
      }

      const copyBtn = row.querySelector('[data-qt-copy]');
      if (copyBtn) {
        copyBtn.addEventListener('click', async () => {
          await window.portway.copyText(copyBtn.dataset.qtCopy);
          showToast('Tunnel link copied to clipboard');
        });
      }

      const shareBtn = row.querySelector('[data-qt-share]');
      if (shareBtn) {
        shareBtn.addEventListener('click', async () => {
          const text = encodeURIComponent(`Preview localhost:${qt.port}: ${shareBtn.dataset.qtShare}`);
          await window.portway.openExternal(`https://wa.me/?text=${text}`);
        });
      }

      row.querySelector('[data-qt-stop]').addEventListener('click', async () => {
        await window.portway.terminateQuickTunnel(qt.id);
        showToast(`Terminated tunnel for :${qt.port}`);
      });

      quickTunnelsListEl.appendChild(row);
    });
  }

  async function refreshActivePorts(showFeedback = false) {
    try {
      activePorts = (await window.portway.scanActivePorts()) || [];
      renderActivePorts();
      if (showFeedback) {
        showToast(
          activePorts.length
            ? `Found ${activePorts.length} active port${activePorts.length === 1 ? '' : 's'}`
            : 'No active local servers found'
        );
      }
    } catch {
      // ignore
    }
  }

  quickTunnelFormEl.addEventListener('submit', async (e) => {
    e.preventDefault();
    const raw = quickTunnelInputEl.value.trim();
    if (!raw) return;
    try {
      showToast(`Creating Cloudflare tunnel for ${raw}...`);
      await window.portway.createQuickTunnel(raw);
      quickTunnelInputEl.value = '';
    } catch (err) {
      showToast(err?.message || 'Enter a valid port or localhost URL');
    }
  });

  refreshPortsBtn.addEventListener('click', () => {
    refreshActivePorts(true);
  });

  window.portway.onQuickTunnelsUpdated((updated) => {
    quickTunnels = updated || [];
    renderQuickTunnels();
    renderActivePorts();
  });

  // Initial load
  window.portway.listProjects().then((initial) => {
    projects = initial || [];
    if (projects.length > 0) activeId = projects[0].id;
    renderAll();
  });

  window.portway.listQuickTunnels().then((initial) => {
    quickTunnels = initial || [];
    renderQuickTunnels();
  });

  refreshActivePorts(false);
  setInterval(() => refreshActivePorts(false), 4000);
})();

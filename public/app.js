const state = {
  view: 'nodes', // 'nodes' | 'usage' | 'login' | 'dashboard'
  isAdminHost: false,
  nodes: [],
  selectedNodeId: null,
  authenticatedNodes: [],
  nodeLatencyMap: {},
  nodeLatencyTimer: null,
  nodeLatencyRefreshMs: 3000,
  loginAuthType: 'password',
  usageMembers: [],
  lastGeneratedSub: null,
  authenticated: false,
  vps: { host: '192.255.232.253', port: 22, username: 'root', authType: 'password' },
  activeLogSource: 'system',
  activeTab: 'cmd',
  hy2Installed: false,
  xrayInstalled: false,
  busyOverview: false,
  presets: [],
  cmdHistory: [],
  historyIndex: -1,
  historyDraft: '',
  upload: {
    localPath: '',
    localParent: null,
    selectedLocalFile: null,
    remotePath: '',
    remoteParent: null,
    uploading: false,
  },
};

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let val = n / 1024;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[idx]}`;
}

function formatRate(bps) {
  return `${formatBytes(bps)}/s`;
}

function showToast(message, type = 'ok') {
  const root = $('toast-root');
  const el = document.createElement('div');
  el.className = `toast ${type === 'error' ? 'error' : ''}`;
  el.textContent = message;
  root.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 3600);
}

async function apiFetch(url, options = {}) {
  const method = options.method || 'GET';
  const headers = {
    ...(options.headers || {}),
  };
  if (state.selectedNodeId) {
    headers['X-Node-Id'] = state.selectedNodeId;
  }
  if (method !== 'GET') {
    headers['Content-Type'] = 'application/json';
    headers['X-Requested-With'] = 'fetch';
  }

  const res = await fetch(url, {
    ...options,
    method,
    headers,
    credentials: 'same-origin',
  });

  let json = {};
  try {
    json = await res.json();
  } catch {
    json = { ok: false, error: `HTTP ${res.status}` };
  }

  if (res.status === 401 && url !== '/api/login') {
    closeUploadModal(true);
    switchToLogin('会话已失效，请重新输入 SSH 密码。');
    throw new Error(json.error || '未认证');
  }

  if (!res.ok || json.ok === false) {
    throw new Error(json.error || `请求失败 (${res.status})`);
  }

  return json;
}

function setProgressBar(barEl, percent) {
  const pct = Math.min(100, Math.max(0, Number(percent) || 0));
  barEl.style.width = `${pct}%`;
  barEl.classList.remove('warn', 'danger');
  if (pct >= 85) barEl.classList.add('danger');
  else if (pct >= 65) barEl.classList.add('warn');
}

function setTerminal(metaText, contentText) {
  $('terminal-meta').textContent = metaText;
  $('terminal-output').textContent = contentText || '(无输出)';
}

function showConfirmModal(title, message) {
  return new Promise((resolve) => {
    const modal = $('confirm-modal');
    $('modal-title').textContent = title;
    $('modal-message').textContent = message;
    modal.classList.remove('hidden');

    const cleanup = (result) => {
      modal.classList.add('hidden');
      $('modal-confirm-btn').onclick = null;
      $('modal-cancel-btn').onclick = null;
      document.removeEventListener('keydown', onKeyDown);
      resolve(result);
    };

    const onKeyDown = (e) => {
      if (e.key === 'Escape') cleanup(false);
    };

    $('modal-confirm-btn').onclick = () => cleanup(true);
    $('modal-cancel-btn').onclick = () => cleanup(false);
    document.addEventListener('keydown', onKeyDown);
  });
}

function getSelectedNode() {
  return (
    state.nodes.find((n) => n.id === state.selectedNodeId) ||
    state.nodes[0] || {
      id: 'us-1',
      name: '美国节点',
      region: 'US',
      host: '192.255.232.253',
      port: 22,
      username: 'root',
    }
  );
}

function stopNodeLatencyPolling() {
  if (state.nodeLatencyTimer) {
    clearInterval(state.nodeLatencyTimer);
    state.nodeLatencyTimer = null;
  }
}

function renderNodeCards() {
  const grid = $('nodes-grid');
  if (!state.nodes || state.nodes.length === 0) {
    grid.innerHTML = '<div class="fs-empty">暂未配置 VPS 节点</div>';
    return;
  }

  grid.innerHTML = state.nodes
    .map((node) => {
      const lat = state.nodeLatencyMap[node.id];
      let latText = '测速中...';
      let latCls = '';
      if (lat) {
        if (lat.online && typeof lat.latencyMs === 'number') {
          latText = `${lat.latencyMs} ms`;
          latCls = lat.latencyMs < 180 ? 'lat-good' : lat.latencyMs < 350 ? 'lat-mid' : 'lat-bad';
        } else {
          latText = '超时';
          latCls = 'lat-bad';
        }
      }
      const isAuthed = state.authenticatedNodes.includes(node.id);
      const statusBadge = isAuthed
        ? '<span class="pill pill-ok">已登录</span>'
        : node.authType === 'key'
          ? '<span class="pill pill-info">密钥登录</span>'
          : '<span class="pill pill-info">需验证</span>';
      const protoLabel = String(node.protocolLabel || '').trim();
      const protoCls = /reality/i.test(protoLabel) ? 'node-protocol-dual' : 'node-protocol-single';
      const protoBadge = protoLabel
        ? `<span class="node-protocol-badge ${protoCls}">${escapeHtml(protoLabel)}</span>`
        : '';
      return `
      <button type="button" class="node-card" data-node-id="${escapeHtml(node.id)}" role="listitem">
        <div class="node-card-top">
          <div class="node-card-title-group">
            <span class="node-region-tag">${escapeHtml(node.region || 'VPS')}</span>
            <span class="node-card-name">${escapeHtml(node.name)}</span>
          </div>
          <span class="node-latency-pill ${latCls}">${escapeHtml(latText)}</span>
        </div>
        <div class="node-card-meta-row">
          <span class="node-card-host">${escapeHtml(node.host)} : ${escapeHtml(node.port)}</span>
          ${protoBadge}
        </div>
        <div class="node-card-foot">
          ${statusBadge}
          <span class="node-enter-cue">${isAuthed ? '进入面板 →' : '点击登录 →'}</span>
        </div>
      </button>`;
    })
    .join('');

  grid.querySelectorAll('.node-card').forEach((card) => {
    card.addEventListener('click', () => handleSelectNode(card.dataset.nodeId));
  });
}

function getLatencyRefreshSec() {
  return Math.max(1, Math.round((state.nodeLatencyRefreshMs || 3000) / 1000));
}

async function pollNodeLatencies() {
  if (state.view !== 'nodes') return;
  const refreshSec = getLatencyRefreshSec();
  try {
    const res = await apiFetch('/api/nodes/latency');
    const d = res.data || {};
    for (const item of d.results || []) {
      state.nodeLatencyMap[item.id] = item;
    }
    const ts = d.checkedAt
      ? new Date(d.checkedAt).toLocaleTimeString('zh-CN', { hour12: false })
      : '';
    $('nodes-checked-at').textContent = ts
      ? `每 ${refreshSec} 秒自动刷新 · ${ts}`
      : `每 ${refreshSec} 秒自动刷新延迟`;
    renderNodeCards();
  } catch {
    // ignore transient poll error
  }
}

function startNodeLatencyPolling() {
  stopNodeLatencyPolling();
  const refreshMs = state.nodeLatencyRefreshMs || 3000;
  $('nodes-checked-at').textContent = `每 ${getLatencyRefreshSec()} 秒自动刷新延迟`;
  pollNodeLatencies();
  state.nodeLatencyTimer = setInterval(pollNodeLatencies, refreshMs);
}

function formatDateTime(isoStr) {
  if (!isoStr) return '--';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return String(isoStr);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatRelativeTime(isoStr) {
  if (!isoStr) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(isoStr)) / 1000));
  if (diffSec < 60) return `${diffSec} 秒前`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  return `${Math.floor(diffSec / 86400)} 天前`;
}

function switchToNodes() {
  state.view = 'nodes';
  closeUploadModal(true);
  closeSubGenModal();
  $('usage-view').classList.add('hidden');
  $('login-view').classList.add('hidden');
  $('dashboard-view').classList.add('hidden');
  $('nodes-view').classList.remove('hidden');
  document.title = 'VPS 节点选择 · 控制台';
  renderNodeCards();
  startNodeLatencyPolling();
}

function renderUsageList(members) {
  const ul = $('usage-member-list');
  if (!members || members.length === 0) {
    ul.innerHTML = '<li class="usage-empty">暂无已产生流量的成员记录（仅当订阅被实际导入并产生流量往来后才会显示）</li>';
    return;
  }

  const editSvg = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"></path><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path></svg>';

  ul.innerHTML = members
    .map(
      (m) => `
      <li class="usage-row" data-uid="${escapeHtml(m.userId)}">
        <div class="usage-member-cell">
          <span class="usage-member-name">${escapeHtml(m.displayName)}</span>
          <button type="button" class="usage-edit-btn" data-rename-uid="${escapeHtml(m.userId)}" title="修改展示备注（不影响任何订阅）" aria-label="修改 ${escapeHtml(m.displayName)} 备注">${editSvg}</button>
        </div>
        <div class="usage-node-cell">
          <span class="pill pill-info">${escapeHtml(m.lastNodeName)}</span>
        </div>
        <div class="usage-time-cell">
          <span>${escapeHtml(formatDateTime(m.lastTrafficAt))}</span>
          <span class="usage-time-rel">${escapeHtml(formatRelativeTime(m.lastTrafficAt))}</span>
        </div>
      </li>`
    )
    .join('');

  ul.querySelectorAll('.usage-edit-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const uid = btn.dataset.renameUid;
      const member = state.usageMembers.find((x) => x.userId === uid);
      if (!member) return;
      startInlineRename(btn.closest('.usage-member-cell'), member);
    });
  });
}

function startInlineRename(cell, member) {
  if (!cell) return;
  cell.innerHTML = `
    <form class="usage-rename-form">
      <input type="text" maxlength="40" value="${escapeHtml(member.displayName)}" required />
      <button type="submit" class="btn btn-primary btn-xs">保存</button>
      <button type="button" class="btn btn-secondary btn-xs rename-cancel">取消</button>
    </form>`;

  const form = cell.querySelector('.usage-rename-form');
  const input = form.querySelector('input');
  const cancelBtn = form.querySelector('.rename-cancel');
  input.focus();
  input.select();

  cancelBtn.addEventListener('click', () => renderUsageList(state.usageMembers));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') renderUsageList(state.usageMembers);
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const newName = input.value.trim();
    if (!newName) return;
    try {
      await apiFetch('/api/usage/rename', {
        method: 'POST',
        body: JSON.stringify({ userId: member.userId, displayName: newName }),
      });
      member.displayName = newName;
      renderUsageList(state.usageMembers);
      showToast(`已更新成员展示名称为「${newName}」`);
    } catch (err) {
      showToast(err.message || '修改名称失败', 'error');
    }
  });
}

async function loadUsageAnalytics(silent = false) {
  const syncBtn = $('sync-usage-btn');
  const noticeEl = $('usage-sync-notice');
  syncBtn.disabled = true;
  syncBtn.textContent = '同步中...';
  try {
    const res = await apiFetch('/api/usage');
    const d = res.data || {};
    state.usageMembers = Array.isArray(d.members) ? d.members : [];
    renderUsageList(state.usageMembers);

    const unsynced = Array.isArray(d.unsyncedNodes) ? d.unsyncedNodes : [];
    if (unsynced.length > 0) {
      const names = unsynced.map((n) => n.name).join('、');
      noticeEl.innerHTML = `<span>节点「${escapeHtml(names)}」尚未建立本机 SSH 会话，当前展示本地缓存；登录对应节点后可同步实时记录。</span>`;
      noticeEl.classList.remove('hidden');
    } else {
      noticeEl.classList.add('hidden');
    }
    if (!silent) showToast('使用情况已同步');
  } catch (err) {
    $('usage-member-list').innerHTML = `<li class="usage-empty">${escapeHtml(err.message || '读取失败')}</li>`;
    showToast(err.message || '同步使用情况失败', 'error');
  } finally {
    syncBtn.disabled = false;
    syncBtn.textContent = '同步最新记录';
  }
}

function switchToUsage() {
  stopNodeLatencyPolling();
  state.view = 'usage';
  $('nodes-view').classList.add('hidden');
  $('login-view').classList.add('hidden');
  $('dashboard-view').classList.add('hidden');
  $('usage-view').classList.remove('hidden');
  document.title = '使用情况分析 · VPS 控制台';
  loadUsageAnalytics(true);
}

function updateSubGenButtonState() {
  const pwd = $('sub-admin-password').value.trim();
  const remark = $('sub-remark').value.trim();
  $('sub-gen-submit-btn').disabled = !(pwd && remark);
}

function openSubGenModal() {
  state.lastGeneratedSub = null;
  $('sub-admin-password').value = '';
  $('sub-remark').value = '';
  $('sub-gen-status').className = 'upload-status hidden';
  $('sub-gen-status').textContent = '';
  $('sub-gen-download-btn').classList.add('hidden');
  updateSubGenButtonState();
  $('sub-gen-modal').classList.remove('hidden');
  setTimeout(() => $('sub-admin-password').focus(), 40);
}

function closeSubGenModal() {
  $('sub-admin-password').value = '';
  $('sub-gen-modal').classList.add('hidden');
}

function downloadLastSubYaml() {
  const sub = state.lastGeneratedSub;
  if (!sub || !sub.yamlContent) return;
  const blob = new Blob([sub.yamlContent], { type: 'text/yaml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = sub.fileName || 'subscription.yaml';
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

async function handleSelectNode(nodeId) {
  const node = state.nodes.find((n) => n.id === nodeId);
  if (!node) return;
  state.selectedNodeId = node.id;
  state.vps = { host: node.host, port: node.port, username: node.username };
  stopNodeLatencyPolling();

  if (state.authenticatedNodes.includes(node.id)) {
    try {
      const res = await apiFetch('/api/session/select', {
        method: 'POST',
        body: JSON.stringify({ nodeId: node.id }),
      });
      if (res.authenticated) {
        state.vps = res.vps;
        switchToDashboard();
        return;
      }
    } catch {
      // fall through to login
    }
  }
  switchToLogin('');
}

function updateLoginTargetMeta() {
  const host = $('ssh-host').value.trim() || '192.255.232.253';
  const user = $('ssh-user').value.trim() || 'root';
  const port = $('ssh-port').value.trim() || '22';
  $('login-ip-display').textContent = host;
  const authNote =
    state.loginAuthType === 'key'
      ? '读取本机私钥认证（仅保留在内存）'
      : '密码仅保存在本机内存';
  $('login-target-meta').textContent = `${user} · SSH 端口 ${port} · ${authNote}`;
  $('ssh-password').placeholder = `输入 ${user} 密码后进入控制台`;
}

function setLoginAuthMode(mode, node = getSelectedNode()) {
  state.loginAuthType = mode === 'key' ? 'key' : 'password';
  const isKey = state.loginAuthType === 'key';

  $('auth-tab-password').classList.toggle('active', !isKey);
  $('auth-tab-key').classList.toggle('active', isKey);
  $('auth-tab-password').setAttribute('aria-selected', String(!isKey));
  $('auth-tab-key').setAttribute('aria-selected', String(isKey));

  $('auth-password-group').classList.toggle('hidden', isKey);
  $('auth-key-group').classList.toggle('hidden', !isKey);
  $('ssh-password').required = !isKey;
  $('ssh-key-path').required = isKey;

  const statusPill = $('key-file-status-pill');
  if (isKey) {
    if (!$('ssh-key-path').value.trim() && node?.defaultKeyPath) {
      $('ssh-key-path').value = node.defaultKeyPath;
    }
    const matchesDefault = node?.defaultKeyPath && $('ssh-key-path').value.trim() === node.defaultKeyPath;
    if (matchesDefault && node?.keyFileAvailable) {
      statusPill.textContent = '已检测到本机密钥';
      statusPill.className = 'pill pill-ok';
    } else if ($('ssh-key-path').value.trim()) {
      statusPill.textContent = '本机路径';
      statusPill.className = 'pill pill-info';
    } else {
      statusPill.textContent = '请填写私钥路径';
      statusPill.className = 'pill pill-warn';
    }
  } else {
    statusPill.classList.add('hidden');
  }

  $('login-submit-btn').textContent = isKey ? '使用密钥连接并进入面板' : '验证并进入面板';
  updateLoginTargetMeta();
}

function switchToLogin(errorMsg = '') {
  stopNodeLatencyPolling();
  state.view = 'login';
  state.authenticated = false;
  const node = getSelectedNode();
  state.selectedNodeId = node.id;

  $('nodes-view').classList.add('hidden');
  $('usage-view').classList.add('hidden');
  $('dashboard-view').classList.add('hidden');
  $('login-view').classList.remove('hidden');

  const badgeParts = [node.name, node.protocolLabel || node.region || 'VPS'].filter(Boolean);
  $('login-node-badge').textContent = badgeParts.join(' · ');
  $('ssh-host').value = node.host;
  $('ssh-user').value = node.username;
  $('ssh-port').value = node.port;
  $('ssh-password').value = '';
  $('ssh-key-path').value = node.defaultKeyPath || '';
  $('ssh-key-passphrase').value = '';

  setLoginAuthMode(node.authType === 'key' ? 'key' : 'password', node);
  document.title = `登录 · ${node.name} (${node.host})`;

  const errBox = $('login-error');
  if (errorMsg) {
    errBox.textContent = errorMsg;
    errBox.classList.remove('hidden');
  } else {
    errBox.classList.add('hidden');
  }
  setTimeout(() => {
    if (state.loginAuthType === 'key') {
      if (node.keyFileAvailable) $('login-submit-btn').focus();
      else $('ssh-key-path').focus();
    } else {
      $('ssh-password').focus();
    }
  }, 40);
}

function renderRemoteQuickPaths() {
  const container = $('remote-quick-paths');
  if (!container) return;
  const isRoot = (state.vps?.username || 'root') === 'root';
  const homeDir = isRoot ? '/root' : `/home/${state.vps.username}`;
  const dirs = [homeDir, '/etc/hysteria'];
  if (state.xrayInstalled) dirs.push('/usr/local/etc/xray');
  dirs.push('/tmp', '/var/log');

  container.innerHTML = dirs
    .map((dir) => `<button type="button" class="fs-chip-btn" data-remote-dir="${escapeHtml(dir)}">${escapeHtml(dir)}</button>`)
    .join('');

  container.querySelectorAll('.fs-chip-btn').forEach((btn) => {
    btn.addEventListener('click', () => loadRemoteDir(btn.dataset.remoteDir));
  });
}

function switchToDashboard() {
  stopNodeLatencyPolling();
  state.view = 'dashboard';
  state.authenticated = true;
  state.upload.remotePath = '';
  state.upload.remoteParent = null;
  const node = getSelectedNode();
  $('nodes-view').classList.add('hidden');
  $('usage-view').classList.add('hidden');
  $('login-view').classList.add('hidden');
  $('dashboard-view').classList.remove('hidden');
  $('topbar-node-name').textContent = node.name;
  $('topbar-ip').textContent = state.vps.host;
  document.title = `VPS 控制台 · ${node.name} (${state.vps.host})`;
  $('topbar-latency').textContent = '延迟 -- ms';
  $('topbar-sysinfo').textContent = '运行 -- · --';
  renderRemoteQuickPaths();
  loadPresets();
  loadOverview(true);
}

function renderManagedUfwPorts(firewall) {
  const pill = $('ufw-status-pill');
  const listEl = $('ufw-ports-list');
  const inactiveHint = $('ufw-inactive-hint');

  if (firewall.type === 'ufw') {
    if (firewall.status === 'active') {
      pill.textContent = '已启用';
      pill.className = 'pill pill-ok';
    } else if (firewall.status === 'inactive') {
      pill.textContent = '未启用';
      pill.className = 'pill pill-warn';
    } else {
      pill.textContent = 'UFW';
      pill.className = 'pill pill-info';
    }
  } else {
    pill.textContent = firewall.type ? firewall.type.toUpperCase() : '未知';
    pill.className = 'pill pill-warn';
  }
  if (inactiveHint) {
    inactiveHint.classList.toggle('hidden', !(firewall.type === 'ufw' && firewall.status === 'inactive'));
  }

  const ports = Array.isArray(firewall.managedPorts) ? firewall.managedPorts : [];
  if (ports.length === 0) {
    listEl.innerHTML = '<div class="fs-empty">未获取到端口规则</div>';
    return;
  }

  listEl.innerHTML = ports
    .map((item) => {
      const statusClass = item.enabled ? 'pill-ok' : 'pill-warn';
      const statusText = item.enabled ? item.action : '已关闭';
      const btnClass = item.enabled ? 'btn-danger-outline' : 'btn-primary';
      const btnText = item.enabled ? '关闭' : '开启';
      const nextEnable = item.enabled ? 'false' : 'true';
      return `
      <div class="ufw-port-row">
        <div class="ufw-port-info">
          <code>${escapeHtml(item.port)}</code>
          <span class="ufw-port-label">${escapeHtml(item.label)}</span>
        </div>
        <div class="ufw-port-ctrl">
          <span class="pill ${statusClass}">${escapeHtml(statusText)}</span>
          <button
            type="button"
            class="btn ${btnClass} btn-xs ufw-toggle-btn"
            data-ufw-port="${escapeHtml(item.port)}"
            data-ufw-enable="${nextEnable}"
          >${btnText}</button>
        </div>
      </div>`;
    })
    .join('');

  listEl.querySelectorAll('.ufw-toggle-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      handleUfwToggle(btn.dataset.ufwPort, btn.dataset.ufwEnable === 'true', btn);
    });
  });
}

async function handleUfwToggle(port, enable, btn) {
  btn.disabled = true;
  const origText = btn.textContent;
  btn.textContent = '执行中...';
  try {
    const res = await apiFetch('/api/firewall/port', {
      method: 'POST',
      body: JSON.stringify({ port, enable }),
    });
    const statusText = enable ? '已开启' : '已关闭';
    showToast(`端口 ${port} ${statusText}`);
    renderManagedUfwPorts({
      type: 'ufw',
      status: 'active',
      managedPorts: res.data.managedPorts,
    });
    await loadOverview(true);
  } catch (err) {
    showToast(err.message || `端口 ${port} 操作失败`, 'error');
    btn.disabled = false;
    btn.textContent = origText;
  }
}

function triggerFlash(el) {
  if (!el) return;
  el.classList.remove('flash-updated');
  void el.offsetWidth;
  el.classList.add('flash-updated');
}

function renderOverview(data) {
  $('conn-dot').className = 'status-dot online';
  $('topbar-ip').textContent = data.host;
  const latEl = $('topbar-latency');
  latEl.textContent = `延迟 ${data.latencyMs} ms`;
  latEl.classList.remove('latency-mid', 'latency-high');
  if (data.latencyMs >= 600) latEl.classList.add('latency-high');
  else if (data.latencyMs >= 200) latEl.classList.add('latency-mid');

  $('topbar-sysinfo').textContent = `运行 ${data.system.uptimeText} · ${data.system.timezone}`;
  const updEl = $('last-updated');
  updEl.textContent = `更新于 ${new Date(data.collectedAt).toLocaleTimeString('zh-CN', { hour12: false })}`;
  triggerFlash(latEl);
  triggerFlash(updEl);

  // CPU
  $('cpu-cores').textContent = `${data.cpu.cores} 核`;
  $('cpu-percent').textContent = `${data.cpu.percent}%`;
  setProgressBar($('cpu-bar'), data.cpu.percent);

  // Merged Memory + Disk
  $('mem-percent').textContent = `${data.memory.percent}%`;
  setProgressBar($('mem-bar'), data.memory.percent);
  $('mem-detail').textContent = `${data.memory.usedMb} MB / ${data.memory.totalMb} MB`;
  $('mem-swap').textContent =
    data.memory.swapTotalMb > 0
      ? `Swap ${data.memory.swapUsedMb}/${data.memory.swapTotalMb}M`
      : '无 Swap';

  $('disk-percent').textContent = `${data.disk.percent}%`;
  setProgressBar($('disk-bar'), data.disk.percent);
  $('disk-detail').textContent = `${data.disk.usedGb} GB / ${data.disk.totalGb} GB`;
  $('disk-avail').textContent = `可用 ${data.disk.availableGb} GB`;

  // Real-time Network Speed & Traffic
  const net = data.network || {};
  $('net-conns').textContent = `连接 ${net.activeConnections ?? 0}`;
  $('net-rx-speed').textContent = formatRate(net.rxBps || 0);
  $('net-tx-speed').textContent = formatRate(net.txBps || 0);
  $('net-rx-total').textContent = formatBytes(net.totalRxBytes || 0);
  $('net-tx-total').textContent = formatBytes(net.totalTxBytes || 0);

  // Xray Reality Service (shown automatically when installed)
  const xray = data.services.xray || { installed: false };
  state.xrayInstalled = Boolean(xray.installed);
  const xrayBox = $('xray-box');
  const xrayLogFilterBtn = $('log-src-xray-btn');
  if (xrayBox) {
    xrayBox.classList.toggle('hidden', !xray.installed);
  }
  if (xrayLogFilterBtn) {
    xrayLogFilterBtn.classList.toggle('hidden', !xray.installed);
    if (!xray.installed && state.activeLogSource === 'xray') {
      state.activeLogSource = 'system';
    }
  }
  if (xray.installed) {
    const xrayPill = $('xray-status-pill');
    if (xray.activeState === 'active') {
      xrayPill.textContent = '运行中';
      xrayPill.className = 'pill pill-ok';
      $('xray-meta').textContent = `自启：${xray.enabledState} · 端口：${(xray.listeningPorts || []).join(', ') || '未检测到'}`;
    } else {
      xrayPill.textContent = xray.activeState === 'failed' ? '异常停止' : '已停止';
      xrayPill.className = 'pill pill-danger';
      $('xray-meta').textContent = `自启：${xray.enabledState} · 状态：${xray.subState}`;
    }
  }
  renderRemoteQuickPaths();

  // Hysteria 2 Service
  const hy2 = data.services.hysteria;
  state.hy2Installed = hy2.installed;
  const hy2Pill = $('hy2-status-pill');
  const hy2Hint = $('hy2-hint');

  if (!hy2.installed) {
    hy2Pill.textContent = '未安装';
    hy2Pill.className = 'pill pill-warn';
    $('hy2-meta').textContent = '自启：未配置 · 端口：无';
    hy2Hint.classList.remove('hidden');
  } else if (hy2.activeState === 'active') {
    hy2Pill.textContent = '运行中';
    hy2Pill.className = 'pill pill-ok';
    $('hy2-meta').textContent = `自启：${hy2.enabledState} · 端口：${hy2.listeningPorts.join(', ') || '未检测到'}`;
    hy2Hint.classList.add('hidden');
  } else {
    hy2Pill.textContent = hy2.activeState === 'failed' ? '异常停止' : '已停止';
    hy2Pill.className = 'pill pill-danger';
    $('hy2-meta').textContent = `自启：${hy2.enabledState} · 状态：${hy2.subState}`;
    hy2Hint.classList.add('hidden');
  }

  document.querySelectorAll('#hy2-actions button[data-svc="hysteria-server"]').forEach((btn) => {
    btn.disabled = !hy2.installed;
  });
  $('hy2-log-btn').disabled = !hy2.installed;

  // SSH Service
  const sshSvc = data.services.ssh;
  const sshPill = $('ssh-status-pill');
  if (sshSvc.activeState === 'active') {
    sshPill.textContent = '运行中';
    sshPill.className = 'pill pill-ok';
  } else {
    sshPill.textContent = sshSvc.activeState;
    sshPill.className = 'pill pill-warn';
  }
  $('ssh-meta').textContent = `端口：${sshSvc.port} · 自启：${sshSvc.enabledState}`;

  // UFW 3-Port Switch Panel
  renderManagedUfwPorts(data.firewall || {});

  // Chongdongjiasu detection (remote VPS)
  const cd = data.services.chongdongjiasu;
  if (cd && cd.installed) {
    $('cd-box').classList.remove('hidden');
    $('cd-meta').textContent = cd.path;
    const cdPill = $('cd-status-pill');
    if (cd.running) {
      cdPill.textContent = '运行中';
      cdPill.className = 'pill pill-warn';
    } else {
      cdPill.textContent = '未连接 / 未运行';
      cdPill.className = 'pill pill-info';
    }
  } else {
    $('cd-box').classList.add('hidden');
  }

  // Security summary (bottom collapsible)
  const fwMap = {
    active: `${data.firewall.type.toUpperCase()} 已启用`,
    inactive: `${data.firewall.type.toUpperCase()} 未启用`,
    'rules-present': 'iptables 有规则',
    default: 'iptables 默认策略',
  };
  $('sec-fw').textContent = fwMap[data.firewall.status] || data.firewall.type;
  $('sec-pass').textContent =
    data.security.passwordAuth === 'yes'
      ? '已开启（建议后续改密钥）'
      : data.security.passwordAuth === 'no'
        ? '已禁用（仅密钥）'
        : data.security.passwordAuth;
  $('sec-failed').textContent = `${data.security.failedLogins24h} 次`;
  $('sec-fp').textContent = data.hostFingerprint || '已验证';

  // Listening ports table
  const tbody = $('ports-table-body');
  if (!data.ports || data.ports.length === 0) {
    tbody.innerHTML = '<tr><td colspan="4" class="empty-cell">未检测到监听端口</td></tr>';
  } else {
    tbody.innerHTML = data.ports
      .map(
        (p) => `
      <tr>
        <td>${escapeHtml(p.proto.toUpperCase())}</td>
        <td><strong>${escapeHtml(p.port)}</strong></td>
        <td>${escapeHtml(p.address)}</td>
        <td class="text-sans">${escapeHtml(p.process)}</td>
      </tr>`
      )
      .join('');
  }
}

async function loadOverview(silent = false) {
  if (state.busyOverview) return;
  state.busyOverview = true;
  const refreshBtn = $('refresh-btn');
  const labelEl = refreshBtn.querySelector('.btn-label');
  refreshBtn.disabled = true;
  refreshBtn.classList.remove('is-done', 'is-clicked');
  void refreshBtn.offsetWidth;
  if (!silent) refreshBtn.classList.add('is-clicked');
  refreshBtn.classList.add('is-loading');
  if (labelEl) labelEl.textContent = '刷新中...';

  let succeeded = false;
  try {
    const res = await apiFetch('/api/overview');
    renderOverview(res.data);
    succeeded = true;
    if (!silent) showToast('服务器状态已刷新');
  } catch (err) {
    $('conn-dot').className = 'status-dot offline';
    showToast(err.message || '获取状态失败', 'error');
  } finally {
    state.busyOverview = false;
    refreshBtn.disabled = false;
    refreshBtn.classList.remove('is-loading');
    if (labelEl) labelEl.textContent = '刷新数据';
    if (succeeded && !silent) {
      refreshBtn.classList.add('is-done');
      setTimeout(() => refreshBtn.classList.remove('is-done'), 400);
    }
  }
}

/* ==================== Custom Presets & Command History ==================== */
function renderPresets() {
  const row = $('preset-row');
  if (!state.presets || state.presets.length === 0) {
    row.innerHTML = '<span class="service-meta">暂无快捷命令，点右侧「+ 自定义」添加</span>';
    return;
  }

  row.innerHTML = state.presets
    .map(
      (p) => `
      <span class="preset-chip" title="${escapeHtml(p.command)}">
        <button type="button" class="preset-run-btn" data-preset-id="${escapeHtml(p.id)}">${escapeHtml(p.label)}</button>
        <button type="button" class="preset-del-btn" data-preset-del="${escapeHtml(p.id)}" title="删除此快捷按钮" aria-label="删除 ${escapeHtml(p.label)}">×</button>
      </span>`
    )
    .join('');

  row.querySelectorAll('.preset-run-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = state.presets.find((p) => p.id === btn.dataset.presetId);
      if (!item) return;
      $('cmd-input').value = item.command;
      state.historyIndex = -1;
      state.historyDraft = '';
      executeCommand(item.command);
    });
  });

  row.querySelectorAll('.preset-del-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.presetDel;
      try {
        const res = await apiFetch('/api/presets', {
          method: 'DELETE',
          body: JSON.stringify({ id }),
        });
        state.presets = res.data.presets || [];
        renderPresets();
        showToast('已删除快捷命令按钮');
      } catch (err) {
        showToast(err.message || '删除失败', 'error');
      }
    });
  });
}

async function loadPresets() {
  try {
    const res = await apiFetch('/api/presets');
    state.presets = res.data.presets || [];
    state.cmdHistory = res.data.history || [];
    state.historyIndex = -1;
    renderPresets();
  } catch {
    // keep current state on transient failure
  }
}

/* ==================== Diagnostics, Services, Logs, Command ==================== */
async function runDiagnostics() {
  const btn = $('run-diag-btn');
  btn.disabled = true;
  btn.textContent = '检测中...';
  $('diag-table-body').innerHTML =
    '<tr><td colspan="4" class="empty-cell">正在从 VPS 发起网络与 Claude 探测，请稍候（约 3~8 秒）...</td></tr>';

  try {
    const res = await apiFetch('/api/diagnostics/network', { method: 'POST', body: '{}' });
    const d = res.data;
    $('diag-ip').textContent = d.outboundIp || '-';
    const locParts = [d.geo.country, d.geo.region, d.geo.city].filter((x) => x && x !== '-');
    $('diag-geo').textContent = `${locParts.join(' · ') || '-'} (${d.geo.isp || '-'})`;
    $('diag-tz').textContent = d.geo.timezone || '-';

    $('diag-table-body').innerHTML = d.probes
      .map((p) => {
        const pillClass = p.status === 'ok' ? 'pill-ok' : p.status === 'warn' ? 'pill-warn' : 'pill-danger';
        return `
        <tr>
          <td class="text-sans"><strong>${escapeHtml(p.label)}</strong></td>
          <td>${p.httpCode || 'ERR'}</td>
          <td>${p.latencyMs ? `${p.latencyMs} ms` : '-'}</td>
          <td class="text-sans"><span class="pill ${pillClass}">${escapeHtml(p.note)}</span></td>
        </tr>`;
      })
      .join('');

    showToast('出口与可达性检测完成');
  } catch (err) {
    $('diag-table-body').innerHTML = `<tr><td colspan="4" class="empty-cell">${escapeHtml(err.message)}</td></tr>`;
    showToast(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = '开始检测';
  }
}

async function handleServiceAction(service, action) {
  if (action === 'stop') {
    const ok = await showConfirmModal('确认停止服务', `确定要停止 ${service} 服务吗？`);
    if (!ok) return;
  }

  try {
    showToast(`正在执行 ${service} ${action}...`);
    const res = await apiFetch('/api/service/action', {
      method: 'POST',
      body: JSON.stringify({ service, action }),
    });
    const out = [res.data.stdout, res.data.stderr].filter(Boolean).join('\n');
    setTerminal(`服务操作：systemctl ${action} ${service}（耗时 ${res.data.durationMs} ms）`, out || '执行成功');
    showToast(`${service} ${action} 执行完成`);
    await loadOverview(true);
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function loadLogs(source = state.activeLogSource) {
  state.activeLogSource = source;
  document.querySelectorAll('.pill-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.logSrc === source);
  });

  const btn = $('fetch-logs-btn');
  btn.disabled = true;
  btn.textContent = '拉取中...';
  setTerminal(`正在拉取 ${source} 最近 80 行日志...`, '加载中...');

  try {
    const res = await apiFetch(`/api/logs?source=${encodeURIComponent(source)}&lines=80`);
    const timeStr = new Date(res.data.fetchedAt).toLocaleTimeString('zh-CN', { hour12: false });
    setTerminal(`日志来源：${source} · 最近 ${res.data.lines} 行 · ${timeStr}`, res.data.content);
  } catch (err) {
    setTerminal('拉取日志失败', err.message);
    showToast(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = '拉取日志';
  }
}

async function executeCommand(command) {
  const cmd = String(command || '').trim();
  if (!cmd) return;

  const btn = $('cmd-run-btn');
  btn.disabled = true;
  btn.classList.add('is-running');
  btn.textContent = '执行中...';
  setTerminal(`$ ${cmd}`, '正在执行...');

  try {
    const res = await apiFetch('/api/command', {
      method: 'POST',
      body: JSON.stringify({ command: cmd }),
    });
    const d = res.data;
    if (Array.isArray(d.history)) {
      state.cmdHistory = d.history;
      state.historyIndex = -1;
      state.historyDraft = '';
    }
    const combined = [d.stdout, d.stderr ? `[stderr]\n${d.stderr}` : ''].filter(Boolean).join('\n');
    const truncNote = d.truncated ? ' · 输出已截断' : '';
    setTerminal(`$ ${d.command} · ${d.durationMs} ms${truncNote}`, combined || '(命令无输出)');
  } catch (err) {
    setTerminal(`$ ${cmd} · 执行出错`, err.message);
    showToast(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.classList.remove('is-running');
    btn.textContent = '执行';
  }
}

function switchConsoleTab(tab) {
  state.activeTab = tab;
  $('tab-logs').classList.toggle('active', tab === 'logs');
  $('tab-cmd').classList.toggle('active', tab === 'cmd');
  $('tab-logs').setAttribute('aria-selected', String(tab === 'logs'));
  $('tab-cmd').setAttribute('aria-selected', String(tab === 'cmd'));
  $('logs-controls').classList.toggle('hidden', tab !== 'logs');
  $('cmd-controls').classList.toggle('hidden', tab !== 'cmd');
}

/* ==================== Dual-Pane SFTP File Upload Modal ==================== */
function setUploadStatus(message = '', type = '') {
  const box = $('upload-status-box');
  if (!message) {
    box.textContent = '';
    box.className = 'upload-status hidden';
    return;
  }
  box.textContent = message;
  box.className = `upload-status ${type === 'error' ? 'error' : 'ok'}`;
}

function updateUploadPreview() {
  const sel = state.upload.selectedLocalFile;
  const fallbackRemote = (state.vps?.username || 'root') === 'root' ? '/root' : `/home/${state.vps.username}`;
  const remoteDir = state.upload.remotePath || fallbackRemote;
  const fileName = $('remote-filename-input').value.trim() || (sel ? sel.name : '');
  const submitBtn = $('upload-submit-btn');

  if (!sel) {
    $('local-selected-text').textContent = '尚未选择文件（单击文件夹进入，单击文件选中）';
    $('upload-route-preview').textContent = '请先在左侧选择一个本地文件，在右侧进入目标目录';
    submitBtn.disabled = true;
    return;
  }

  $('local-selected-text').textContent = `${sel.path} (${formatBytes(sel.size)})`;
  const joinedRemote = remoteDir.endsWith('/') ? `${remoteDir}${fileName}` : `${remoteDir}/${fileName}`;
  $('upload-route-preview').textContent = `传输预览：${sel.path}  →  ${joinedRemote}`;
  submitBtn.disabled = state.upload.uploading || !fileName;
}

async function loadLocalDir(targetPath = '') {
  const listEl = $('local-fs-list');
  listEl.innerHTML = '<div class="fs-empty">读取本地目录中...</div>';
  try {
    const query = targetPath ? `?path=${encodeURIComponent(targetPath)}` : '';
    const res = await apiFetch(`/api/local/fs${query}`);
    const d = res.data;
    state.upload.localPath = d.path;
    state.upload.localParent = d.parent;
    $('local-path-input').value = d.path === '__DRIVES__' ? '' : d.path;
    $('local-up-btn').disabled = !d.parent;

    // Render quick path buttons
    const quickEl = $('local-quick-paths');
    quickEl.innerHTML = (d.quickPaths || [])
      .map(
        (q) => `<button type="button" class="fs-chip-btn" data-local-dir="${escapeHtml(q.path)}">${escapeHtml(q.label)}</button>`
      )
      .join('');
    quickEl.querySelectorAll('.fs-chip-btn').forEach((btn) => {
      btn.addEventListener('click', () => loadLocalDir(btn.dataset.localDir));
    });

    if (!d.entries || d.entries.length === 0) {
      listEl.innerHTML = '<div class="fs-empty">当前目录为空</div>';
      return;
    }

    const selPath = state.upload.selectedLocalFile ? state.upload.selectedLocalFile.path : '';
    listEl.innerHTML = d.entries
      .map((entry, idx) => {
        const icon = entry.isDir ? '📁' : '📄';
        const meta = entry.isDir ? '文件夹' : formatBytes(entry.size);
        const isSel = !entry.isDir && entry.path === selPath;
        return `
        <button type="button" class="fs-entry ${isSel ? 'selected' : ''}" data-local-idx="${idx}" title="${escapeHtml(entry.path)}">
          <span class="fs-entry-name">${icon} ${escapeHtml(entry.name)}</span>
          <span class="fs-entry-meta">${escapeHtml(meta)}</span>
        </button>`;
      })
      .join('');

    listEl.querySelectorAll('.fs-entry').forEach((btn) => {
      const entry = d.entries[Number(btn.dataset.localIdx)];
      btn.addEventListener('click', () => {
        if (entry.isDir) {
          loadLocalDir(entry.path);
          return;
        }
        state.upload.selectedLocalFile = entry;
        $('remote-filename-input').value = entry.name;
        listEl.querySelectorAll('.fs-entry.selected').forEach((el) => el.classList.remove('selected'));
        btn.classList.add('selected');
        setUploadStatus('');
        updateUploadPreview();
      });
    });
  } catch (err) {
    listEl.innerHTML = `<div class="fs-empty">${escapeHtml(err.message)}</div>`;
  }
}

async function loadRemoteDir(targetPath = '') {
  const listEl = $('remote-fs-list');
  listEl.innerHTML = '<div class="fs-empty">读取 VPS 目录中...</div>';
  try {
    const query = targetPath ? `?path=${encodeURIComponent(targetPath)}` : '';
    const res = await apiFetch(`/api/remote/fs${query}`);
    const d = res.data;
    state.upload.remotePath = d.path;
    state.upload.remoteParent = d.parent;
    $('remote-path-input').value = d.path;
    $('remote-up-btn').disabled = !d.parent;
    updateUploadPreview();

    if (!d.entries || d.entries.length === 0) {
      listEl.innerHTML = '<div class="fs-empty">当前目录为空</div>';
      return;
    }

    listEl.innerHTML = d.entries
      .map((entry, idx) => {
        const icon = entry.isDir ? '📁' : '📄';
        const meta = entry.isDir ? '目录' : formatBytes(entry.size);
        return `
        <button type="button" class="fs-entry" data-remote-idx="${idx}" title="${escapeHtml(entry.path)}">
          <span class="fs-entry-name">${icon} ${escapeHtml(entry.name)}</span>
          <span class="fs-entry-meta">${escapeHtml(meta)}</span>
        </button>`;
      })
      .join('');

    listEl.querySelectorAll('.fs-entry').forEach((btn) => {
      const entry = d.entries[Number(btn.dataset.remoteIdx)];
      btn.addEventListener('click', () => {
        if (entry.isDir) {
          loadRemoteDir(entry.path);
        }
      });
    });
  } catch (err) {
    listEl.innerHTML = `<div class="fs-empty">${escapeHtml(err.message)}</div>`;
  }
}

function openUploadModal() {
  setUploadStatus('');
  $('upload-modal').classList.remove('hidden');
  renderRemoteQuickPaths();
  updateUploadPreview();
  loadLocalDir(state.upload.localPath || '');
  loadRemoteDir(state.upload.remotePath || '');
}

function closeUploadModal(force = false) {
  if (state.upload.uploading && !force) return;
  $('upload-modal').classList.add('hidden');
}

async function performUpload() {
  const sel = state.upload.selectedLocalFile;
  const remoteDir = $('remote-path-input').value.trim() || state.upload.remotePath || '';
  const remoteFilename = $('remote-filename-input').value.trim() || (sel ? sel.name : '');

  if (!sel) {
    setUploadStatus('请先在左侧选择要上传的本地文件。', 'error');
    return;
  }

  state.upload.uploading = true;
  const btn = $('upload-submit-btn');
  btn.disabled = true;
  btn.textContent = '上传中...';
  setUploadStatus('');

  try {
    const res = await apiFetch('/api/sftp/upload', {
      method: 'POST',
      body: JSON.stringify({
        localPath: sel.path,
        remoteDir,
        remoteFilename,
      }),
    });
    const d = res.data;
    const msg = `上传成功：${d.remotePath}（${formatBytes(d.bytes)}，耗时 ${d.durationMs} ms）`;
    setUploadStatus(msg, 'ok');
    showToast(msg, 'ok');
    await loadRemoteDir(remoteDir);
  } catch (err) {
    const errMsg = err.message || '文件上传失败';
    setUploadStatus(`上传失败：${errMsg}`, 'error');
    showToast(`上传失败：${errMsg}`, 'error');
  } finally {
    state.upload.uploading = false;
    btn.textContent = '开始上传';
    updateUploadPreview();
  }
}

/* ==================== Event Bindings ==================== */
function bindEvents() {
  // Password show/hide
  $('toggle-pwd-btn').addEventListener('click', () => {
    const input = $('ssh-password');
    const showing = input.type === 'text';
    input.type = showing ? 'password' : 'text';
    $('toggle-pwd-btn').textContent = showing ? '显示' : '隐藏';
  });

  // Auth mode switcher (password / private key)
  $('auth-tab-password').addEventListener('click', () => setLoginAuthMode('password'));
  $('auth-tab-key').addEventListener('click', () => setLoginAuthMode('key'));
  $('ssh-key-path').addEventListener('input', () => {
    if (state.loginAuthType === 'key') setLoginAuthMode('key');
  });

  // Update login header preview if user edits target fields
  ['ssh-host', 'ssh-user', 'ssh-port'].forEach((id) => {
    $(id).addEventListener('input', updateLoginTargetMeta);
  });

  // Login submit
  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = $('login-error');
    errBox.classList.add('hidden');

    const authType = state.loginAuthType;
    const password = $('ssh-password').value;
    const privateKeyPath = $('ssh-key-path').value.trim();
    const passphrase = $('ssh-key-passphrase').value;
    const host = $('ssh-host').value.trim();
    const username = $('ssh-user').value.trim();
    const port = Number($('ssh-port').value);

    const submitBtn = $('login-submit-btn');
    submitBtn.disabled = true;
    submitBtn.textContent = authType === 'key' ? '正在验证 SSH 私钥连接...' : '正在验证 SSH 连接...';

    try {
      const res = await apiFetch('/api/login', {
        method: 'POST',
        body: JSON.stringify({
          nodeId: state.selectedNodeId,
          host,
          port,
          username,
          authType,
          password: authType === 'password' ? password : '',
          privateKeyPath: authType === 'key' ? privateKeyPath : '',
          passphrase: authType === 'key' ? passphrase : '',
        }),
      });
      state.selectedNodeId = res.nodeId || state.selectedNodeId;
      state.authenticatedNodes = res.authenticatedNodes || [];
      state.vps = res.vps;
      $('ssh-password').value = '';
      $('ssh-key-passphrase').value = '';
      switchToDashboard();
      showToast(`已连接到 ${res.vps.host}`);
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
      if (authType === 'key') $('ssh-key-path').focus();
      else $('ssh-password').select();
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = state.loginAuthType === 'key' ? '使用密钥连接并进入面板' : '验证并进入面板';
    }
  });

  // Node navigation, Usage Analytics & Subscription Generator
  $('open-usage-btn').addEventListener('click', () => switchToUsage());
  $('back-to-nodes-from-usage').addEventListener('click', () => switchToNodes());
  $('sync-usage-btn').addEventListener('click', () => loadUsageAnalytics(false));
  $('open-sub-gen-btn').addEventListener('click', openSubGenModal);
  $('usage-open-sub-btn').addEventListener('click', openSubGenModal);
  $('sub-gen-close-btn').addEventListener('click', closeSubGenModal);
  $('sub-gen-cancel-btn').addEventListener('click', closeSubGenModal);
  $('sub-gen-download-btn').addEventListener('click', downloadLastSubYaml);
  $('sub-admin-password').addEventListener('input', updateSubGenButtonState);
  $('sub-remark').addEventListener('input', updateSubGenButtonState);

  $('sub-gen-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const password = $('sub-admin-password').value;
    const remark = $('sub-remark').value.trim();
    if (!password || !remark) return;

    const btn = $('sub-gen-submit-btn');
    const statusEl = $('sub-gen-status');
    btn.disabled = true;
    btn.textContent = '生成中...';
    statusEl.className = 'upload-status hidden';

    try {
      const res = await apiFetch('/api/subscription/generate', {
        method: 'POST',
        body: JSON.stringify({ password, remark }),
      });
      const d = res.data;
      state.lastGeneratedSub = d;
      statusEl.textContent = `订阅已生成并保存至：${d.savedPath}（对方导入产生流量后自动显示在使用情况中）`;
      statusEl.className = 'upload-status ok';
      $('sub-gen-download-btn').classList.remove('hidden');
      $('sub-admin-password').value = '';
      showToast(`已生成订阅：${d.fileName}`);
    } catch (err) {
      statusEl.textContent = err.message || '生成订阅失败';
      statusEl.className = 'upload-status error';
      showToast(err.message || '生成订阅失败', 'error');
    } finally {
      btn.textContent = '生成订阅';
      updateSubGenButtonState();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('sub-gen-modal').classList.contains('hidden')) {
      closeSubGenModal();
    }
  });

  $('back-to-nodes-btn').addEventListener('click', () => switchToNodes());
  $('switch-node-btn').addEventListener('click', () => switchToNodes());
  $('refresh-btn').addEventListener('click', () => loadOverview(false));

  $('logout-btn').addEventListener('click', async () => {
    try {
      const res = await apiFetch('/api/logout', {
        method: 'POST',
        body: JSON.stringify({ nodeId: state.selectedNodeId }),
      });
      state.authenticatedNodes = res.authenticatedNodes || [];
    } catch {
      state.authenticatedNodes = state.authenticatedNodes.filter((id) => id !== state.selectedNodeId);
    }
    closeUploadModal(true);
    switchToNodes();
    showToast('已断开当前节点会话');
  });

  // Upload File Modal triggers
  $('open-upload-btn').addEventListener('click', openUploadModal);
  $('upload-close-btn').addEventListener('click', () => closeUploadModal(false));
  $('upload-cancel-btn').addEventListener('click', () => closeUploadModal(false));
  $('upload-submit-btn').addEventListener('click', performUpload);

  $('local-path-form').addEventListener('submit', (e) => {
    e.preventDefault();
    loadLocalDir($('local-path-input').value.trim() || '__DRIVES__');
  });
  $('local-up-btn').addEventListener('click', () => {
    if (state.upload.localParent) {
      loadLocalDir(state.upload.localParent);
    }
  });

  $('remote-path-form').addEventListener('submit', (e) => {
    e.preventDefault();
    loadRemoteDir($('remote-path-input').value.trim() || '');
  });
  $('remote-up-btn').addEventListener('click', () => {
    if (state.upload.remoteParent) {
      loadRemoteDir(state.upload.remoteParent);
    }
  });
  $('remote-filename-input').addEventListener('input', updateUploadPreview);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('upload-modal').classList.contains('hidden')) {
      closeUploadModal(false);
    }
  });

  // Service action buttons
  document.querySelectorAll('button[data-svc][data-act]').forEach((btn) => {
    btn.addEventListener('click', () => {
      handleServiceAction(btn.dataset.svc, btn.dataset.act);
    });
  });

  $('hy2-log-btn').addEventListener('click', () => {
    switchConsoleTab('logs');
    loadLogs('hysteria');
  });

  $('xray-log-btn').addEventListener('click', () => {
    switchConsoleTab('logs');
    loadLogs('xray');
  });

  $('ssh-log-btn').addEventListener('click', () => {
    switchConsoleTab('logs');
    loadLogs('ssh');
  });

  // Reboot VPS
  $('reboot-btn').addEventListener('click', async () => {
    const ok = await showConfirmModal(
      '确认重启 VPS 服务器？',
      `即将重启 ${state.vps.host}。重启期间 SSH 和所有服务会中断约 30~60 秒，请确认当前无重要任务正在运行。`
    );
    if (!ok) return;

    try {
      const res = await apiFetch('/api/system/reboot', {
        method: 'POST',
        body: JSON.stringify({ confirm: true }),
      });
      switchToLogin(res.message);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Diagnostics
  $('run-diag-btn').addEventListener('click', runDiagnostics);

  // Copy fingerprint
  $('sec-fp').addEventListener('click', async () => {
    const text = $('sec-fp').textContent;
    if (!text || text === '--') return;
    try {
      await navigator.clipboard.writeText(text);
      showToast('已复制 SSH 主机指纹');
    } catch {
      showToast('复制失败', 'error');
    }
  });

  // Console tabs
  $('tab-logs').addEventListener('click', () => switchConsoleTab('logs'));
  $('tab-cmd').addEventListener('click', () => switchConsoleTab('cmd'));

  document.querySelectorAll('.pill-btn[data-log-src]').forEach((btn) => {
    btn.addEventListener('click', () => loadLogs(btn.dataset.logSrc));
  });
  $('fetch-logs-btn').addEventListener('click', () => loadLogs(state.activeLogSource));

  // Custom presets add form
  $('toggle-add-preset-btn').addEventListener('click', () => {
    const form = $('add-preset-form');
    form.classList.toggle('hidden');
    if (!form.classList.contains('hidden')) {
      $('new-preset-label').focus();
    }
  });

  $('cancel-add-preset-btn').addEventListener('click', () => {
    $('add-preset-form').classList.add('hidden');
    $('new-preset-label').value = '';
    $('new-preset-cmd').value = '';
  });

  $('add-preset-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const label = $('new-preset-label').value.trim();
    const command = $('new-preset-cmd').value.trim();
    if (!label || !command) return;

    try {
      const res = await apiFetch('/api/presets', {
        method: 'POST',
        body: JSON.stringify({ label, command }),
      });
      state.presets = res.data.presets || [];
      renderPresets();
      $('new-preset-label').value = '';
      $('new-preset-cmd').value = '';
      $('add-preset-form').classList.add('hidden');
      showToast(`已添加快捷命令「${label}」`);
    } catch (err) {
      showToast(err.message || '保存快捷命令失败', 'error');
    }
  });

  // Command input Up/Down history navigation
  $('cmd-input').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    if (!state.cmdHistory || state.cmdHistory.length === 0) return;

    e.preventDefault();
    const input = $('cmd-input');
    if (e.key === 'ArrowUp') {
      if (state.historyIndex === -1) {
        state.historyDraft = input.value;
      }
      if (state.historyIndex < state.cmdHistory.length - 1) {
        state.historyIndex += 1;
        input.value = state.cmdHistory[state.historyIndex];
      }
    } else if (e.key === 'ArrowDown') {
      if (state.historyIndex > 0) {
        state.historyIndex -= 1;
        input.value = state.cmdHistory[state.historyIndex];
      } else if (state.historyIndex === 0) {
        state.historyIndex = -1;
        input.value = state.historyDraft;
      }
    }
    requestAnimationFrame(() => {
      input.setSelectionRange(input.value.length, input.value.length);
    });
  });

  $('cmd-form').addEventListener('submit', (e) => {
    e.preventDefault();
    executeCommand($('cmd-input').value);
  });

  $('copy-output-btn').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('terminal-output').textContent);
      showToast('已复制控制台输出');
    } catch {
      showToast('复制失败', 'error');
    }
  });

  // Clear button clears BOTH terminal output AND command input
  $('clear-output-btn').addEventListener('click', () => {
    setTerminal('已清空输出与命令', '');
    $('cmd-input').value = '';
    state.historyIndex = -1;
    state.historyDraft = '';
  });
}

async function bootstrap() {
  bindEvents();
  try {
    const res = await apiFetch('/api/config');
    state.isAdminHost = Boolean(res.isAdminHost);
    $('open-usage-btn').classList.toggle('hidden', !state.isAdminHost);
    $('open-sub-gen-btn').classList.toggle('hidden', !state.isAdminHost);
    $('usage-open-sub-btn').classList.toggle('hidden', !state.isAdminHost);
    state.nodes = Array.isArray(res.nodes) && res.nodes.length > 0
      ? res.nodes
      : [{ id: 'us-1', name: '美国节点', region: 'US', ...res.vps }];
    state.nodeLatencyRefreshMs = Number(res.nodeLatencyRefreshMs) || 3000;
    state.authenticatedNodes = Array.isArray(res.authenticatedNodes) ? res.authenticatedNodes : [];
    state.selectedNodeId = res.activeNodeId || state.nodes[0].id;
    state.vps = res.vps;
  } catch {
    state.nodes = [{ id: 'us-1', name: '美国节点', region: 'US', host: '192.255.232.253', port: 22, username: 'root' }];
    state.selectedNodeId = 'us-1';
  }
  // Always land on Node Selector page first on initial open
  switchToNodes();
}

bootstrap();

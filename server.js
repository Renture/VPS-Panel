import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG } from './config.js';
import { SshSessionClient, formatSshError } from './ssh-manager.js';
import {
  collectOverview,
  runNetworkDiagnostics,
  runServiceAction,
  toggleUfwPort,
  fetchLogs,
  runCommand,
} from './collectors.js';
import {
  isAdminHostAvailable,
  generateSubscriptionFile,
  renameMemberAlias,
  syncAndCollectUsage,
} from './subscription.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const USER_DATA_FILE = path.join(__dirname, 'user-data.json');

const DEFAULT_PRESETS = [
  { id: 'preset_mem', label: '内存前10进程', command: 'ps aux --sort=-%mem | head -n 11' },
  { id: 'preset_disk', label: '磁盘列表', command: 'df -h' },
  { id: 'preset_route', label: '网络路由', command: 'ip route' },
  { id: 'preset_fw', label: '防火墙详情', command: '([ "$(id -u)" -eq 0 ] && ufw status verbose || sudo -n ufw status verbose) 2>/dev/null || ([ "$(id -u)" -eq 0 ] && iptables -L -n || sudo -n iptables -L -n) | head -n 30' },
  {
    id: 'preset_nettest',
    label: '测试网络',
    command: 'ping -c 3 -W 2 1.1.1.1 && curl -4 -sS -o /dev/null --max-time 5 -w "Google HTTP %{http_code} (%{time_total}s)\\n" https://www.google.com && curl -4 -sS -o /dev/null --max-time 5 -w "Cloudflare HTTP %{http_code} (%{time_total}s)\\n" https://1.1.1.1',
  },
];

const MAX_HISTORY_ITEMS = 50;

async function loadUserData() {
  try {
    const raw = await fs.readFile(USER_DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    const presets = Array.isArray(parsed.presets) ? parsed.presets : DEFAULT_PRESETS;
    const history = Array.isArray(parsed.history) ? parsed.history.slice(0, MAX_HISTORY_ITEMS) : [];
    return { presets, history };
  } catch {
    const initial = { presets: DEFAULT_PRESETS.map((p) => ({ ...p })), history: [] };
    await saveUserData(initial).catch(() => {});
    return initial;
  }
}

async function saveUserData(data) {
  await fs.writeFile(USER_DATA_FILE, JSON.stringify(data, null, 2), 'utf8');
}

async function recordCommandHistory(command) {
  const trimmed = String(command || '').trim();
  if (!trimmed) return [];
  const data = await loadUserData();
  const next = [trimmed, ...data.history.filter((c) => c !== trimmed)].slice(0, MAX_HISTORY_ITEMS);
  data.history = next;
  await saveUserData(data).catch(() => {});
  return next;
}

async function getWindowsDrives() {
  const drives = [];
  for (let code = 67; code <= 90; code += 1) {
    const root = `${String.fromCharCode(code)}:\\`;
    try {
      await fs.access(root);
      drives.push({
        name: root,
        path: root,
        isDir: true,
        size: 0,
        mtime: 0,
      });
    } catch {
      // drive not available
    }
  }
  return drives;
}

async function getLocalQuickPaths() {
  const home = os.homedir();
  const candidates = [
    { label: '桌面', path: path.join(home, 'Desktop') },
    { label: '下载', path: path.join(home, 'Downloads') },
    { label: 'C:\\', path: 'C:\\' },
    { label: 'D:\\', path: 'D:\\' },
    { label: '面板目录', path: __dirname },
  ];
  const valid = [];
  for (const item of candidates) {
    try {
      const st = await fs.stat(item.path);
      if (st.isDirectory()) valid.push(item);
    } catch {
      // skip unavailable path
    }
  }
  return valid;
}

async function listLocalDir(requestedPath) {
  const quickPaths = await getLocalQuickPaths();
  const trimmed = String(requestedPath || '').trim();

  if (trimmed === '__DRIVES__') {
    const drives = await getWindowsDrives();
    return { path: '__DRIVES__', displayPath: '此电脑（磁盘列表）', parent: null, quickPaths, entries: drives };
  }

  let target = trimmed;
  if (!target) {
    const desktop = path.join(os.homedir(), 'Desktop');
    try {
      const st = await fs.stat(desktop);
      target = st.isDirectory() ? desktop : os.homedir();
    } catch {
      target = os.homedir();
    }
  }

  const resolved = path.resolve(target);
  const stat = await fs.stat(resolved);
  if (!stat.isDirectory()) {
    throw new Error('所选本地路径不是文件夹');
  }

  const dirents = await fs.readdir(resolved, { withFileTypes: true });
  const entries = [];
  for (const d of dirents) {
    const full = path.join(resolved, d.name);
    let isDir = d.isDirectory();
    let size = 0;
    let mtime = 0;
    try {
      const st = await fs.stat(full);
      isDir = st.isDirectory();
      size = isDir ? 0 : st.size;
      mtime = st.mtimeMs || 0;
    } catch {
      // Skip unreadable system entries like System Volume Information
      continue;
    }
    entries.push({ name: d.name, path: full, isDir, size, mtime });
  }

  entries.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh-CN');
  });

  const parsed = path.parse(resolved);
  const isDriveRoot = resolved === parsed.root;
  const parent = isDriveRoot ? '__DRIVES__' : path.dirname(resolved);
  return { path: resolved, displayPath: resolved, parent, quickPaths, entries };
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
};

// In-memory only multi-node session store; credentials are never persisted to disk
const sessions = new Map();
const loginFailures = [];
let pendingLatencyProbe = null;

function pingHostIcmp(host, timeoutMs = 2000) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const isWin = process.platform === 'win32';
    const sec = Math.max(1, Math.ceil(timeoutMs / 1000));
    const args = isWin ? ['-n', '1', '-w', String(timeoutMs), host] : ['-c', '1', '-W', String(sec), host];
    execFile('ping', args, { timeout: timeoutMs + 300, windowsHide: true }, (err, stdout = '') => {
      const out = String(stdout || '');
      // Matches both English (time=238ms / time<1ms) and Chinese Windows (时间=238ms / 时间<1ms)
      const m = out.match(/(?:time|时间)\s*[=<]\s*([\d.]+)\s*ms/i);
      if (m) {
        resolve({ online: true, latencyMs: Math.max(1, Math.round(Number(m[1]))) });
        return;
      }
      if (!err && /TTL=/i.test(out)) {
        resolve({ online: true, latencyMs: Math.max(1, Date.now() - startedAt) });
        return;
      }
      resolve({ online: false, latencyMs: null });
    });
  });
}

function probeHostTcp(host, port, timeoutMs = 2000) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const sock = net.createConnection({ host, port: Number(port) });
    let settled = false;
    const finish = (online) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      resolve({
        online,
        latencyMs: online ? Math.max(1, Date.now() - startedAt) : null,
      });
    };
    sock.setTimeout(timeoutMs, () => finish(false));
    sock.on('connect', () => finish(true));
    sock.on('error', () => finish(false));
  });
}

async function probeNodeReachability(node) {
  const probeCfg = node.latencyProbe || { type: 'icmp' };
  if (probeCfg.type === 'tcp' && probeCfg.port) {
    return probeHostTcp(node.host, probeCfg.port, 2000);
  }
  return pingHostIcmp(node.host, 2000);
}

async function probeAllNodesLatency() {
  if (pendingLatencyProbe) return pendingLatencyProbe;
  pendingLatencyProbe = (async () => {
    try {
      const results = await Promise.all(
        CONFIG.nodes.map(async (node) => {
          const probe = await probeNodeReachability(node);
          return {
            id: node.id,
            host: node.host,
            online: probe.online,
            latencyMs: probe.latencyMs,
          };
        })
      );
      return { checkedAt: new Date().toISOString(), results };
    } finally {
      pendingLatencyProbe = null;
    }
  })();
  return pendingLatencyProbe;
}

async function getPublicNodesConfig() {
  return Promise.all(
    CONFIG.nodes.map(async (node) => {
      let keyFileAvailable = false;
      if (node.defaultKeyPath) {
        try {
          const st = await fs.stat(node.defaultKeyPath);
          keyFileAvailable = st.isFile();
        } catch {
          keyFileAvailable = false;
        }
      }
      return {
        id: node.id,
        name: node.name,
        region: node.region,
        regionLabel: node.regionLabel,
        protocolLabel: node.protocolLabel || '',
        host: node.host,
        port: node.port,
        username: node.username,
        authType: node.authType || 'password',
        defaultKeyPath: node.defaultKeyPath || '',
        keyFileAvailable,
      };
    })
  );
}

async function readLocalPrivateKeyFile(filePath) {
  const trimmed = String(filePath || '').trim();
  if (!trimmed) {
    throw new Error('请输入本机私钥文件路径（例如 E:\\VPS资料\\VPS-Sydney.pem）');
  }
  let stat;
  try {
    stat = await fs.stat(trimmed);
  } catch {
    throw new Error(`未找到私钥文件：${trimmed}`);
  }
  if (!stat.isFile()) {
    throw new Error('所填路径不是有效的私钥文件');
  }
  if (stat.size <= 0 || stat.size > 64 * 1024) {
    throw new Error('私钥文件大小异常（超过 64 KB 或为空）');
  }
  const content = await fs.readFile(trimmed, 'utf8');
  if (!/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(content)) {
    throw new Error('文件内容不是有效的 PEM / OpenSSH 私钥');
  }
  return content;
}

function parseCookies(cookieHeader = '') {
  const result = {};
  for (const pair of cookieHeader.split(';')) {
    const idx = pair.indexOf('=');
    if (idx > 0) {
      const k = pair.slice(0, idx).trim();
      const v = pair.slice(idx + 1).trim();
      result[k] = decodeURIComponent(v);
    }
  }
  return result;
}

function disconnectAllNodes(session) {
  if (!session || !session.nodes) return;
  for (const ssh of session.nodes.values()) {
    try {
      ssh.disconnect(true);
    } catch {
      // ignore
    }
  }
  session.nodes.clear();
}

function getSession(req) {
  const cookies = parseCookies(req.headers.cookie || '');
  const sid = cookies[CONFIG.sessionCookieName];
  if (!sid) return null;
  const session = sessions.get(sid);
  if (!session) return null;

  if (Date.now() - session.lastActiveAt > CONFIG.sessionIdleTtlMs) {
    disconnectAllNodes(session);
    sessions.delete(sid);
    return null;
  }
  session.lastActiveAt = Date.now();
  return session;
}

function getActiveSsh(session, req) {
  if (!session || !session.nodes) return null;
  const headerNodeId = String(req?.headers?.['x-node-id'] || '').trim();
  if (headerNodeId && session.nodes.has(headerNodeId)) {
    session.activeNodeId = headerNodeId;
    return session.nodes.get(headerNodeId);
  }
  if (session.activeNodeId && session.nodes.has(session.activeNodeId)) {
    return session.nodes.get(session.activeNodeId);
  }
  const first = session.nodes.entries().next();
  if (!first.done) {
    session.activeNodeId = first.value[0];
    return first.value[1];
  }
  return null;
}

function destroySession(sid) {
  const session = sessions.get(sid);
  if (session) {
    disconnectAllNodes(session);
    sessions.delete(sid);
  }
}

function destroyNodeFromSession(sid, nodeId) {
  const session = sessions.get(sid);
  if (!session) return true;
  if (!nodeId) {
    destroySession(sid);
    return true;
  }
  const ssh = session.nodes.get(nodeId);
  if (ssh) {
    ssh.disconnect(true);
    session.nodes.delete(nodeId);
  }
  if (session.activeNodeId === nodeId) {
    const next = session.nodes.keys().next();
    session.activeNodeId = next.done ? null : next.value;
  }
  if (session.nodes.size === 0) {
    sessions.delete(sid);
    return true;
  }
  return false;
}

function checkRateLimit() {
  const now = Date.now();
  while (loginFailures.length > 0 && now - loginFailures[0] > CONFIG.loginWindowMs) {
    loginFailures.shift();
  }
  return loginFailures.length < CONFIG.loginMaxFailuresPerWindow;
}

function recordLoginFailure() {
  loginFailures.push(Date.now());
}

function isLocalOriginAllowed(req) {
  const allowedHosts = new Set([
    `127.0.0.1:${CONFIG.listenPort}`,
    `localhost:${CONFIG.listenPort}`,
  ]);

  const hostHeader = req.headers.host || '';
  if (!allowedHosts.has(hostHeader)) return false;

  const origin = req.headers.origin;
  if (origin) {
    try {
      const parsed = new URL(origin);
      if (!allowedHosts.has(parsed.host)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

function sendJson(res, statusCode, data, extraHeaders = {}) {
  const payload = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(payload);
}

async function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;

    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new Error('无效的 JSON 请求格式'));
      }
    });

    req.on('error', reject);
  });
}

async function serveStatic(res, reqPath) {
  const normalized = reqPath === '/' ? '/index.html' : reqPath;
  const fullPath = path.resolve(PUBLIC_DIR, `.${normalized}`);

  if (!fullPath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  try {
    const stat = await fs.stat(fullPath);
    if (!stat.isFile()) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    const content = await fs.readFile(fullPath);
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(content);
  } catch {
    res.writeHead(404);
    res.end('Not Found');
  }
}

async function handleApi(req, res, parsedUrl) {
  const { pathname, searchParams } = parsedUrl;

  if (!isLocalOriginAllowed(req)) {
    sendJson(res, 403, { ok: false, error: '仅允许本机页面访问该接口' });
    return;
  }

  // CSRF check for mutating API requests
  if (req.method !== 'GET' && req.headers['x-requested-with'] !== 'fetch') {
    sendJson(res, 403, { ok: false, error: '缺少安全请求标识' });
    return;
  }

  // Public config / multi-node session check (no sensitive data)
  if (req.method === 'GET' && pathname === '/api/config') {
    const session = getSession(req);
    const activeSsh = getActiveSsh(session, req);
    const authenticatedNodes = session ? Array.from(session.nodes.keys()) : [];
    const [isAdminHost, nodes] = await Promise.all([
      isAdminHostAvailable(),
      getPublicNodesConfig(),
    ]);
    sendJson(res, 200, {
      ok: true,
      isAdminHost,
      nodes,
      nodeLatencyRefreshMs: CONFIG.nodeLatencyRefreshMs,
      authenticated: Boolean(activeSsh),
      activeNodeId: session?.activeNodeId || null,
      authenticatedNodes,
      vps: activeSsh
        ? { host: activeSsh.host, port: activeSsh.port, username: activeSsh.username, authType: activeSsh.authType }
        : CONFIG.defaultVps,
    });
    return;
  }

  // Admin-host-only: Generate per-user dynamic Clash subscription YAML (real-time password check)
  if (req.method === 'POST' && pathname === '/api/subscription/generate') {
    try {
      const body = await readJsonBody(req);
      const data = await generateSubscriptionFile({
        adminPassword: body.password,
        remark: body.remark,
      });
      sendJson(res, 200, { ok: true, data });
    } catch (err) {
      const msg = String(err?.message || err);
      const code = /仅管理员本机/.test(msg) ? 403 : /密码错误/.test(msg) ? 401 : 400;
      sendJson(res, code, { ok: false, error: msg });
    }
    return;
  }

  // Usage Analysis: collects active traffic users across authenticated nodes + local cache
  if (req.method === 'GET' && pathname === '/api/usage') {
    try {
      const isAdminHost = await isAdminHostAvailable();
      if (!isAdminHost) {
        sendJson(res, 403, { ok: false, error: '仅管理员本机支持查看使用情况分析' });
        return;
      }
      const session = getSession(req);
      const data = await syncAndCollectUsage(session);
      sendJson(res, 200, { ok: true, data });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err?.message || '获取使用情况失败' });
    }
    return;
  }

  // Usage Analysis: rename member display remark (local only, does not affect any subscription)
  if (req.method === 'POST' && pathname === '/api/usage/rename') {
    try {
      const isAdminHost = await isAdminHostAvailable();
      if (!isAdminHost) {
        sendJson(res, 403, { ok: false, error: '仅管理员本机支持修改成员备注' });
        return;
      }
      const body = await readJsonBody(req);
      const data = await renameMemberAlias(body.userId, body.displayName);
      sendJson(res, 200, { ok: true, data });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err?.message || '修改成员名称失败' });
    }
    return;
  }

  // Public local-only ICMP latency probe for Node Selector page (safe, never hits SSH port 22)
  if (req.method === 'GET' && pathname === '/api/nodes/latency') {
    const data = await probeAllNodesLatency();
    sendJson(res, 200, { ok: true, data });
    return;
  }

  // Switch active authenticated node without re-entering password
  if (req.method === 'POST' && pathname === '/api/session/select') {
    const body = await readJsonBody(req);
    const nodeId = String(body.nodeId || '').trim();
    const session = getSession(req);
    if (session && nodeId && session.nodes.has(nodeId)) {
      session.activeNodeId = nodeId;
      const ssh = session.nodes.get(nodeId);
      sendJson(res, 200, {
        ok: true,
        authenticated: true,
        nodeId,
        vps: { host: ssh.host, port: ssh.port, username: ssh.username, authType: ssh.authType },
      });
      return;
    }
    sendJson(res, 200, { ok: true, authenticated: false, nodeId });
    return;
  }

  // Login endpoint (supports multi-node sessions per browser)
  if (req.method === 'POST' && pathname === '/api/login') {
    if (!checkRateLimit()) {
      sendJson(res, 429, { ok: false, error: '密码尝试过于频繁，请稍等 1 分钟后再试。' });
      return;
    }

    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
      return;
    }

    const reqNodeId = String(body.nodeId || '').trim();
    const matchedNode = CONFIG.nodes.find((n) => n.id === reqNodeId) || null;
    const host = String(body.host || matchedNode?.host || CONFIG.defaultVps.host).trim();
    const port = Number(body.port || matchedNode?.port || CONFIG.defaultVps.port);
    const username = String(body.username || matchedNode?.username || CONFIG.defaultVps.username).trim();
    const authType = String(body.authType || matchedNode?.authType || 'password').trim() === 'key' ? 'key' : 'password';
    const password = String(body.password || '');
    const privateKeyPath = String(body.privateKeyPath || (authType === 'key' ? matchedNode?.defaultKeyPath || '' : '')).trim();
    const passphrase = String(body.passphrase || '');
    const nodeId =
      reqNodeId ||
      CONFIG.nodes.find((n) => n.host === host && n.port === port)?.id ||
      `custom:${host}:${port}`;

    if (!host || !username) {
      sendJson(res, 400, { ok: false, error: '请填写完整的服务器地址和用户名' });
      return;
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      sendJson(res, 400, { ok: false, error: 'SSH 端口无效' });
      return;
    }

    let privateKey = '';
    if (authType === 'key') {
      try {
        privateKey = await readLocalPrivateKeyFile(privateKeyPath);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message });
        return;
      }
    } else if (!password) {
      sendJson(res, 400, { ok: false, error: '请输入 SSH 密码' });
      return;
    }

    const ssh = new SshSessionClient({
      host,
      port,
      username,
      password: authType === 'password' ? password : '',
      privateKey: authType === 'key' ? privateKey : '',
      passphrase: authType === 'key' ? passphrase : '',
    });
    try {
      const t0 = Date.now();
      await ssh.connect();
      await ssh.exec('echo ok', { timeoutMs: CONFIG.loginProbeTimeoutMs, retryOnDrop: false });
      const latencyMs = Date.now() - t0;

      const cookies = parseCookies(req.headers.cookie || '');
      let sid = cookies[CONFIG.sessionCookieName];
      let session = sid ? sessions.get(sid) : null;
      if (!session) {
        sid = crypto.randomBytes(32).toString('hex');
        session = {
          sid,
          nodes: new Map(),
          activeNodeId: nodeId,
          createdAt: Date.now(),
          lastActiveAt: Date.now(),
        };
        sessions.set(sid, session);
      } else {
        const oldSsh = session.nodes.get(nodeId);
        if (oldSsh) oldSsh.disconnect(true);
        session.lastActiveAt = Date.now();
      }

      session.nodes.set(nodeId, ssh);
      session.activeNodeId = nodeId;

      const cookie = `${CONFIG.sessionCookieName}=${sid}; HttpOnly; SameSite=Strict; Path=/`;
      sendJson(
        res,
        200,
        {
          ok: true,
          nodeId,
          authenticatedNodes: Array.from(session.nodes.keys()),
          vps: { host, port, username, authType },
          latencyMs,
          hostFingerprint: ssh.hostFingerprint,
        },
        { 'Set-Cookie': cookie }
      );
    } catch (err) {
      ssh.disconnect(true);
      recordLoginFailure();
      sendJson(res, 401, { ok: false, error: formatSshError(err) });
    }
    return;
  }

  // Logout endpoint (disconnects current node or entire session)
  if (req.method === 'POST' && pathname === '/api/logout') {
    let body = {};
    try {
      body = await readJsonBody(req);
    } catch {
      body = {};
    }
    const cookies = parseCookies(req.headers.cookie || '');
    const sid = cookies[CONFIG.sessionCookieName];
    const targetNodeId = body.all ? '' : String(body.nodeId || '').trim();
    const sessionCleared = sid ? destroyNodeFromSession(sid, targetNodeId) : true;
    const remaining = sid && sessions.has(sid) ? Array.from(sessions.get(sid).nodes.keys()) : [];

    const headers = sessionCleared
      ? { 'Set-Cookie': `${CONFIG.sessionCookieName}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0` }
      : {};
    sendJson(res, 200, { ok: true, authenticatedNodes: remaining }, headers);
    return;
  }

  // All remaining routes require an authenticated SSH session
  const session = getSession(req);
  const activeSsh = getActiveSsh(session, req);
  if (!session || !activeSsh) {
    sendJson(res, 401, { ok: false, error: '未登录或会话已过期，请重新输入密码连接。' });
    return;
  }

  try {
    if (req.method === 'GET' && pathname === '/api/overview') {
      const data = await collectOverview(activeSsh);
      sendJson(res, 200, { ok: true, data });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/diagnostics/network') {
      const data = await runNetworkDiagnostics(activeSsh);
      sendJson(res, 200, { ok: true, data });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/service/action') {
      const body = await readJsonBody(req);
      const data = await runServiceAction(activeSsh, body.service, body.action);
      sendJson(res, 200, { ok: true, data });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/logs') {
      const source = searchParams.get('source') || 'system';
      const lines = searchParams.get('lines') || '80';
      const data = await fetchLogs(activeSsh, source, lines);
      sendJson(res, 200, { ok: true, data });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/firewall/port') {
      const body = await readJsonBody(req);
      const data = await toggleUfwPort(activeSsh, String(body.port || ''), Boolean(body.enable));
      sendJson(res, 200, { ok: true, data });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/presets') {
      const data = await loadUserData();
      sendJson(res, 200, { ok: true, data });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/presets') {
      const body = await readJsonBody(req);
      const label = String(body.label || '').trim();
      const command = String(body.command || '').trim();
      if (!label || !command) {
        sendJson(res, 400, { ok: false, error: '请输入按钮名称和要执行的命令' });
        return;
      }
      if (label.length > 24) {
        sendJson(res, 400, { ok: false, error: '按钮名称最多 24 个字符' });
        return;
      }
      if (command.length > 1000) {
        sendJson(res, 400, { ok: false, error: '命令长度不能超过 1000 字符' });
        return;
      }
      const data = await loadUserData();
      if (data.presets.length >= 30) {
        sendJson(res, 400, { ok: false, error: '最多保存 30 个快捷命令按钮' });
        return;
      }
      const item = { id: `preset_${crypto.randomBytes(6).toString('hex')}`, label, command };
      data.presets.push(item);
      await saveUserData(data);
      sendJson(res, 200, { ok: true, data });
      return;
    }

    if (req.method === 'DELETE' && pathname === '/api/presets') {
      const body = await readJsonBody(req);
      const id = String(body.id || '').trim();
      if (!id) {
        sendJson(res, 400, { ok: false, error: '缺少预设 ID' });
        return;
      }
      const data = await loadUserData();
      data.presets = data.presets.filter((p) => p.id !== id);
      await saveUserData(data);
      sendJson(res, 200, { ok: true, data });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/local/fs') {
      try {
        const reqPath = searchParams.get('path') || '';
        const data = await listLocalDir(reqPath);
        sendJson(res, 200, { ok: true, data });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: `读取本地目录失败：${err?.message || err}` });
      }
      return;
    }

    if (req.method === 'GET' && pathname === '/api/remote/fs') {
      try {
        const reqPath = searchParams.get('path') || '.';
        const data = await activeSsh.listRemoteDir(reqPath);
        sendJson(res, 200, { ok: true, data });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: `读取 VPS 目录失败：${err?.message || err}` });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/sftp/upload') {
      const body = await readJsonBody(req);
      const localPath = String(body.localPath || '').trim();
      const remoteDir = String(body.remoteDir || '').trim();
      const customName = String(body.remoteFilename || '').trim();

      if (!localPath) {
        sendJson(res, 400, { ok: false, error: '请先在左侧选择要上传的本地文件' });
        return;
      }
      if (!remoteDir || !remoteDir.startsWith('/')) {
        sendJson(res, 400, { ok: false, error: '请先在右侧选择有效的 VPS 目标目录（以 / 开头）' });
        return;
      }

      const fileName = customName || path.basename(localPath);
      if (!fileName || fileName === '.' || fileName === '..' || fileName.includes('/') || fileName.includes('\\')) {
        sendJson(res, 400, { ok: false, error: '目标文件名不合法' });
        return;
      }

      try {
        const remotePath = path.posix.join(remoteDir, fileName);
        const data = await activeSsh.uploadLocalFile(localPath, remotePath);
        sendJson(res, 200, { ok: true, data });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: `文件上传失败：${err?.message || err}` });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/command') {
      const body = await readJsonBody(req);
      const data = await runCommand(activeSsh, body.command);
      const history = await recordCommandHistory(data.command);
      sendJson(res, 200, { ok: true, data: { ...data, history } });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/system/reboot') {
      const body = await readJsonBody(req);
      if (body.confirm !== true) {
        sendJson(res, 400, { ok: false, error: '需要明确确认才能重启服务器' });
        return;
      }
      await activeSsh.exec(`nohup sh -c 'sleep 2 && ([ "$(id -u)" -eq 0 ] && reboot || sudo -n reboot)' >/dev/null 2>&1 &`, { timeoutMs: 6000 });
      const nodeClearedAll = destroyNodeFromSession(session.sid, session.activeNodeId);
      const headers = nodeClearedAll
        ? { 'Set-Cookie': `${CONFIG.sessionCookieName}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0` }
        : {};
      sendJson(
        res,
        200,
        { ok: true, message: '重启指令已下发，服务器将在约 2 秒后重启，请等待 30~60 秒后重新登录。' },
        headers
      );
      return;
    }

    sendJson(res, 404, { ok: false, error: '未知接口路径' });
  } catch (err) {
    sendJson(res, 500, { ok: false, error: formatSshError(err) });
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const parsedUrl = new URL(req.url, `http://${CONFIG.listenHost}:${CONFIG.listenPort}`);
    if (parsedUrl.pathname.startsWith('/api/')) {
      await handleApi(req, res, parsedUrl);
      return;
    }
    await serveStatic(res, parsedUrl.pathname);
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err.message || '服务器内部错误' });
  }
});

// Sweep expired sessions every 5 minutes
const sweepInterval = setInterval(() => {
  const now = Date.now();
  for (const [sid, session] of sessions.entries()) {
    if (now - session.lastActiveAt > CONFIG.sessionIdleTtlMs) {
      disconnectAllNodes(session);
      sessions.delete(sid);
    }
  }
}, 5 * 60 * 1000);
sweepInterval.unref();

const LOG_FILE = path.join(__dirname, 'panel.log');

async function appendLog(line) {
  const entry = `[${new Date().toISOString()}] ${line}\n`;
  try {
    const stat = await fs.stat(LOG_FILE).catch(() => null);
    if (stat && stat.size > 200 * 1024) {
      await fs.writeFile(LOG_FILE, entry, 'utf8');
    } else {
      await fs.appendFile(LOG_FILE, entry, 'utf8');
    }
  } catch {
    // ignore log write failures
  }
}

server.on('error', async (err) => {
  if (err && err.code === 'EADDRINUSE') {
    const msg = `Port ${CONFIG.listenHost}:${CONFIG.listenPort} is already in use; exiting duplicate instance.`;
    console.log(`[VPS Control Panel] ${msg}`);
    await appendLog(msg);
    process.exit(0);
  }
  const msg = `Server error: ${err?.message || err}`;
  console.error(`[VPS Control Panel] ${msg}`);
  await appendLog(msg);
  process.exit(1);
});

server.listen(CONFIG.listenPort, CONFIG.listenHost, async () => {
  const msg = `Running locally at http://${CONFIG.listenHost}:${CONFIG.listenPort} (target ${CONFIG.defaultVps.username}@${CONFIG.defaultVps.host}:${CONFIG.defaultVps.port})`;
  console.log(`[VPS Control Panel] ${msg}`);
  await appendLog(msg);
});

function shutdown() {
  clearInterval(sweepInterval);
  for (const sid of Array.from(sessions.keys())) {
    destroySession(sid);
  }
  appendLog('Shutting down server.').finally(() => {
    server.close(() => process.exit(0));
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

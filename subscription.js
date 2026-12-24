import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { CONFIG } from './config.js';
import { SshSessionClient } from './ssh-manager.js';

export const ADMIN_DATA_DIR = 'E:\\VPS资料';
const ADMIN_SECRET_FILE = path.join(ADMIN_DATA_DIR, 'admin-secret.json');
const MEMBERS_META_FILE = path.join(ADMIN_DATA_DIR, 'members-meta.json');

// 保留原分流次序，所有代理规则和境外 DNS 共用节点选择。
const FIXED_CLASH_RULES = `rules:
  # 1. VPS 自身与本机/局域网/校园内网强制直连（避免回环死循环或无法访问本机面板/校园网认证）
{ownIpRules}
  - IP-CIDR,127.0.0.0/8,DIRECT,no-resolve
  - IP-CIDR,10.0.0.0/8,DIRECT,no-resolve
  - IP-CIDR,172.16.0.0/12,DIRECT,no-resolve
  - IP-CIDR,192.168.0.0/16,DIRECT,no-resolve
  - IP-CIDR,169.254.0.0/16,DIRECT,no-resolve
  - IP-CIDR,224.0.0.0/4,DIRECT,no-resolve
  - DOMAIN-SUFFIX,local,DIRECT
  - DOMAIN-SUFFIX,lan,DIRECT
  - DOMAIN-SUFFIX,edu.cn,DIRECT

  # 2. Edge 浏览器强制走校园网直连
  - PROCESS-NAME,msedge.exe,DIRECT

  # 3. Chrome 浏览器、反重力（Antigravity）、Codex 进程强制走「节点选择」
  - PROCESS-NAME,chrome.exe,节点选择
  - PROCESS-NAME,Antigravity.exe,节点选择
  - PROCESS-NAME,language_server.exe,节点选择
  - PROCESS-NAME,codex.exe,节点选择
  - PROCESS-NAME,ChatGPT.exe,节点选择
  - PROCESS-NAME,codex-code-mode-host.exe,节点选择
  - PROCESS-NAME,codex-computer-use-swift.exe,节点选择

  # 4. AI / Google / YouTube / Grok / 反重力核心域名走「节点选择」（覆盖终端 CLI 与辅助进程）
  - DOMAIN-SUFFIX,openai.com,节点选择
  - DOMAIN-SUFFIX,chatgpt.com,节点选择
  - DOMAIN-SUFFIX,oaistatic.com,节点选择
  - DOMAIN-SUFFIX,oaiusercontent.com,节点选择
  - DOMAIN-SUFFIX,anthropic.com,节点选择
  - DOMAIN-SUFFIX,claude.ai,节点选择
  - DOMAIN-SUFFIX,claude.com,节点选择
  - DOMAIN-SUFFIX,clau.de,节点选择
  - DOMAIN-SUFFIX,google.com,节点选择
  - DOMAIN-SUFFIX,googleapis.com,节点选择
  - DOMAIN-SUFFIX,googleusercontent.com,节点选择
  - DOMAIN-SUFFIX,gstatic.com,节点选择
  - DOMAIN-SUFFIX,googlevideo.com,节点选择
  - DOMAIN-SUFFIX,youtube.com,节点选择
  - DOMAIN-SUFFIX,youtu.be,节点选择
  - DOMAIN-SUFFIX,ytimg.com,节点选择
  - DOMAIN-SUFFIX,ggpht.com,节点选择
  - DOMAIN-SUFFIX,deepmind.google,节点选择
  - DOMAIN-SUFFIX,antigravity.google,节点选择
  - DOMAIN-SUFFIX,gvt1.com,节点选择
  - DOMAIN-SUFFIX,gvt2.com,节点选择
  - DOMAIN-SUFFIX,x.ai,节点选择
  - DOMAIN-SUFFIX,grok.com,节点选择
  - DOMAIN-SUFFIX,x.com,节点选择
  - DOMAIN-SUFFIX,twitter.com,节点选择
  - DOMAIN-SUFFIX,twimg.com,节点选择
  - DOMAIN-SUFFIX,github.com,节点选择
  - DOMAIN-SUFFIX,githubusercontent.com,节点选择
  - DOMAIN-SUFFIX,githubassets.com,节点选择
  - DOMAIN-SUFFIX,huggingface.co,节点选择

  # 5. 国内常用平台与离线国内规则直连校园网（B站 / 抖音 / DeepSeek / CN）
  - DOMAIN-SUFFIX,bilibili.com,DIRECT
  - DOMAIN-SUFFIX,bilivideo.com,DIRECT
  - DOMAIN-SUFFIX,bilivideo.cn,DIRECT
  - DOMAIN-SUFFIX,hdslb.com,DIRECT
  - DOMAIN-SUFFIX,b23.tv,DIRECT
  - DOMAIN-SUFFIX,douyin.com,DIRECT
  - DOMAIN-SUFFIX,douyinvod.com,DIRECT
  - DOMAIN-SUFFIX,douyinpic.com,DIRECT
  - DOMAIN-SUFFIX,douyinstatic.com,DIRECT
  - DOMAIN-SUFFIX,iesdouyin.com,DIRECT
  - DOMAIN-SUFFIX,bytedance.com,DIRECT
  - DOMAIN-SUFFIX,byteimg.com,DIRECT
  - DOMAIN-SUFFIX,snssdk.com,DIRECT
  - DOMAIN-SUFFIX,deepseek.com,DIRECT
  - GEOSITE,cn,DIRECT
  - GEOIP,CN,DIRECT

  # 6. 其余未命中流量兜底走「节点选择」
  - MATCH,节点选择`;

export async function isAdminHostAvailable() {
  try {
    const st = await fs.stat(ADMIN_SECRET_FILE);
    return st.isFile();
  } catch {
    return false;
  }
}

export async function readAdminSecret() {
  const raw = await fs.readFile(ADMIN_SECRET_FILE, 'utf8');
  return JSON.parse(raw);
}

export async function verifyAdminPassword(inputPassword) {
  let secret;
  try {
    secret = await readAdminSecret();
  } catch {
    throw new Error('仅管理员本机支持此操作（未检测到本地管理员密钥文件）');
  }

  const expected = String(secret.adminPassword || '');
  const actual = String(inputPassword || '');
  if (!expected || !actual) {
    throw new Error('管理员密码错误');
  }
  const a = Buffer.from(actual, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new Error('管理员密码错误');
  }
  return secret;
}

export async function loadMembersMeta() {
  try {
    const raw = await fs.readFile(MEMBERS_META_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      aliases: parsed.aliases && typeof parsed.aliases === 'object' ? parsed.aliases : { admin: 'Admin' },
      usageCache: parsed.usageCache && typeof parsed.usageCache === 'object' ? parsed.usageCache : {},
    };
  } catch {
    return {
      aliases: { admin: 'Admin' },
      usageCache: {},
    };
  }
}

export async function saveMembersMeta(meta) {
  await fs.mkdir(ADMIN_DATA_DIR, { recursive: true });
  await fs.writeFile(MEMBERS_META_FILE, JSON.stringify(meta, null, 2), 'utf8');
}

export function signHy2Token(masterSecret, userId) {
  const sig = crypto
    .createHmac('sha256', String(masterSecret))
    .update(String(userId))
    .digest('hex')
    .slice(0, 24);
  return `${userId}.${sig}`;
}

function sanitizeFilename(remark) {
  const cleaned = String(remark || '')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\.+$/g, '')
    .trim();
  return cleaned || `sub_${Date.now()}`;
}

export function buildOptimizedClashYaml({ token, remark, nodes = CONFIG.nodes, reality = null }) {
  // 订阅独立于面板上的 SSH 节点。将来面板也添加悉尼时，按地址去重。
  const configured = Array.isArray(nodes) && nodes.length ? nodes : CONFIG.nodes;
  const activeNodes = configured.map((node) => node.id === 'us-1'
    ? { hy2Name: '美国 Hy2(only UDP)', hy2Ports: '20000-40000', ...node }
    : { ...node });
  if (reality?.server) {
    let au = activeNodes.find((n) => n.host === reality.server);
    if (!au) {
      au = { host: reality.server, region: 'AU' };
      activeNodes.push(au);
    }
    au.hy2Name = '悉尼 Hy2 (UDP)';
  }

  const excludeIps = activeNodes
    .map((n) => `    - ${n.host}/32`)
    .join('\n');

  const sydney = activeNodes.find((n) => n.host === reality?.server);
  const withReality = Boolean(sydney && reality && /^admin\./.test(token));
  const region = '悉尼 Reality + Hy2';
  const vlessName = '悉尼 Reality (TCP)';
  const nameOf = (n) => n.hy2Name || `myVPS-${n.region || n.id}-Hy2`;
  const blocks = [];
  const picks = [];
  const regions = [];
  if (withReality) {
    if (reality.server !== sydney.host || reality.port !== 443 ||
        !/^[a-f\d-]{36}$/i.test(reality.uuid) || !/^[a-z\d.-]+$/i.test(reality.sni) ||
        !/^[\w-]{43}$/.test(reality.pbk) || !/^[a-f\d]{16}$/i.test(reality.sid)) {
      throw new Error('悉尼 Reality 参数无效，保留原有订阅');
    }
    blocks.push(`  - name: "${vlessName}"
    type: vless
    server: ${sydney.host}
    port: 443
    uuid: "${reality.uuid}"
    network: tcp
    tls: true
    udp: true
    flow: xtls-rprx-vision
    servername: ${reality.sni}
    client-fingerprint: chrome
    packet-encoding: xudp
    reality-opts:
      support-x25519mlkem768: true
      public-key: "${reality.pbk}"
      short-id: "${reality.sid}"`);
    regions.push(`  - name: "${region}"
    type: select
    proxies:
      - "${vlessName}"
      - "${nameOf(sydney)}"`);
  }
  const orderedNodes = withReality ? [sydney, ...activeNodes.filter((n) => n !== sydney)] : activeNodes;
  for (const node of orderedNodes) {
    picks.push(withReality && node === sydney ? region : nameOf(node));
    blocks.push([
      `  - name: "${nameOf(node)}"`,
      '    type: hysteria2',
      `    server: ${node.host}`,
      `    port: ${Number(node.hy2Port) || 443}`,
      ...(node.hy2Ports ? [`    ports: ${node.hy2Ports}`, '    hop-interval: 30'] : []),
      `    password: "${token}"`,
      '    udp: true',
      '    skip-cert-verify: false',
      ...(node === sydney ? ['    alpn: [h3]'] : ['    alpn:', '      - h3']),
    ].join('\n'));
  }
  const proxyBlocks = blocks.join('\n');
  const groupProxyNames = picks.map((name) => `      - "${name}"`).join('\n');
  const regionSelectors = regions.length ? '\n' + regions.join('\n') : '';
  const ownIpRules = activeNodes.map((n) => `  - IP-CIDR,${n.host}/32,DIRECT,no-resolve`).join('\n');
  const rules = FIXED_CLASH_RULES.replace('{ownIpRules}', ownIpRules);
  const headerComment = [
    `# Clash Verge Rev（Mihomo）个人专属分流订阅 · 备注：${remark.replace(/[\r\n]/g, ' ')}`,
    withReality ? '# 在「节点选择」选地区，再在「悉尼 Reality + Hy2」手动切换协议。' : '# 自有 VPS Hysteria 2 节点与直连规则',
  ].join('\n');

  return `${headerComment}

mixed-port: 7900
allow-lan: false
mode: rule
log-level: warning
ipv6: false
find-process-mode: strict
unified-delay: true
tcp-concurrent: true
keep-alive-interval: 30
geodata-mode: true
geo-auto-update: false

sniffer:
  enable: true
  force-dns-mapping: true
  parse-pure-ip: true
  override-destination: false
  sniff:
    HTTP:
      ports: [80, 8080-8880]
      override-destination: true
    TLS:
      ports: [443, 8443]
    QUIC:
      ports: [443, 8443]
  skip-domain:
    - "Mijia Cloud"
    - "+.push.apple.com"

tun:
  enable: true
  stack: mixed
  auto-route: true
  auto-detect-interface: true
  strict-route: true
  endpoint-independent-nat: true
  route-exclude-address:
${excludeIps}
  dns-hijack:
    - any:53
    - tcp://any:53

dns:
  enable: true
  listen: 127.0.0.1:1053
  ipv6: false
  cache-algorithm: arc
  enhanced-mode: fake-ip
  fake-ip-range: 198.18.0.1/16
  respect-rules: true
  default-nameserver:
    - 223.5.5.5
    - 119.29.29.29
    - system
  proxy-server-nameserver:
    - https://223.5.5.5/dns-query#DIRECT
    - https://1.12.12.12/dns-query#DIRECT
    - system
  direct-nameserver:
    - https://223.5.5.5/dns-query#DIRECT
    - https://1.12.12.12/dns-query#DIRECT
    - system
  nameserver:
    - https://1.1.1.1/dns-query#节点选择
    - https://8.8.8.8/dns-query#节点选择
  nameserver-policy:
    "+.edu.cn":
      - system
      - 223.5.5.5#DIRECT
    "geosite:cn,private":
      - https://223.5.5.5/dns-query#DIRECT
      - https://1.12.12.12/dns-query#DIRECT
    "+.deepseek.com":
      - https://223.5.5.5/dns-query#DIRECT
      - https://1.12.12.12/dns-query#DIRECT
    "+.bilibili.com":
      - https://223.5.5.5/dns-query#DIRECT
      - https://1.12.12.12/dns-query#DIRECT
    "+.douyin.com":
      - https://223.5.5.5/dns-query#DIRECT
      - https://1.12.12.12/dns-query#DIRECT
  fake-ip-filter:
    - "*.lan"
    - "*.local"
    - "+.edu.cn"
    - "localhost.ptlogin2.qq.com"
    - "time.*.com"
    - "ntp.*.com"
    - "+.msftconnecttest.com"
    - "+.msftncsi.com"
    - "+.stun.*.*"
    - "+.stun.*.*.*"

proxies:
${proxyBlocks}

proxy-groups:
  - name: "节点选择"
    type: select
    proxies:
${groupProxyNames}
      - "DIRECT"${regionSelectors}

${rules}
`;
}

export async function generateSubscriptionFile({ adminPassword, remark }) {
  const secret = await verifyAdminPassword(adminPassword);
  const cleanRemark = String(remark || '').trim();
  if (!cleanRemark) {
    throw new Error('请输入使用者备注');
  }
  if (cleanRemark.length > 40) {
    throw new Error('备注长度不能超过 40 个字符');
  }

  const isAdminUser = cleanRemark.toLowerCase() === 'admin';
  const userId = isAdminUser ? 'admin' : `u_${crypto.randomBytes(4).toString('hex')}`;
  const token = signHy2Token(secret.hy2MasterSecret, userId);

  const meta = await loadMembersMeta();
  // 仅保存备注映射，不写入 usageCache：只有真正产生流量后才会出现在「使用情况分析」列表中
  meta.aliases[userId] = cleanRemark;
  await saveMembersMeta(meta);

  // 悉尼连接参数仅从管理员本机读取。其他成员只能获取节点地址和自己的 Hy2 凭据。
  const clientPath = path.join(ADMIN_DATA_DIR, 'Sydney', 'reality-client.json');
  let reality = null;
  try {
    const client = JSON.parse(await fs.readFile(clientPath, 'utf8'));
    if (!client?.server || !/^([0-9]{1,3}\.){3}[0-9]{1,3}$/.test(client.server)) {
      throw new Error('悉尼订阅地址无效，保留原有配置');
    }
    reality = isAdminUser ? client : { server: client.server };
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    if (isAdminUser) {
      const current = await fs.readFile(path.join(ADMIN_DATA_DIR, 'Admin.yaml'), 'utf8')
        .catch((e) => { if (e.code !== 'ENOENT') throw e; return ''; });
      if (current.includes('reality-opts:')) throw new Error('未找到悉尼连接参数，已保留原有 Admin.yaml');
    }
  }
  const yamlContent = buildOptimizedClashYaml({ token, remark: cleanRemark, nodes: CONFIG.nodes, reality });
  const safeBase = sanitizeFilename(cleanRemark);
  if (!isAdminUser && safeBase.toLowerCase() === 'admin') throw new Error('请更换备注');
  const fileName = isAdminUser ? 'Admin.yaml' : `${safeBase}.yaml`;
  const savedPath = path.join(ADMIN_DATA_DIR, fileName);

  await fs.mkdir(ADMIN_DATA_DIR, { recursive: true });
  await fs.writeFile(savedPath, yamlContent, 'utf8');

  return {
    userId,
    remark: cleanRemark,
    fileName,
    savedPath,
    yamlContent,
  };
}

export async function renameMemberAlias(userId, displayName) {
  const id = String(userId || '').trim();
  const name = String(displayName || '').trim();
  if (!id) throw new Error('缺少成员标识');
  if (!name) throw new Error('成员名称不能为空');
  if (name.length > 40) throw new Error('成员名称不能超过 40 个字符');

  const meta = await loadMembersMeta();
  meta.aliases[id] = name;
  await saveMembersMeta(meta);
  return { userId: id, displayName: name };
}

const REMOTE_USAGE_READ_SCRIPT = `
SUDO=""
if [ "$(id -u)" -ne 0 ] && sudo -n true 2>/dev/null; then
  SUDO="sudo -n"
fi
echo "===HY2_USAGE==="
$SUDO cat /var/lib/hy2-auth/usage.json 2>/dev/null || cat /var/lib/hy2-auth/usage.json 2>/dev/null || echo "{}"
echo ""
echo "===REALITY_ACTIVE==="
if systemctl is-active --quiet xray.service 2>/dev/null; then
  $SUDO ss -Htn state established '( sport = :443 )' 2>/dev/null | wc -l
else
  echo "0"
fi
`;

function parseUsageReadOutput(raw = '') {
  const hy2Match = raw.match(/===HY2_USAGE===\r?\n([\s\S]*?)===REALITY_ACTIVE===/);
  const realityMatch = raw.match(/===REALITY_ACTIVE===\r?\n(\d+)/);
  const hy2Text = (hy2Match ? hy2Match[1] : raw).trim() || '{}';
  let parsed = {};
  try {
    parsed = JSON.parse(hy2Text);
  } catch {
    parsed = {};
  }
  const users = parsed.users && typeof parsed.users === 'object' ? parsed.users : parsed;
  const realityActiveCount = realityMatch ? Number(realityMatch[1]) || 0 : 0;
  return { users, realityActiveCount };
}

async function openTempKeySshForNode(node) {
  if (!node || node.authType !== 'key' || !node.defaultKeyPath) return null;
  try {
    const privateKey = await fs.readFile(node.defaultKeyPath, 'utf8');
    if (!privateKey.includes('PRIVATE KEY')) return null;
    const ssh = new SshSessionClient({
      host: node.host,
      port: node.port,
      username: node.username,
      privateKey,
    });
    await ssh.connect();
    return ssh;
  } catch {
    return null;
  }
}

export async function syncAndCollectUsage(session) {
  const meta = await loadMembersMeta();
  const syncedNodeIds = [];
  const unsyncedNodes = [];

  for (const node of CONFIG.nodes) {
    let ssh = session?.nodes?.get(node.id) || null;
    let tempSsh = null;
    if (!ssh) {
      tempSsh = await openTempKeySshForNode(node);
      ssh = tempSsh;
    }
    if (!ssh) {
      unsyncedNodes.push({ id: node.id, name: node.name });
      continue;
    }

    try {
      const res = await ssh.exec(`bash -c '${REMOTE_USAGE_READ_SCRIPT.replace(/'/g, `'\\''`)}'`, {
        timeoutMs: 10000,
      });
      const { users, realityActiveCount } = parseUsageReadOutput(res.stdout || '');

      for (const [uid, rec] of Object.entries(users || {})) {
        if (!rec || !rec.lastTrafficAt) continue;
        const ts = Date.parse(rec.lastTrafficAt);
        if (!Number.isFinite(ts)) continue;

        const existing = meta.usageCache[uid];
        const existingTs = existing?.lastTrafficAt ? Date.parse(existing.lastTrafficAt) : 0;
        if (!existing || ts >= existingTs) {
          meta.usageCache[uid] = {
            userId: uid,
            lastNodeId: node.id,
            lastNodeName: node.name,
            lastTrafficAt: new Date(ts).toISOString(),
          };
        }
      }

      // 悉尼 Reality 目前仅授权给 Admin：只读探测到活跃 TCP 443 连接时，同步更新 Admin 的最近连通记录
      if (realityActiveCount > 0) {
        const nowTs = Date.now();
        const existing = meta.usageCache.admin;
        const existingTs = existing?.lastTrafficAt ? Date.parse(existing.lastTrafficAt) : 0;
        if (!existing || nowTs >= existingTs) {
          meta.usageCache.admin = {
            userId: 'admin',
            lastNodeId: node.id,
            lastNodeName: node.name,
            lastTrafficAt: new Date(nowTs).toISOString(),
          };
        }
      }

      syncedNodeIds.push(node.id);
    } catch {
      unsyncedNodes.push({ id: node.id, name: node.name });
    } finally {
      if (tempSsh) {
        tempSsh.disconnect(true);
      }
    }
  }

  if (syncedNodeIds.length > 0) {
    await saveMembersMeta(meta).catch(() => {});
  }

  const members = Object.values(meta.usageCache)
    .filter((item) => item && item.userId && item.lastTrafficAt)
    .map((item) => ({
      userId: item.userId,
      displayName: meta.aliases[item.userId] || (item.userId === 'admin' ? 'Admin' : item.userId),
      lastNodeId: item.lastNodeId,
      lastNodeName: item.lastNodeName || item.lastNodeId,
      lastTrafficAt: item.lastTrafficAt,
    }))
    .sort((a, b) => Date.parse(b.lastTrafficAt) - Date.parse(a.lastTrafficAt));

  return {
    members,
    syncedNodeIds,
    unsyncedNodes,
    checkedAt: new Date().toISOString(),
  };
}

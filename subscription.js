import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { CONFIG } from './config.js';

export const ADMIN_DATA_DIR = 'E:\\VPS资料';
const ADMIN_SECRET_FILE = path.join(ADMIN_DATA_DIR, 'admin-secret.json');
const MEMBERS_META_FILE = path.join(ADMIN_DATA_DIR, 'members-meta.json');

// 严格保留用户原始分流规则（一字未动）
const FIXED_CLASH_RULES = `rules:
  # 1. VPS 自身与本机/局域网/校园内网强制直连（避免回环死循环或无法访问本机面板/校园网认证）
  - IP-CIDR,192.255.232.253/32,DIRECT,no-resolve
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

  # 3. Chrome 浏览器、反重力（Antigravity）、Codex 进程强制走美国 VPS
  - PROCESS-NAME,chrome.exe,VPS-US
  - PROCESS-NAME,Antigravity.exe,VPS-US
  - PROCESS-NAME,language_server.exe,VPS-US
  - PROCESS-NAME,codex.exe,VPS-US
  - PROCESS-NAME,ChatGPT.exe,VPS-US
  - PROCESS-NAME,codex-code-mode-host.exe,VPS-US
  - PROCESS-NAME,codex-computer-use-swift.exe,VPS-US

  # 4. AI / Google / YouTube / Grok / 反重力核心域名走美国 VPS（覆盖终端 CLI 与辅助进程）
  - DOMAIN-SUFFIX,openai.com,VPS-US
  - DOMAIN-SUFFIX,chatgpt.com,VPS-US
  - DOMAIN-SUFFIX,oaistatic.com,VPS-US
  - DOMAIN-SUFFIX,oaiusercontent.com,VPS-US
  - DOMAIN-SUFFIX,anthropic.com,VPS-US
  - DOMAIN-SUFFIX,claude.ai,VPS-US
  - DOMAIN-SUFFIX,claude.com,VPS-US
  - DOMAIN-SUFFIX,clau.de,VPS-US
  - DOMAIN-SUFFIX,google.com,VPS-US
  - DOMAIN-SUFFIX,googleapis.com,VPS-US
  - DOMAIN-SUFFIX,googleusercontent.com,VPS-US
  - DOMAIN-SUFFIX,gstatic.com,VPS-US
  - DOMAIN-SUFFIX,googlevideo.com,VPS-US
  - DOMAIN-SUFFIX,youtube.com,VPS-US
  - DOMAIN-SUFFIX,youtu.be,VPS-US
  - DOMAIN-SUFFIX,ytimg.com,VPS-US
  - DOMAIN-SUFFIX,ggpht.com,VPS-US
  - DOMAIN-SUFFIX,deepmind.google,VPS-US
  - DOMAIN-SUFFIX,antigravity.google,VPS-US
  - DOMAIN-SUFFIX,gvt1.com,VPS-US
  - DOMAIN-SUFFIX,gvt2.com,VPS-US
  - DOMAIN-SUFFIX,x.ai,VPS-US
  - DOMAIN-SUFFIX,grok.com,VPS-US
  - DOMAIN-SUFFIX,x.com,VPS-US
  - DOMAIN-SUFFIX,twitter.com,VPS-US
  - DOMAIN-SUFFIX,twimg.com,VPS-US
  - DOMAIN-SUFFIX,github.com,VPS-US
  - DOMAIN-SUFFIX,githubusercontent.com,VPS-US
  - DOMAIN-SUFFIX,githubassets.com,VPS-US
  - DOMAIN-SUFFIX,huggingface.co,VPS-US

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

  # 6. 其余未命中流量兜底走美国 VPS
  - MATCH,VPS-US`;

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

export function buildOptimizedClashYaml({ token, remark, nodes = CONFIG.nodes }) {
  const activeNodes = Array.isArray(nodes) && nodes.length > 0 ? nodes : CONFIG.nodes;

  const excludeIps = activeNodes
    .map((n) => `    - ${n.host}/32`)
    .join('\n');

  const proxyBlocks = activeNodes
    .map((n) => {
      const proxyName = n.hy2Name || (n.id === 'us-1' ? 'myVPS-NY-Hy2' : `myVPS-${n.region || n.id}-Hy2`);
      const hy2Port = Number(n.hy2Port) || 443;
      return [
        `  - name: "${proxyName}"`,
        `    type: hysteria2`,
        `    server: ${n.host}`,
        `    port: ${hy2Port}`,
        `    password: "${token}"`,
        `    udp: true`,
        `    skip-cert-verify: false`,
        `    alpn:`,
        `      - h3`,
      ].join('\n');
    })
    .join('\n');

  const groupProxyNames = activeNodes
    .map((n) => `      - "${n.hy2Name || (n.id === 'us-1' ? 'myVPS-NY-Hy2' : `myVPS-${n.region || n.id}-Hy2`)}"`)
    .join('\n');

  const headerComment = [
    `# Clash Verge Rev（Mihomo）个人专属分流订阅 · 备注：${remark}`,
    `# 自动生成，导入即用；仅包含自有 VPS Hysteria 2 节点与直连规则`,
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
    - https://1.1.1.1/dns-query#VPS-US
    - https://8.8.8.8/dns-query#VPS-US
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
  - name: "VPS-US"
    type: select
    proxies:
${groupProxyNames}
      - "DIRECT"

${FIXED_CLASH_RULES}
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

  const yamlContent = buildOptimizedClashYaml({ token, remark: cleanRemark, nodes: CONFIG.nodes });
  const safeBase = sanitizeFilename(cleanRemark);
  const fileName = `${safeBase}.yaml`;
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

export async function syncAndCollectUsage(session) {
  const meta = await loadMembersMeta();
  const syncedNodeIds = [];
  const unsyncedNodes = [];

  for (const node of CONFIG.nodes) {
    const ssh = session?.nodes?.get(node.id);
    if (!ssh) {
      unsyncedNodes.push({ id: node.id, name: node.name });
      continue;
    }

    try {
      const res = await ssh.exec('cat /var/lib/hy2-auth/usage.json 2>/dev/null || echo "{}"', {
        timeoutMs: 8000,
      });
      const parsed = JSON.parse((res.stdout || '{}').trim() || '{}');
      const users = parsed.users && typeof parsed.users === 'object' ? parsed.users : parsed;

      for (const [uid, rec] of Object.entries(users)) {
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
      syncedNodeIds.push(node.id);
    } catch {
      unsyncedNodes.push({ id: node.id, name: node.name });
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

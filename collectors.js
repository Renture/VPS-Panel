const SUDO_PREFIX = 'SUDO=""; if [ "$(id -u)" -ne 0 ] && sudo -n true 2>/dev/null; then SUDO="sudo -n"; fi';

const OVERVIEW_SCRIPT = `
set +e
${SUDO_PREFIX}
echo "===SEC:SYS==="
echo "HOSTNAME=$(hostname 2>/dev/null)"
OS_PRETTY=$(awk -F= '/^PRETTY_NAME=/{gsub(/"/,"",$2); print $2; exit}' /etc/os-release 2>/dev/null)
echo "OS=\${OS_PRETTY:-Linux}"
echo "KERNEL=$(uname -r 2>/dev/null)"
echo "ARCH=$(uname -m 2>/dev/null)"
echo "CORES=$(nproc 2>/dev/null || grep -c ^processor /proc/cpuinfo)"
echo "UPTIME_SEC=$(awk '{print int($1)}' /proc/uptime 2>/dev/null)"
echo "LOADAVG=$(awk '{print $1" "$2" "$3}' /proc/loadavg 2>/dev/null)"
TZ_VAL=$(timedatectl show -p Timezone --value 2>/dev/null)
[ -z "$TZ_VAL" ] && [ -f /etc/timezone ] && TZ_VAL=$(cat /etc/timezone 2>/dev/null)
[ -z "$TZ_VAL" ] && TZ_VAL=$(date +%Z 2>/dev/null)
echo "TIMEZONE=$TZ_VAL"
echo "NOW=$(date '+%Y-%m-%d %H:%M:%S %Z' 2>/dev/null)"

echo "===SEC:CPU_NET_START==="
head -n 1 /proc/stat
tail -n +3 /proc/net/dev 2>/dev/null
sleep 0.35
echo "===SEC:CPU_NET_END==="
head -n 1 /proc/stat
tail -n +3 /proc/net/dev 2>/dev/null

echo "===SEC:NET_EXTRA==="
echo "ACTIVE_CONNS=$(ss -H -tun state established 2>/dev/null | wc -l)"

echo "===SEC:MEM==="
grep -E '^(MemTotal|MemFree|MemAvailable|Buffers|Cached|SwapTotal|SwapFree):' /proc/meminfo 2>/dev/null

echo "===SEC:DISK==="
df -PB1 / 2>/dev/null | tail -n 1

echo "===SEC:SERVICES==="
HY2_BIN=$(command -v hysteria 2>/dev/null || true)
echo "HY2_BIN=$HY2_BIN"
XRAY_BIN=$(command -v xray 2>/dev/null || ([ -x /usr/local/bin/xray ] && echo "/usr/local/bin/xray") || true)
echo "XRAY_BIN=$XRAY_BIN"
if command -v systemctl >/dev/null 2>&1; then
  systemctl show -p LoadState,ActiveState,SubState,UnitFileState,MainPID hysteria-server.service 2>/dev/null | sed 's/^/HY2_/'
  systemctl show -p LoadState,ActiveState,SubState,UnitFileState,MainPID xray.service 2>/dev/null | sed 's/^/XRAY_/'
  SSH_UNIT="ssh.service"
  if [ "$(systemctl show -p LoadState --value ssh.service 2>/dev/null)" != "loaded" ]; then
    SSH_UNIT="sshd.service"
  fi
  echo "SSH_UNIT=$SSH_UNIT"
  systemctl show -p LoadState,ActiveState,SubState,UnitFileState,MainPID "$SSH_UNIT" 2>/dev/null | sed 's/^/SSH_/'
fi
CD_BIN=$(command -v chongdongjiasu 2>/dev/null || ([ -d /opt/chongdongjiasu ] && echo "/opt/chongdongjiasu") || true)
echo "CD_BIN=$CD_BIN"
if [ -n "$CD_BIN" ]; then
  CD_RUNNING=$(pgrep -fa chongdongjiasu 2>/dev/null | grep -v pgrep | head -n 1 || true)
  echo "CD_RUNNING=$CD_RUNNING"
fi

echo "===SEC:PORTS==="
$SUDO ss -H -tulnp 2>/dev/null || ss -H -tulnp 2>/dev/null

echo "===SEC:FIREWALL==="
if command -v ufw >/dev/null 2>&1; then
  echo "FW_TYPE=ufw"
  $SUDO ufw status 2>/dev/null
elif command -v firewall-cmd >/dev/null 2>&1; then
  echo "FW_TYPE=firewalld"
  $SUDO firewall-cmd --state 2>/dev/null
  $SUDO firewall-cmd --list-ports 2>/dev/null
else
  echo "FW_TYPE=iptables"
  $SUDO iptables -S INPUT 2>/dev/null | head -n 25
fi

echo "===SEC:SECURITY==="
SSHD_DUMP=$($SUDO sshd -T 2>/dev/null)
SSHD_PASS=$(printf '%s\\n' "$SSHD_DUMP" | awk '/^passwordauthentication /{print $2; exit}')
[ -z "$SSHD_PASS" ] && SSHD_PASS=$(grep -iE '^\\s*PasswordAuthentication\\s+' /etc/ssh/sshd_config 2>/dev/null | tail -n 1 | awk '{print $2}')
SSHD_ROOT=$(printf '%s\\n' "$SSHD_DUMP" | awk '/^permitrootlogin /{print $2; exit}')
SSHD_PORT=$(printf '%s\\n' "$SSHD_DUMP" | awk '/^port /{print $2; exit}')
echo "PASS_AUTH=\${SSHD_PASS:-unknown}"
echo "ROOT_LOGIN=\${SSHD_ROOT:-unknown}"
echo "SSH_PORT=\${SSHD_PORT:-22}"
FAILED_24H=$($SUDO journalctl -u ssh -u sshd --since "24 hours ago" --no-pager 2>/dev/null | grep -ciE 'Failed password|Invalid user|authentication failure')
if [ -z "$FAILED_24H" ] || [ "$FAILED_24H" = "0" ]; then
  if [ -r /var/log/auth.log ]; then
    FAILED_24H=$(grep -ciE 'Failed password|Invalid user|authentication failure' /var/log/auth.log 2>/dev/null || echo 0)
  fi
fi
echo "FAILED_24H=\${FAILED_24H:-0}"

echo "===SEC:LAST==="
last -n 5 -w 2>/dev/null | grep -vE '^(wtmp begins|$)' | head -n 5
`;

function parseSections(raw) {
  const sections = {};
  let current = null;
  for (const line of raw.split(/\r?\n/)) {
    const match = line.match(/^===SEC:([A-Z0-9_]+)===$/);
    if (match) {
      current = match[1];
      sections[current] = [];
      continue;
    }
    if (current) {
      sections[current].push(line);
    }
  }
  return sections;
}

function parseKvLines(lines = []) {
  const out = {};
  for (const line of lines) {
    const idx = line.indexOf('=');
    if (idx > 0) {
      const key = line.slice(0, idx).trim();
      const val = line.slice(idx + 1).trim();
      out[key] = val;
    }
  }
  return out;
}

function parseNetTotals(lines = []) {
  let rx = 0;
  let tx = 0;
  const interfaces = [];
  for (const raw of lines) {
    const colon = raw.indexOf(':');
    if (colon <= 0) continue;
    const iface = raw.slice(0, colon).trim();
    if (!iface || iface === 'lo') continue;
    const cols = raw.slice(colon + 1).trim().split(/\s+/).map((n) => Number(n) || 0);
    if (cols.length >= 9) {
      rx += cols[0];
      tx += cols[8];
      interfaces.push(iface);
    }
  }
  return { rx, tx, interfaces };
}

function parseNetwork(startLines = [], endLines = [], extraKv = {}, sampleSec = 0.35) {
  const a = parseNetTotals(startLines);
  const b = parseNetTotals(endLines);
  const rxBps = Math.max(0, Math.round((b.rx - a.rx) / sampleSec));
  const txBps = Math.max(0, Math.round((b.tx - a.tx) / sampleSec));
  return {
    rxBps,
    txBps,
    totalRxBytes: b.rx,
    totalTxBytes: b.tx,
    activeConnections: Number(extraKv.ACTIVE_CONNS) || 0,
    interfaces: b.interfaces,
  };
}

const MANAGED_UFW_PORTS = [
  { port: '443/tcp', label: 'Xray Reality 代理', desc: 'TCP Reality 代理流量', enableMode: 'allow', xrayOnly: true },
  { port: '443/udp', label: 'Hysteria 2 代理', desc: 'UDP 代理流量', enableMode: 'allow', xrayOnly: false },
  { port: '80/tcp', label: "Let's Encrypt 续期", desc: 'IP 证书自动续期', enableMode: 'allow', xrayOnly: false },
];

function parseManagedUfwPorts(fwDetails = [], includeXrayPort = false) {
  const specs = MANAGED_UFW_PORTS.filter((s) => includeXrayPort || !s.xrayOnly);
  return specs.map((spec) => {
    const escaped = spec.port.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`^${escaped}(?:\\s+\\(v6\\))?\\s+(ALLOW|LIMIT)(?:\\s+IN)?\\b`, 'i');
    let enabled = false;
    let action = 'CLOSED';
    for (const raw of fwDetails) {
      const m = raw.trim().match(re);
      if (m) {
        enabled = true;
        action = m[1].toUpperCase() === 'LIMIT' ? 'LIMIT IN' : 'ALLOW IN';
        break;
      }
    }
    return {
      port: spec.port,
      label: spec.label,
      desc: spec.desc,
      enableMode: spec.enableMode,
      enabled,
      action,
    };
  });
}

function parseCpuPercent(lines = []) {
  const valid = lines.filter((l) => l.startsWith('cpu '));
  if (valid.length < 2) return null;
  const parseRow = (row) =>
    row
      .trim()
      .split(/\s+/)
      .slice(1)
      .map((n) => Number(n) || 0);

  const a = parseRow(valid[0]);
  const b = parseRow(valid[1]);
  const idleA = (a[3] || 0) + (a[4] || 0);
  const idleB = (b[3] || 0) + (b[4] || 0);
  const totalA = a.reduce((s, n) => s + n, 0);
  const totalB = b.reduce((s, n) => s + n, 0);
  const totalDelta = totalB - totalA;
  const idleDelta = idleB - idleA;
  if (totalDelta <= 0) return 0;
  return Number((((totalDelta - idleDelta) / totalDelta) * 100).toFixed(1));
}

function parseMemInfo(lines = []) {
  const kb = {};
  for (const line of lines) {
    const m = line.match(/^([A-Za-z0-9_]+):\s+(\d+)/);
    if (m) kb[m[1]] = Number(m[2]);
  }
  const totalMb = Math.round((kb.MemTotal || 0) / 1024);
  const availKb = kb.MemAvailable ?? ((kb.MemFree || 0) + (kb.Buffers || 0) + (kb.Cached || 0));
  const usedMb = Math.max(0, Math.round(((kb.MemTotal || 0) - availKb) / 1024));
  const percent = totalMb > 0 ? Number(((usedMb / totalMb) * 100).toFixed(1)) : 0;

  const swapTotalMb = Math.round((kb.SwapTotal || 0) / 1024);
  const swapUsedMb = Math.max(0, Math.round(((kb.SwapTotal || 0) - (kb.SwapFree || 0)) / 1024));

  return { totalMb, usedMb, availableMb: Math.max(0, totalMb - usedMb), percent, swapTotalMb, swapUsedMb };
}

function parseDisk(lines = []) {
  const line = lines.find((l) => l.trim().length > 0);
  if (!line) return { totalGb: 0, usedGb: 0, availableGb: 0, percent: 0 };
  const parts = line.trim().split(/\s+/);
  // Filesystem 1B-blocks Used Available Use% Mounted
  const totalBytes = Number(parts[1]) || 0;
  const usedBytes = Number(parts[2]) || 0;
  const availBytes = Number(parts[3]) || 0;
  const pct = totalBytes > 0 ? Number(((usedBytes / totalBytes) * 100).toFixed(1)) : 0;
  const toGb = (b) => Number((b / (1024 ** 3)).toFixed(2));
  return {
    totalGb: toGb(totalBytes),
    usedGb: toGb(usedBytes),
    availableGb: toGb(availBytes),
    percent: pct,
  };
}

function parsePorts(lines = []) {
  const rows = [];
  const seen = new Set();
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    // tcp LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=...,fd=...))
    const parts = line.split(/\s+/);
    if (parts.length < 5) continue;
    const proto = parts[0].toLowerCase();
    const state = parts[1];
    const local = parts[4];
    const rest = parts.slice(6).join(' ');

    const lastColon = local.lastIndexOf(':');
    const addr = lastColon >= 0 ? local.slice(0, lastColon) : local;
    const port = lastColon >= 0 ? local.slice(lastColon + 1) : '';
    const procMatch = rest.match(/"([^"]+)"/);
    const processName = procMatch ? procMatch[1] : '-';

    const key = `${proto}|${addr}|${port}|${processName}`;
    if (seen.has(key)) continue;
    seen.add(key);

    rows.push({
      proto,
      state,
      address: addr,
      port,
      process: processName,
    });
  }

  rows.sort((a, b) => (Number(a.port) || 99999) - (Number(b.port) || 99999));
  return rows;
}

function formatUptime(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  if (days > 0) return `${days} 天 ${hours} 小时 ${mins} 分钟`;
  if (hours > 0) return `${hours} 小时 ${mins} 分钟`;
  return `${mins} 分钟`;
}

export async function collectOverview(sshClient) {
  const startedAt = Date.now();
  const result = await sshClient.exec(`bash -c '${OVERVIEW_SCRIPT.replace(/'/g, `'\\''`)}'`, {
    timeoutMs: 15000,
  });
  // Subtract the 350ms intentional CPU sampling sleep from SSH latency estimate
  const latencyMs = Math.max(1, result.durationMs - 350);
  const sections = parseSections(result.stdout);

  const sysKv = parseKvLines(sections.SYS);
  const svcKv = parseKvLines(sections.SERVICES);
  const secKv = parseKvLines(sections.SECURITY);
  const netExtraKv = parseKvLines(sections.NET_EXTRA);

  const cpuStart = (sections.CPU_NET_START || []).filter((l) => l.startsWith('cpu '));
  const cpuEnd = (sections.CPU_NET_END || []).filter((l) => l.startsWith('cpu '));
  const cpuPercent = parseCpuPercent([...cpuStart, ...cpuEnd]);
  const network = parseNetwork(sections.CPU_NET_START, sections.CPU_NET_END, netExtraKv, 0.35);
  const memory = parseMemInfo(sections.MEM);
  const disk = parseDisk(sections.DISK);
  const ports = parsePorts(sections.PORTS);

  const hy2Loaded = svcKv.HY2_LoadState === 'loaded';
  const hy2Installed = hy2Loaded || Boolean(svcKv.HY2_BIN);
  const hy2Ports = ports
    .filter((p) => /hysteria/i.test(p.process))
    .map((p) => `${p.proto.toUpperCase()}/${p.port}`);

  const xrayLoaded = svcKv.XRAY_LoadState === 'loaded';
  const xrayInstalled = xrayLoaded || Boolean(svcKv.XRAY_BIN);
  const xrayPorts = ports
    .filter((p) => /xray/i.test(p.process))
    .map((p) => `${p.proto.toUpperCase()}/${p.port}`);

  const fwLines = (sections.FIREWALL || []).filter((l) => l.trim().length > 0);
  const fwTypeLine = fwLines.find((l) => l.startsWith('FW_TYPE='));
  const fwType = fwTypeLine ? fwTypeLine.split('=')[1].trim() : 'unknown';
  const fwDetails = fwLines.filter((l) => !l.startsWith('FW_TYPE='));

  let fwActive = 'unknown';
  if (fwType === 'ufw') {
    const statusLine = fwDetails.find((l) => /^Status:/i.test(l)) || '';
    if (/active/i.test(statusLine) && !/inactive/i.test(statusLine)) fwActive = 'active';
    else if (/inactive/i.test(statusLine)) fwActive = 'inactive';
  } else if (fwType === 'firewalld') {
    fwActive = fwDetails.some((l) => /running/i.test(l)) ? 'active' : 'inactive';
  } else if (fwType === 'iptables') {
    fwActive = fwDetails.length > 1 ? 'rules-present' : 'default';
  }

  return {
    collectedAt: new Date().toISOString(),
    latencyMs,
    host: sshClient.host,
    port: sshClient.port,
    username: sshClient.username,
    hostFingerprint: sshClient.hostFingerprint,
    system: {
      hostname: sysKv.HOSTNAME || '-',
      os: sysKv.OS || 'Linux',
      kernel: sysKv.KERNEL || '-',
      arch: sysKv.ARCH || '-',
      cores: Number(sysKv.CORES) || 1,
      uptimeSeconds: Number(sysKv.UPTIME_SEC) || 0,
      uptimeText: formatUptime(sysKv.UPTIME_SEC),
      loadAvg: (sysKv.LOADAVG || '0 0 0').split(/\s+/),
      timezone: sysKv.TIMEZONE || '-',
      serverTime: sysKv.NOW || '-',
    },
    cpu: {
      percent: cpuPercent ?? 0,
      cores: Number(sysKv.CORES) || 1,
      loadAvg: (sysKv.LOADAVG || '0 0 0').split(/\s+/),
    },
    network,
    memory,
    disk,
    services: {
      hysteria: {
        name: 'hysteria-server',
        installed: hy2Installed,
        loadState: svcKv.HY2_LoadState || 'not-found',
        activeState: hy2Installed ? (svcKv.HY2_ActiveState || 'inactive') : 'not-installed',
        subState: svcKv.HY2_SubState || '-',
        enabledState: svcKv.HY2_UnitFileState || '-',
        mainPid: Number(svcKv.HY2_MainPID) || 0,
        listeningPorts: hy2Ports,
      },
      xray: {
        name: 'xray',
        installed: xrayInstalled,
        loadState: svcKv.XRAY_LoadState || 'not-found',
        activeState: xrayInstalled ? (svcKv.XRAY_ActiveState || 'inactive') : 'not-installed',
        subState: svcKv.XRAY_SubState || '-',
        enabledState: svcKv.XRAY_UnitFileState || '-',
        mainPid: Number(svcKv.XRAY_MainPID) || 0,
        listeningPorts: xrayPorts,
      },
      ssh: {
        name: svcKv.SSH_UNIT || 'ssh.service',
        activeState: svcKv.SSH_ActiveState || 'active',
        subState: svcKv.SSH_SubState || 'running',
        enabledState: svcKv.SSH_UnitFileState || 'enabled',
        port: secKv.SSH_PORT || String(sshClient.port),
      },
      chongdongjiasu: {
        installed: Boolean(svcKv.CD_BIN),
        path: svcKv.CD_BIN || '',
        running: Boolean(svcKv.CD_RUNNING),
      },
    },
    ports,
    firewall: {
      type: fwType,
      status: fwActive,
      rawLines: fwDetails.slice(0, 20),
      managedPorts: parseManagedUfwPorts(fwDetails, xrayInstalled),
    },
    security: {
      passwordAuth: secKv.PASS_AUTH || 'unknown',
      permitRootLogin: secKv.ROOT_LOGIN || 'unknown',
      sshPort: secKv.SSH_PORT || String(sshClient.port),
      failedLogins24h: Number(secKv.FAILED_24H) || 0,
      recentLogins: (sections.LAST || []).filter((l) => l.trim().length > 0),
    },
    elapsedMs: Date.now() - startedAt,
  };
}

const DIAG_SCRIPT = `
set +e
echo "===SEC:IPIFY==="
curl -4 -fsS --max-time 6 https://api.ipify.org 2>/dev/null || echo ""

echo "===SEC:GEO==="
curl -4 -fsS --max-time 6 "http://ip-api.com/json/?fields=status,country,regionName,city,isp,org,timezone,query" 2>/dev/null || echo "{}"

echo "===SEC:CFTRACE==="
curl -4 -fsS --max-time 6 https://www.cloudflare.com/cdn-cgi/trace 2>/dev/null || echo ""

probe() {
  local label="$1"
  local url="$2"
  local out
  out=$(curl -4 -sS -o /dev/null --max-time 8 -A "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" -w "%{http_code}|%{time_total}" "$url" 2>/dev/null)
  local rc=$?
  echo "$label|$url|$rc|$out"
}

echo "===SEC:PROBES==="
probe "Claude Web" "https://claude.ai"
probe "Anthropic API" "https://api.anthropic.com"
probe "Google" "https://www.google.com"
probe "Cloudflare" "https://www.cloudflare.com"
`;

export async function runNetworkDiagnostics(sshClient) {
  const result = await sshClient.exec(`bash -c '${DIAG_SCRIPT.replace(/'/g, `'\\''`)}'`, {
    timeoutMs: 25000,
  });
  const sections = parseSections(result.stdout);

  const outboundIp = (sections.IPIFY || []).join('').trim();
  let geo = {};
  try {
    geo = JSON.parse((sections.GEO || []).join('').trim() || '{}');
  } catch {
    geo = {};
  }

  const cfTrace = parseKvLines(sections.CFTRACE);
  const probes = (sections.PROBES || [])
    .filter((l) => l.includes('|'))
    .map((line) => {
      const [label, url, rcStr, httpCodeStr, timeSecStr] = line.split('|');
      const rc = Number(rcStr);
      const httpCode = Number(httpCodeStr) || 0;
      const latencyMs = Math.round((Number(timeSecStr) || 0) * 1000);

      let status = 'error';
      let note = '连接超时或失败';
      if (rc === 0 && httpCode > 0) {
        if (httpCode >= 200 && httpCode < 400) {
          status = 'ok';
          note = '可正常访问';
        } else if (httpCode === 401 || httpCode === 404 || httpCode === 405) {
          status = 'ok';
          note = label === 'Anthropic API' ? '接口可达（未带 Key 正常响应）' : `HTTP ${httpCode}`;
        } else if (httpCode === 403 || httpCode === 429) {
          status = 'warn';
          note = '遭到风控/WAF拦截 (403/429)';
        } else {
          status = 'warn';
          note = `异常状态码 ${httpCode}`;
        }
      }

      return { label, url, httpCode, latencyMs, status, note };
    });

  return {
    checkedAt: new Date().toISOString(),
    outboundIp: outboundIp || geo.query || cfTrace.ip || '-',
    geo: {
      country: geo.country || '-',
      region: geo.regionName || '-',
      city: geo.city || '-',
      isp: geo.isp || geo.org || '-',
      timezone: geo.timezone || '-',
    },
    cloudflare: {
      colo: cfTrace.colo || '-',
      loc: cfTrace.loc || '-',
      warp: cfTrace.warp || '-',
    },
    probes,
  };
}

const ALLOWED_SERVICE_ACTIONS = {
  'hysteria-server': new Set(['start', 'stop', 'restart', 'enable', 'disable', 'status']),
  xray: new Set(['start', 'stop', 'restart', 'enable', 'disable', 'status']),
  ssh: new Set(['reload', 'status']),
};

export async function runServiceAction(sshClient, service, action) {
  if (!Object.prototype.hasOwnProperty.call(ALLOWED_SERVICE_ACTIONS, service)) {
    throw new Error(`不允许操作的服务：${service}`);
  }
  if (!ALLOWED_SERVICE_ACTIONS[service].has(action)) {
    throw new Error(`服务 ${service} 不支持操作：${action}`);
  }

  let unit = service;
  if (service === 'ssh') {
    const probe = await sshClient.exec(
      `[ "$(systemctl show -p LoadState --value ssh.service 2>/dev/null)" = "loaded" ] && echo ssh.service || echo sshd.service`
    );
    unit = probe.stdout.trim() || 'ssh.service';
  } else if (service === 'xray') {
    unit = 'xray.service';
  } else {
    unit = 'hysteria-server.service';
  }

  const cmd =
    action === 'status'
      ? `${SUDO_PREFIX}; $SUDO systemctl status ${unit} --no-pager -l | head -n 30`
      : `${SUDO_PREFIX}; $SUDO systemctl ${action} ${unit} && systemctl show -p ActiveState,SubState,UnitFileState ${unit}`;

  const res = await sshClient.exec(cmd, { timeoutMs: 15000 });
  return {
    service,
    action,
    code: res.code,
    stdout: res.stdout.trim(),
    stderr: res.stderr.trim(),
    durationMs: res.durationMs,
  };
}

export async function fetchLogs(sshClient, source = 'system', lines = 80) {
  const safeLines = Math.min(200, Math.max(20, Number(lines) || 80));
  let cmd;
  switch (source) {
    case 'ssh':
      cmd = `${SUDO_PREFIX}; $SUDO journalctl -u ssh -u sshd -n ${safeLines} --no-pager -o short-iso 2>&1`;
      break;
    case 'hysteria':
      cmd = `${SUDO_PREFIX}; $SUDO journalctl -u hysteria-server -n ${safeLines} --no-pager -o short-iso 2>&1`;
      break;
    case 'xray':
      cmd = `${SUDO_PREFIX}; $SUDO journalctl -u xray -n ${safeLines} --no-pager -o short-iso 2>&1`;
      break;
    case 'system':
    default:
      cmd = `${SUDO_PREFIX}; $SUDO journalctl -n ${safeLines} --no-pager -o short-iso 2>&1`;
      break;
  }

  const res = await sshClient.exec(cmd, { timeoutMs: 12000 });
  return {
    source,
    lines: safeLines,
    content: (res.stdout || res.stderr || '暂无日志输出').trim(),
    fetchedAt: new Date().toISOString(),
  };
}

export async function toggleUfwPort(sshClient, portSpec, enable) {
  const spec = MANAGED_UFW_PORTS.find((p) => p.port === portSpec);
  if (!spec) {
    throw new Error(`仅允许开关预设端口：${MANAGED_UFW_PORTS.map((p) => p.port).join(', ')}`);
  }

  const cmd = enable
    ? `${SUDO_PREFIX}; $SUDO ufw ${spec.enableMode} ${spec.port} && $SUDO ufw status`
    : `${SUDO_PREFIX}; $SUDO ufw --force delete allow ${spec.port} >/dev/null 2>&1 || true; $SUDO ufw --force delete limit ${spec.port} >/dev/null 2>&1 || true; $SUDO ufw status`;

  const res = await sshClient.exec(cmd, { timeoutMs: 15000 });
  const lines = res.stdout.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const managedPorts = parseManagedUfwPorts(lines, portSpec === '443/tcp');
  return {
    port: spec.port,
    enabled: Boolean(enable),
    code: res.code,
    stdout: res.stdout.trim(),
    stderr: res.stderr.trim(),
    managedPorts,
  };
}

export async function runCommand(sshClient, command) {
  const trimmed = String(command || '').trim();
  if (!trimmed) {
    throw new Error('请输入要执行的命令');
  }
  if (trimmed.length > 1000) {
    throw new Error('单条命令长度不能超过 1000 字符');
  }

  const res = await sshClient.exec(trimmed, {
    timeoutMs: 15000,
    maxBytes: 64 * 1024,
  });
  return {
    command: trimmed,
    code: res.code,
    stdout: res.stdout,
    stderr: res.stderr,
    truncated: res.truncated,
    durationMs: res.durationMs,
  };
}

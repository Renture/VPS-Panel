const NODES = [
  {
    id: 'us-1',
    name: '美国节点',
    region: 'US',
    regionLabel: '美国',
    host: '192.255.232.253',
    port: 22,
    username: 'root',
  },
  // 未来新增香港 / 日本节点时，按同样格式在此追加即可：
  // {
  //   id: 'hk-1',
  //   name: '香港节点',
  //   region: 'HK',
  //   regionLabel: '香港',
  //   host: 'x.x.x.x',
  //   port: 22,
  //   username: 'root',
  // },
  // {
  //   id: 'jp-1',
  //   name: '日本节点',
  //   region: 'JP',
  //   regionLabel: '日本',
  //   host: 'x.x.x.x',
  //   port: 22,
  //   username: 'root',
  // },
];

export const CONFIG = {
  listenHost: '127.0.0.1',
  listenPort: 12138,
  nodes: NODES,
  defaultVps: {
    host: NODES[0].host,
    port: NODES[0].port,
    username: NODES[0].username,
  },
  sessionCookieName: 'vps_panel_sid',
  sessionIdleTtlMs: 4 * 60 * 60 * 1000, // 4 hours
  sshReadyTimeoutMs: 22000,
  loginProbeTimeoutMs: 12000,
  sshKeepaliveIntervalMs: 15000,
  commandTimeoutMs: 15000,
  maxOutputBytes: 64 * 1024,
  loginWindowMs: 60 * 1000,
  loginMaxFailuresPerWindow: 8,
  nodeLatencyRefreshMs: 4000,
};

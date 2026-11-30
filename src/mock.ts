import type { Project, TrafficSample, TrafficState } from "@/types";

/**
 * 截图/演示用的假数据。
 * 只在 `VITE_MOCK=1` 时生效（见 package.json 的 `dev:mock`），不参与生产构建。
 */
export const MOCK = import.meta.env.VITE_MOCK === "1";

export const MOCK_SERVER = {
  addr: "47.109.135.98",
  port: 7000,
  protocol: "tcp" as const,
  tls: true,
  authMethod: "token" as const,
  token: "f7c2f1a4e9b84d0c",
};

export const MOCK_TRANSPORT = { tcpMux: true, poolCount: 4, heartbeatInterval: 30 };

const LOGS: Record<string, string[]> = {
  "rdp-home": [
    "2026-11-30 15:41:02.183 [I] [service.go:320] login to server success, get run id [6f2d8c41b7e0a9d3]",
    "2026-11-30 15:41:02.184 [I] [proxy_manager.go:157] proxy added: [rdp-home]",
    "2026-11-30 15:41:02.421 [I] [control.go:169] [6f2d8c41b7e0a9d3] [rdp-home] start proxy success",
    "2026-11-30 15:44:18.902 [I] [control.go:169] [6f2d8c41b7e0a9d3] [rdp-home] new work connection established",
    "2026-11-30 15:52:33.517 [W] [control.go:201] [6f2d8c41b7e0a9d3] [rdp-home] connection closed by server, retrying",
    "2026-11-30 15:52:34.006 [I] [control.go:169] [6f2d8c41b7e0a9d3] [rdp-home] start proxy success",
  ],
  "vite-blog": [
    "2026-11-30 15:12:44.021 [I] [service.go:320] login to server success, get run id [a19c5b2efd4370c8]",
    "2026-11-30 15:12:44.022 [I] [proxy_manager.go:157] proxy added: [vite-blog]",
    "2026-11-30 15:12:44.233 [I] [control.go:169] [a19c5b2efd4370c8] [vite-blog] start proxy success",
    "2026-11-30 15:31:07.884 [I] [control.go:169] [a19c5b2efd4370c8] [vite-blog] new work connection established",
  ],
  "nas-webdav": [
    "2026-11-30 14:58:12.660 [I] [service.go:320] login to server success, get run id [c03b7d9a5e1264f8]",
    "2026-11-30 14:58:12.661 [I] [proxy_manager.go:157] proxy added: [nas-webdav]",
    "2026-11-30 14:58:12.871 [I] [control.go:169] [c03b7d9a5e1264f8] [nas-webdav] start proxy success",
  ],
  "grafana": [
    "2026-11-30 15:38:55.402 [E] [control.go:129] [d7e1a43c90b6257f] [grafana] connect to local service [127.0.0.1:3000] error: dial tcp 127.0.0.1:3000: connect: connection refused",
    "2026-11-30 15:38:56.405 [E] [control.go:129] [d7e1a43c90b6257f] [grafana] connect to local service [127.0.0.1:3000] error: dial tcp 127.0.0.1:3000: connect: connection refused",
    "2026-11-30 15:38:57.918 [E] [service.go:295] [d7e1a43c90b6257f] login to server failed: i/o timeout",
  ],
};

function samples(baseRtt: number, baseRate: number, count = 48): TrafficSample[] {
  const now = Date.now();
  return Array.from({ length: count }, (_, i) => {
    const wave = Math.sin(i / 4.2) * 0.32 + Math.sin(i / 1.7) * 0.12;
    return {
      t: now - (count - 1 - i) * 2500,
      rtt: Math.max(4, Math.round(baseRtt * (1 + wave * 0.38))),
      inRate: Math.max(0, Math.round(baseRate * (1 + wave) * 1024)),
      outRate: Math.max(0, Math.round(baseRate * 0.42 * (1 - wave * 0.6) * 1024)),
    };
  });
}

function project(
  id: string,
  name: string,
  template: string,
  templateKey: string,
  icon: string,
  proxy: Project["proxy"],
  state: Project["state"],
  extra: Partial<Project> = {},
): Project {
  return {
    id,
    name,
    template,
    templateKey,
    icon,
    proxy,
    serviceName: `FRP Tunnel · ${name}`,
    version: "0.72.0",
    state,
    updatedAt: "刚刚",
    server: MOCK_SERVER,
    transport: MOCK_TRANSPORT,
    serviceInstalled: false,
    ...extra,
  };
}

export function mockProjects(): Project[] {
  return [
    project(
      "rdp-home",
      "家里的 RDP",
      "远程桌面（RDP）",
      "rdp",
      "monitor",
      {
        name: "rdp-home",
        type: "tcp",
        localIP: "127.0.0.1",
        localPort: 3389,
        remotePort: 6000,
      },
      "running",
      {
        pid: 8244,
        uptime: "2 小时 13 分钟",
        serviceInstalled: true,
        optim: { rdpPolicies: true } as Project["optim"],
      },
    ),
    project(
      "vite-blog",
      "博客前端",
      "Vite 开发服务器",
      "vite",
      "globe",
      {
        name: "vite-blog",
        type: "http",
        localIP: "127.0.0.1",
        localPort: 5173,
        customDomain: "blog.example.com",
      },
      "running",
      { pid: 9312, uptime: "48 分钟" },
    ),
    project(
      "nas-webdav",
      "NAS WebDAV",
      "Web 服务",
      "web",
      "hard-drive",
      {
        name: "nas-webdav",
        type: "https",
        localIP: "192.168.1.20",
        localPort: 5006,
        customDomain: "nas.example.com",
      },
      "running",
      { pid: 12076, uptime: "6 小时 2 分钟" },
    ),
    project(
      "grafana",
      "监控面板",
      "Web 服务",
      "web",
      "activity",
      {
        name: "grafana",
        type: "http",
        localIP: "127.0.0.1",
        localPort: 3000,
        customDomain: "grafana.example.com",
      },
      "error",
      { updatedAt: "5 分钟前" },
    ),
    project(
      "ssh-box",
      "跳板机 SSH",
      "SSH",
      "ssh",
      "terminal",
      {
        name: "ssh-box",
        type: "tcp",
        localIP: "127.0.0.1",
        localPort: 22,
        remotePort: 6022,
      },
      "stopped",
      { updatedAt: "昨天" },
    ),
    project(
      "home-nas",
      "家用 NAS",
      "SMB 文件共享",
      "smb",
      "folder",
      {
        name: "home-nas",
        type: "tcp",
        localIP: "192.168.1.20",
        localPort: 445,
        remotePort: 6445,
      },
      "stopped",
      { imported: true, version: "0.62.0", updatedAt: "3 天前" },
    ),
  ];
}

export function mockTraffic(): Record<string, TrafficState> {
  const now = Date.now();
  const make = (rtt: number, rate: number, tin: number, tout: number, conns: number): TrafficState => ({
    todayIn: tin,
    todayOut: tout,
    conns,
    rtt,
    inRate: rate * 1024,
    outRate: rate * 0.4 * 1024,
    source: "panel",
    samples: samples(rtt, rate),
    updatedAt: now,
  });
  return {
    "rdp-home": make(23, 186, 1_284_000_000, 312_000_000, 3),
    "vite-blog": make(11, 64, 168_000_000, 42_000_000, 6),
    "nas-webdav": make(18, 320, 2_410_000_000, 806_000_000, 2),
  };
}

export function mockLogs(): Record<string, string[]> {
  return JSON.parse(JSON.stringify(LOGS)) as Record<string, string[]>;
}

export function mockErrors(): Record<string, string> {
  return { grafana: "connect to local service [127.0.0.1:3000] error: connection refused" };
}

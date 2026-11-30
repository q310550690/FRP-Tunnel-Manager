import type { Project, ServerConfig, TransportConfig } from "@/types";

/** 项目没独立配置时跟随全局 */
export function effectiveServer(p: Project, g: ServerConfig): ServerConfig {
  return p.server ?? g;
}

export function effectiveTransport(p: Project, g: TransportConfig): TransportConfig {
  return p.transport ?? g;
}

/** 每个项目分配一个稳定的 frpc 管理端口（127.0.0.1:57400–57599） */
export function adminPort(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return 57400 + (h % 200);
}

/** TOML 基本字符串：转义反斜杠、引号与换行，避免手填内容把配置写坏 */
export function tomlString(v: string): string {
  return `"${String(v)
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")}"`;
}

/** 由项目当前配置生成 frpc.toml 文本（与配置页预览同一套规则） */
export function buildToml(p: Project, gs: ServerConfig, gt: TransportConfig): string {
  const s = effectiveServer(p, gs);
  const t = effectiveTransport(p, gt);
  const pr = p.proxy;
  const isWeb = pr.type === "http" || pr.type === "https";
  const isTcp = pr.type === "tcp" || pr.type === "udp";
  const auth =
    s.authMethod === "token" && s.token
      ? ["", "[auth]", 'method = "token"', `token = ${tomlString(s.token)}`]
      : [];
  const lines = [
    `# ${p.name} · 由模板「${p.template}」生成`,
    "",
    `serverAddr = ${tomlString(s.addr)}`,
    `serverPort = ${s.port}`,
    ...auth,
    "",
    "[transport]",
    `protocol = "${s.protocol}"`,
    `tcpMux = ${t.tcpMux}`,
    `poolCount = ${t.poolCount}`,
    `heartbeatInterval = ${t.heartbeatInterval}`,
    "",
    "[transport.tls]",
    `enable = ${s.tls}`,
    "",
    "[webServer]",
    'addr = "127.0.0.1"',
    `port = ${adminPort(p.id)}`,
    "",
    "[[proxies]]",
    `name = ${tomlString(pr.name)}`,
    `type = "${pr.type}"`,
    `localIP = ${tomlString(pr.localIP)}`,
    `localPort = ${pr.localPort}`,
  ];
  if (isTcp && pr.remotePort) lines.push(`remotePort = ${pr.remotePort}`);
  if (isWeb) {
    if (pr.customDomain) lines.push(`customDomains = [${tomlString(pr.customDomain)}]`);
    if (pr.subdomain) lines.push(`subdomain = ${tomlString(pr.subdomain)}`);
    if (pr.hostHeader) lines.push(`hostHeader = ${tomlString(pr.hostHeader)}`);
    if (pr.httpUser) {
      lines.push("[proxies.httpUser]", `user = ${tomlString(pr.httpUser)}`);
      if (pr.httpPassword) lines.push(`password = ${tomlString(pr.httpPassword)}`);
    }
  }
  if ((pr.type === "stcp" || pr.type === "xtcp" || pr.type === "sudp") && pr.secretKey) {
    lines.push(`secretKey = ${tomlString(pr.secretKey)}`);
  }
  return lines.join("\n") + "\n";
}

export interface VisitorOptions {
  bindAddr: string;
  bindPort: number;
  secretKey: string;
}

/** 访问端（visitor）配置：stcp / xtcp 这类不暴露公网的隧道，对端要拿这段配置才能连 */
export function buildVisitorToml(
  p: Project,
  gs: ServerConfig,
  gt: TransportConfig,
  opts: VisitorOptions,
): string | null {
  const pr = p.proxy;
  if (pr.type !== "stcp" && pr.type !== "xtcp" && pr.type !== "sudp") return null;
  const s = effectiveServer(p, gs);
  const auth =
    s.authMethod === "token" && s.token
      ? ["", "[auth]", 'method = "token"', `token = ${tomlString(s.token)}`]
      : [];
  const key = opts.secretKey || pr.secretKey || "";
  return [
    `# 访问端配置：连接「${p.name}」（${pr.type}）`,
    `serverAddr = ${tomlString(s.addr)}`,
    `serverPort = ${s.port}`,
    ...auth,
    "",
    "[transport]",
    `protocol = "${s.protocol}"`,
    `tcpMux = ${gt.tcpMux}`,
    "",
    "[transport.tls]",
    `enable = ${s.tls}`,
    "",
    "[[visitors]]",
    `name = ${tomlString(`${pr.name}_visitor`)}`,
    `type = "${pr.type === "sudp" ? "sudp" : pr.type === "xtcp" ? "xtcp" : "stcp"}"`,
    `serverName = ${tomlString(pr.name)}`,
    `secretKey = ${tomlString(key)}`,
    `bindAddr = ${tomlString(opts.bindAddr || "127.0.0.1")}`,
    `bindPort = ${opts.bindPort}`,
    "",
  ].join("\n");
}

export interface FrpsOptions {
  bindPort: number;
  vhostHTTPPort: number | null;
  vhostHTTPSPort: number | null;
  subDomainHost: string;
  dashboardPort: number | null;
  dashboardUser: string;
  dashboardPassword: string;
  authMethod: "token" | "none";
  token: string;
}

/** 生成 frps 服务端配置：用户拿这段就能把服务端跑起来 */
export function buildFrpsToml(o: FrpsOptions): string {
  const lines = [
    "# frps 服务端配置 · 由 FRP Tunnel Manager 生成",
    "# 保存为 frps.toml，与 frps 可执行文件放在一起，然后执行：frps -c frps.toml",
    "",
    `bindPort = ${o.bindPort}`,
  ];
  if (o.vhostHTTPPort) lines.push(`vhostHTTPPort = ${o.vhostHTTPPort}`);
  if (o.vhostHTTPSPort) lines.push(`vhostHTTPSPort = ${o.vhostHTTPSPort}`);
  if (o.subDomainHost) lines.push(`subDomainHost = ${tomlString(o.subDomainHost)}`);
  if (o.authMethod === "token") {
    lines.push("", "[auth]", 'method = "token"', `token = ${tomlString(o.token)}`);
  }
  if (o.dashboardPort) {
    lines.push(
      "",
      "[webServer]",
      'addr = "0.0.0.0"',
      `port = ${o.dashboardPort}`,
      `user = ${tomlString(o.dashboardUser)}`,
      `password = ${tomlString(o.dashboardPassword)}`,
    );
  }
  return lines.join("\n") + "\n";
}

/** 面板 API 里代理的类型分组名 */
export function frpsKind(type: Project["proxy"]["type"]): string {
  return type;
}

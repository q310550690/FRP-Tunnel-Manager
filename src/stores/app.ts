import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";
import type {
  AppPaths,
  BackupFile,
  DiagnosisReport,
  DiagnosisStep,
  DnsResult,
  ExternalFrpc,
  FrpVersion,
  FrpsPanel,
  ImportedFrpc,
  NotifySettings,
  PortCheck,
  Project,
  ProxyConfig,
  ServerConfig,
  ServiceState,
  TcpProbe,
  TlsProbe,
  TrafficState,
  TransportConfig,
  WindowState,
  PathsInfo,
  ImportedPackage,
  TomlCandidate,
} from "@/types";
import { templateByKey } from "@/types";
import { PROJECT_COLORS, TEMPLATE_ICONS } from "@/icons";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { adminPort, buildToml } from "@/utils/toml";
import { formatUptime } from "@/utils/format";
import { isLocaleCode, locale, setLocale, t } from "@/i18n";
import { MOCK, MOCK_SERVER, MOCK_TRANSPORT, mockErrors, mockLogs, mockProjects, mockTraffic } from "@/mock";

export type FilterKey = "all" | "running" | "waiting" | "external" | "stopped" | "error";
export type ThemeMode = "system" | "dark" | "light";
export type { ServerConfig };

export interface NetworkConfig {
  useProxy: boolean;
  proxyUrl: string;
  /** 下载镜像前缀，例如 https://gh-proxy.com/（直连 GitHub 超时时用） */
  mirror: string;
}

export interface ProcInfo {
  running: boolean;
  pid?: number | null;
  uptime: number;
}

/** 外部扫描到的 frpc：系统里已装、但不在本程序 versions/ 里的客户端 */
export interface ExternalFrp {
  version: string;
  path: string;
  /** 来源说明，例如「PATH」「C:\Program Files\frp」 */
  source: string;
}

/** 已下载、等待安装的更新包；落盘后下次启动可以直接安装，不必重新检查 */
export interface PendingUpdate {
  version: string;
  path: string;
  assetName: string;
  size: number;
}

/** 打开设置页时要定位并高亮的分区 */
export type SettingsFocus = "server" | "frp" | null;

/** 可导入/导出的配置数据（不含运行时状态） */
export interface ConfigData {
  projects: Project[];
  selectedId: string;
  server: ServerConfig;
  transport: TransportConfig;
  network: NetworkConfig;
  paths: AppPaths;
  defaultVersion: string;
  theme: ThemeMode;
}

export interface ConfigParseResult {
  ok: boolean;
  reason?: string;
  data?: ConfigData;
  count?: number;
  names?: string[];
}

export interface ConfigApplyResult {
  ok: boolean;
  reason?: string;
  count?: number;
}

/** 平台能力：后端 `platform_info` 命令的返回，前端据此决定服务相关文案 */
export interface PlatformInfo {
  os: string;
  /** 「Windows 服务」/「LaunchAgent」/「systemd 用户服务」 */
  serviceKind: string;
  /** 服务标识字段名：「服务名」/「LaunchAgent」/「systemd 单元」 */
  serviceIdLabel: string;
  /** 服务标识前缀（macOS / Linux 为 com.sxq.frptm.，Windows 为空） */
  labelPrefix: string;
  /** 「系统启动时自动拉起」/「登录时自动拉起」 */
  autostart: string;
  needsAdmin: boolean;
  configPath: string;
}

/** 后端返回前的占位值：按 UA 猜一个，避免首屏文案闪成另一个平台 */
function defaultPlatform(): PlatformInfo {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  if (/Linux/.test(ua) && !/Android/.test(ua)) {
    return {
      os: "linux",
      serviceKind: "systemd 用户服务",
      serviceIdLabel: "systemd 单元",
      labelPrefix: "com.sxq.frptm.",
      autostart: "登录时自动拉起",
      needsAdmin: false,
      configPath: "~/.config/systemd/user/",
    };
  }
  if (/Macintosh|Mac OS X/.test(ua)) {
    return {
      os: "macos",
      serviceKind: "LaunchAgent",
      serviceIdLabel: "LaunchAgent",
      labelPrefix: "com.sxq.frptm.",
      autostart: "登录时自动拉起",
      needsAdmin: false,
      configPath: "~/Library/LaunchAgents/",
    };
  }
  return {
    os: "windows",
    serviceKind: "Windows 服务",
    serviceIdLabel: "服务名",
    labelPrefix: "",
    autostart: "系统启动时自动拉起",
    needsAdmin: true,
    configPath: "",
  };
}

interface VersionProgressPayload {
  version: string;
  phase: string;
  downloaded: number;
  total: number;
}

export const useAppStore = defineStore("app", () => {
  // 首次启动就是一张白纸：不塞任何演示项目 / 演示服务器，等用户自己配置
  const projects = ref<Project[]>([]);
  const selectedId = ref<string>("");
  const filter = ref<FilterKey>("all");
  const query = ref("");
  const theme = ref<ThemeMode>("system");
  /** 界面整体缩放（webview zoom），持久化到配置 */
  const uiScale = ref(1);
  const logAutoScroll = ref(true);
  const server = ref<ServerConfig>({
    addr: "",
    port: 7000,
    protocol: "tcp",
    tls: true,
    authMethod: "token",
    token: "",
  });
  const globalTransport = ref<TransportConfig>({ tcpMux: true, poolCount: 0, heartbeatInterval: 30 });
  function updateTransport(next: Partial<TransportConfig>) {
    globalTransport.value = { ...globalTransport.value, ...next };
  }

  const network = ref<NetworkConfig>({
    useProxy: false,
    proxyUrl: "http://127.0.0.1:7890",
    mirror: "https://gh-proxy.com/",
  });
  const pathsInfo = ref<PathsInfo | null>(null);
  const tomlScanOpen = ref(false);
  const tomlScanning = ref(false);
  const tomlCandidates = ref<TomlCandidate[]>([]);
  const tomlImporting = ref(false);
  const paths = ref<AppPaths>({
    projects: "./projects",
    config: "./config/app.json",
  });

  /** 版本仓库：已安装 / 未安装，全局默认版本只是新建项目的预填值 */
  const versionList = ref<FrpVersion[]>([]);
  const defaultVersion = ref("");

  /** 外部扫描到的 frpc（系统里已安装、尚未纳入本程序版本库） */
  const externalVersions = ref<ExternalFrp[]>([]);
  const externalScanning = ref(false);
  const externalScanned = ref(false);

  /** 已下载、等待安装的更新包 */
  const pendingUpdate = ref<PendingUpdate | null>(null);
  /** store.json 是否已经读取完成（状态栏据此决定何时检查更新） */
  const loaded = ref(false);

  const inTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

  interface PersistShape {
    version: number;
    projects: Project[];
    selectedId: string;
    server: ServerConfig;
    transport: TransportConfig;
    network: NetworkConfig;
    paths: AppPaths;
    defaultVersion: string;
    theme: ThemeMode;
    /** 是否看过/跳过新手引导 */
    onboarded: boolean;
    /** 已下载、等待安装的更新包 */
    pendingUpdate: PendingUpdate | null;
    /** 界面语言 */
    locale: string;
    /** 断线通知 */
    notify: NotifySettings;
    /** frps 面板（可选） */
    frpsPanel: FrpsPanel;
    /** 窗口尺寸与位置 */
    windowState: WindowState | null;
    /** 界面整体缩放比例（1 = 100%） */
    uiScale: number;
  }

  /** 是否已经完成（或跳过）新手引导 */
  const onboarded = ref(false);
  /** 新手引导遮罩是否正在展示 */
  const guideOpen = ref(false);
  /** 设置弹窗由 store 统一控制，便于任何页面「去安装 / 去配置」 */
  const settingsOpen = ref(false);
  const settingsFocus = ref<SettingsFocus>(null);

  function snapshot(): PersistShape {
    return {
      version: 6,
      projects: projects.value,
      selectedId: selectedId.value,
      server: server.value,
      transport: globalTransport.value,
      network: network.value,
      paths: paths.value,
      defaultVersion: defaultVersion.value,
      theme: theme.value,
      onboarded: onboarded.value,
      pendingUpdate: pendingUpdate.value,
      locale: locale.value,
      notify: notify.value,
      frpsPanel: frpsPanel.value,
      windowState: windowState.value,
      uiScale: uiScale.value,
    };
  }

  /** 运行时状态（不落盘） */
  const projectLogs = ref<Record<string, string[]>>({});
  const tunnelOk = ref<Record<string, boolean>>({});
  /** 本机代理目标是否已经能连上（waiting 中间态的依据），随轮询节流刷新 */
  const localReady = ref<Record<string, boolean>>({});
  const localCheckAt: Record<string, number> = {};
  /** 非运行项目探测本机端口的节流时间（判断本地服务起了但 frpc 没起） */
  const downCheckAt: Record<string, number> = {};
  /** 黄灯「等待中」的具体原因，悬停与详情共用 */
  const waitKind = ref<Record<string, "connecting" | "local" | "no-frpc" | "external-local">>({});
  /** 用户是否希望这个项目在跑（手动启动 / 装为服务）：只有期望运行的项目才允许出现「等待中」 */
  const wantRun = ref<Record<string, boolean>>({});
  /** 外部导入的项目，如果跑的 frpc 不归本程序管，标记在这里 */
  const externalRun = ref<Record<string, boolean>>({});
  /** 项目 id → 托管它的外部服务名（如 nssm 服务名），用于界面说明 */
  const externalService = ref<Record<string, string>>({});
  const externalFrpc = ref<ExternalFrpc[]>([]);
  /** 最近一次真实错误（启动失败、进程异常退出），不是写死的文案 */
  const projectErrors = ref<Record<string, string>>({});
  /** 连接延迟 / 流量采样（不落盘） */
  const traffic = ref<Record<string, TrafficState>>({});
  /** 断线通知设置（落盘） */
  const notify = ref<NotifySettings>({ enabled: true, sound: false });
  /** frps 面板（可选）：填了才能显示真实流量 */
  const frpsPanel = ref<FrpsPanel>({ enabled: false, addr: "", port: 7500, user: "admin", password: "" });
  /** 窗口尺寸与位置记忆（落盘） */
  const windowState = ref<WindowState | null>(null);

  const isAdmin = ref(false);
  /** 平台能力（服务形态、自启语义…），由 Rust 侧 platform_info 提供 */
  const platformInfo = ref<PlatformInfo>(defaultPlatform());

  async function checkAdmin() {
    if (!inTauri()) return;
    try {
      isAdmin.value = await invoke<boolean>("is_elevated");
    } catch {
      isAdmin.value = false;
    }
  }

  async function loadPlatform() {
    if (!inTauri()) return;
    try {
      platformInfo.value = await invoke<PlatformInfo>("platform_info");
    } catch (e) {
      console.warn("读取平台信息失败：", e);
    }
  }

  async function relaunchElevated() {
    if (!inTauri()) return;
    await invoke("relaunch_elevated");
  }
  const procPid = ref<Record<string, number>>({});
  const installProgress = ref<Record<string, { phase: string; pct: number }>>({});
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let eventsBound = false;
  let persisting = false;
  let persistingAt = 0;

  const nowText = () => new Date().toLocaleTimeString("zh-CN", { hour12: false });

  function fmtSize(bytes: number) {
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }

  function pushLog(id: string, line: string) {
    const arr = projectLogs.value[id] ?? (projectLogs.value[id] = []);
    arr.push(line);
    if (arr.length > 800) arr.splice(0, arr.length - 800);
  }

  /** 去掉日志前缀里的时间戳与级别，留下人话 */
  function cleanLogLine(line: string): string {
    return line
      .replace(/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d+)?\s*/, "")
      .replace(/^\[[A-Za-z]+\]\s*/, "")
      .replace(/^\[[^\]]*\.go:\d+\]\s*/, "")
      .trim();
  }

  /** 从日志里挑出最后一条真正的错误（用于错误条与断线通知） */
  function lastErrorLine(lines: string[] | undefined): string {
    if (!lines?.length) return "";
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i]?.trim() ?? "";
      if (!line) continue;
      if (/\[E\]|level=error|\bERROR\b|\bERRO\b|error:/i.test(line)) {
        const text = cleanLogLine(line);
        if (text) return text;
      }
    }
    return "";
  }

  function setProjectError(id: string, message: string) {
    const text = message?.trim();
    if (text) projectErrors.value[id] = text;
  }

  function clearProjectError(id: string) {
    delete projectErrors.value[id];
  }

  /** 系统通知：只在桌面端、且用户没有关掉通知时发 */
  async function fireNotify(title: string, body: string) {
    if (!inTauri() || !notify.value.enabled) return;
    try {
      const mod = await import("@tauri-apps/plugin-notification");
      let granted = await mod.isPermissionGranted();
      if (!granted) granted = (await mod.requestPermission()) === "granted";
      if (!granted) return;
      mod.sendNotification({
        title,
        body,
        sound: notify.value.sound ? "default" : undefined,
      });
    } catch {
      /* 通知失败不影响主流程 */
    }
  }

  /** 绑定 Rust 侧事件（只绑定一次） */
  function bindEvents() {
    if (eventsBound || !inTauri()) return;
    eventsBound = true;
    void listen<{ id: string; line: string }>("frpc-log", (e) => {
      pushLog(e.payload.id, e.payload.line);
      const p = projects.value.find((x) => x.id === e.payload.id);
      if (p) p.updatedAt = "刚刚";
    });
    void listen<{ id: string }>("frpc-exit", (e) => {
      const id = e.payload.id;
      const p = projects.value.find((x) => x.id === id);
      const wasRunning =
        !!p && (isLive(p));
      if (p && p.state !== "stopped") {
        const err = lastErrorLine(projectLogs.value[id]);
        if (err) projectErrors.value[id] = err;
        p.state = err ? "error" : "stopped";
        p.pid = undefined;
        p.uptime = undefined;
        tunnelOk.value[id] = false;
        delete traffic.value[id];
        if (wasRunning) {
          void fireNotify(
            err ? t("隧道异常退出") : t("隧道已断开"),
            err ? `${p.name}：${err}` : p.name,
          );
        }
      }
      delete procPid.value[id];
    });
    void listen<VersionProgressPayload>("version-progress", (e) => {
      const { version, phase, downloaded, total } = e.payload;
      const pct = total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : 0;
      installProgress.value[version] = { phase, pct };
    });
  }

  /** 从 <exe>/config/store.json 读取上次的状态；没有文件就保持空白 */
  async function load() {
    if (!inTauri()) {
      guideOpen.value = !onboarded.value;
      loaded.value = true;
      return;
    }
    try {
      const text = await invoke<string>("read_store");
      if (text && text.trim()) {
        const data = JSON.parse(text) as Partial<PersistShape>;
        const legacy = (data.version ?? 1) < 2;
        let list: Project[] = Array.isArray(data.projects) ? data.projects : [];
        // v1 的演示项目会随存档落盘，升级时按「id + 名称」精确剔除，避免误删用户自己的项目
        if (legacy) {
          const DEMO: Record<string, string> = {
            "rdp-home": "RDP 家用机",
            "vite-blog": "博客前端",
            "home-nas": "家用 NAS",
            "db-mysql": "测试库",
          };
          list = list.filter((p) => !(DEMO[p.id] && DEMO[p.id] === p.name));
        }
        if (list.length) {
          projects.value = list.map((p) => {
            const raw = p as unknown as { state: string; serviceInstalled?: boolean };
            if (raw.state === "not-installed") {
              return { ...p, state: "stopped" as Project["state"], serviceInstalled: false };
            }
            return { ...p, serviceInstalled: raw.serviceInstalled === true };
          });
          selectedId.value =
            data.selectedId && projects.value.some((p) => p.id === data.selectedId)
              ? data.selectedId
              : projects.value[0].id;
          for (const p of projects.value) {
            if (p.serviceInstalled) wantRun.value[p.id] = true;
          }
        }
        if (data.server) {
          const next = { ...data.server };
          // 203.0.113.0/24 是文档示例网段，不能当成用户真实服务器保留
          if (legacy && next.addr === "203.0.113.10") next.addr = "";
          server.value = { ...server.value, ...next };
        }
        if (data.transport) globalTransport.value = { ...globalTransport.value, ...data.transport };
        if (data.network) network.value = { ...network.value, ...data.network };
        if (data.paths) paths.value = { ...paths.value, ...data.paths };
        if (data.defaultVersion) defaultVersion.value = data.defaultVersion;
        if (data.theme) theme.value = data.theme;
        if (isLocaleCode(data.locale)) setLocale(data.locale);
        if (data.notify) {
          notify.value = {
            enabled: data.notify.enabled !== false,
            sound: data.notify.sound === true,
          };
        }
        if (data.frpsPanel) {
          frpsPanel.value = {
            enabled: data.frpsPanel.enabled === true,
            addr: typeof data.frpsPanel.addr === "string" ? data.frpsPanel.addr : "",
            port: Number(data.frpsPanel.port) || 7500,
            user: typeof data.frpsPanel.user === "string" ? data.frpsPanel.user : "admin",
            password: typeof data.frpsPanel.password === "string" ? data.frpsPanel.password : "",
          };
        }
        if (data.windowState) {
          const w = data.windowState;
          if (
            Number.isFinite(w.w) && Number.isFinite(w.h) &&
            Number.isFinite(w.x) && Number.isFinite(w.y) &&
            (w.w as number) >= 800 && (w.h as number) >= 500
          ) {
            windowState.value = {
              x: w.x,
              y: w.y,
              w: w.w,
              h: w.h,
              maximized: w.maximized === true,
            };
          }
        }
        if (typeof data.uiScale === "number") {
          uiScale.value = normalizeScale(data.uiScale);
        }
        if (data.pendingUpdate) {
          const u = data.pendingUpdate as Partial<PendingUpdate>;
          if (
            typeof u.version === "string" &&
            u.version &&
            typeof u.path === "string" &&
            u.path &&
            typeof u.assetName === "string" &&
            u.assetName &&
            typeof u.size === "number"
          ) {
            pendingUpdate.value = {
              version: u.version,
              path: u.path,
              assetName: u.assetName,
              size: u.size,
            };
          }
        }
        // v1 存档可能只留下演示项目：清掉后如果什么都没剩，就让新手引导重新出现
        onboarded.value = data.onboarded === true || (legacy && list.length > 0);
      }
    } catch (e) {
      console.warn("读取本地数据失败：", e);
    }
    // 截图/演示模式：用固定假数据铺满界面，且不落盘、不轮询
    if (MOCK) {
      projects.value = mockProjects();
      for (const p of projects.value) {
        if (p.serviceInstalled) wantRun.value[p.id] = true;
      }
      selectedId.value = projects.value[0]?.id ?? "";
      traffic.value = mockTraffic();
      projectLogs.value = mockLogs();
      Object.assign(projectErrors.value, mockErrors());
      server.value = { ...MOCK_SERVER };
      globalTransport.value = { ...MOCK_TRANSPORT };
      onboarded.value = true;
    }
    loaded.value = true;
    guideOpen.value = !onboarded.value;
    bindEvents();
    await refreshLocalVersions();
    void checkAdmin();
    void loadPlatform();
    void ensureLogs(selectedId.value);
  }

  let persistTimer: ReturnType<typeof setTimeout> | undefined;
  /** 防抖写盘，任何项目/设置变动都会落盘 */
  function persist() {
    if (MOCK || !inTauri()) return;
    // 上一次写盘超过 3 秒仍未回调时视为卡住，允许新的写入，避免永久停止保存
    if (persisting && Date.now() - persistingAt < 3000) return;
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      let json = "";
      try {
        json = JSON.stringify(snapshot());
      } catch (e) {
        console.warn("保存本地数据失败：", e);
        return;
      }
      persisting = true;
      persistingAt = Date.now();
      void invoke<string>("write_store", { json })
        .catch((e) => console.warn("保存本地数据失败：", e))
        .finally(() => {
          persisting = false;
        });
    }, 300);
  }

  watch(
    [projects, server, globalTransport, network, paths, defaultVersion, theme, onboarded, pendingUpdate, locale, uiScale],
    persist,
    { deep: true },
  );

  const releaseLoading = ref(false);
  /** 存中文原文作为 key，渲染时翻译，切换语言后提示同步更新 */
  const releaseErrorKey = ref("");
  const releaseError = computed(() => (releaseErrorKey.value ? t(releaseErrorKey.value) : ""));

  /** GitHub 拉不到时的兜底列表（都是真实发布过的版本） */
  const FALLBACK_RELEASES = [
    "0.62.0", "0.61.1", "0.61.0", "0.60.0", "0.59.0",
    "0.58.0", "0.57.0", "0.56.0", "0.55.0", "0.54.0",
    "0.53.0", "0.52.3", "0.52.2",
  ];

  function cmpVersion(a: string, b: string) {
    const pa = a.split(".").map(Number);
    const pb = b.split(".").map(Number);
    for (let i = 0; i < 3; i++) {
      const d = (pa[i] ?? 0) - (pb[i] ?? 0);
      if (d !== 0) return d;
    }
    return 0;
  }

  function isVersionInstalled(v?: string | null): boolean {
    return !!v && versionList.value.some((x) => x.version === v && x.installed);
  }

  /** 默认版本只做有效性校验：默认版本被删/不存在时清空，不自动改选其他版本 */
  function ensureDefaultVersion() {
    if (defaultVersion.value && !isVersionInstalled(defaultVersion.value)) {
      defaultVersion.value = "";
    }
  }

  /** 读本地 versions/ 目录，把「已安装」状态同步到列表 */
  async function refreshLocalVersions() {
    if (!inTauri()) return;
    try {
      const local = await invoke<{ version: string; size: number }[]>("version_list_local");
      const map = new Map(local.map((l) => [l.version, l.size]));
      for (const v of versionList.value) {
        v.installed = map.has(v.version);
        v.size = map.has(v.version) ? fmtSize(map.get(v.version) as number) : undefined;
      }
      for (const l of local) {
        if (!versionList.value.some((v) => v.version === l.version)) {
          versionList.value.push({ version: l.version, installed: true, size: fmtSize(l.size) });
        }
      }
      versionList.value.sort((a, b) => cmpVersion(b.version, a.version));
      ensureDefaultVersion();
    } catch (e) {
      console.warn("读取本地版本失败：", e);
    }
  }

  /** 从 GitHub Releases 拉真实版本列表，失败时退回内置列表 */
  async function fetchReleases() {
    if (releaseLoading.value) return;
    releaseLoading.value = true;
    releaseErrorKey.value = "";
    await refreshLocalVersions();
    const installed = new Map(
      versionList.value.filter((v) => v.installed).map((v) => [v.version, v])
    );
    let list: FrpVersion[] = [];
    try {
      const url = "https://api.github.com/repos/fatedier/frp/releases?per_page=40";
      let raw: { tag_name: string; prerelease?: boolean }[];
      if (inTauri()) {
        // 走 Rust 侧请求：支持「设置 → 网络代理」里配置的 HTTP 代理
        const text = await invoke<string>("http_get_text", {
          url,
          proxy: network.value.useProxy ? network.value.proxyUrl : null,
        });
        raw = JSON.parse(text);
      } else {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 6000);
        const res = await fetch(url, {
          signal: ctrl.signal,
          headers: { Accept: "application/vnd.github+json" },
        });
        clearTimeout(timer);
        if (!res.ok) throw new Error("HTTP " + res.status);
        raw = (await res.json()) as { tag_name: string; prerelease?: boolean }[];
      }
      list = raw
        .filter((r) => !r.prerelease)
        .map((r) => r.tag_name.replace(/^v/, ""))
        .filter((v) => /^\d+\.\d+\.\d+$/.test(v) && cmpVersion(v, "0.52.0") >= 0)
        .map((v) => ({ version: v, installed: installed.has(v), size: installed.get(v)?.size }));
    } catch {
      releaseErrorKey.value = "GitHub 不可达，显示内置版本列表";
    }
    if (list.length === 0) {
      list = FALLBACK_RELEASES.map((v) => ({
        version: v,
        installed: installed.has(v),
        size: installed.get(v)?.size,
      }));
    }
    for (const v of installed.values()) {
      if (!list.some((x) => x.version === v.version)) list.push({ ...v });
    }
    list.sort((a, b) => cmpVersion(b.version, a.version));
    versionList.value = list;
    ensureDefaultVersion();
    releaseLoading.value = false;
  }

  const versions = computed(() =>
    versionList.value.filter((v) => v.installed).map((v) => v.version)
  );

  /** 仅被项目引用、但本机版本库里没有的版本（通常来自导入的项目文件） */
  const projectVersionRefs = computed(() => {
    const known = new Set(versionList.value.map((v) => v.version));
    const map = new Map<string, number>();
    for (const p of projects.value) {
      const v = (p.version || "").trim();
      if (v && !known.has(v)) map.set(v, (map.get(v) ?? 0) + 1);
    }
    return [...map.entries()]
      .sort((a, b) => cmpVersion(b[0], a[0]))
      .map(([version, count]) => ({ version, count }));
  });

  /** 被导入项目引用到的版本：设置页里单独成行，标「外部导入」 */
  const importedVersionRefs = computed(() => {
    const map = new Map<string, number>();
    for (const p of projects.value) {
      const v = (p.version || "").trim();
      if (v && p.imported) map.set(v, (map.get(v) ?? 0) + 1);
    }
    return [...map.entries()]
      .sort((a, b) => cmpVersion(b[0], a[0]))
      .map(([version, count]) => ({ version, count }));
  });
  const importedVersions = computed(
    () => new Set(importedVersionRefs.value.map((r) => r.version)),
  );

  /** 项目版本下拉可选项：已安装版本在前，导入项目带来的版本排在后面 */
  const versionOptions = computed(() => {
    const out = [...versions.value];
    const seen = new Set(out);
    for (const v of [
      ...projectVersionRefs.value.map((r) => r.version),
      ...importedVersions.value,
    ]) {
      if (v && !seen.has(v)) {
        seen.add(v);
        out.push(v);
      }
    }
    return out;
  });
  const hasInstalledFrp = computed(() => versionList.value.some((v) => v.installed));

  const selected = computed<Project | undefined>(() =>
    projects.value.find((p) => p.id === selectedId.value)
  );

  const logs = computed<string[]>(() => projectLogs.value[selectedId.value] ?? []);

  /** 运行中的三种状态都算「在跑」，external 是其它进程在跑，单独计数 */
  function isLive(p: Project): boolean {
    return (
      p.state === "running" ||
      p.state === "starting" ||
      p.state === "waiting" ||
      p.state === "external"
    );
  }

  const counts = computed(() => {
    const base = {
      running: 0,
      waiting: 0,
      external: 0,
      stopped: 0,
      error: 0,
      total: projects.value.length,
    };
    for (const p of projects.value) {
      if (p.state === "external") base.external++;
      else if (p.state === "running") base.running++;
      else if (p.state === "starting" || p.state === "waiting") base.waiting++;
      else if (p.state === "error") base.error++;
      else base.stopped++;
    }
    return base;
  });

  /** 状态筛选 + 关键字搜索（名称 / 服务名 / 代理名 / 模板） */
  const filtered = computed<Project[]>(() => {
    let list = projects.value;
    if (filter.value === "running") list = list.filter((p) => p.state === "running");
    else if (filter.value === "waiting")
      list = list.filter((p) => p.state === "waiting" || p.state === "starting");
    else if (filter.value === "external") list = list.filter((p) => p.state === "external");
    else if (filter.value === "error") list = list.filter((p) => p.state === "error");
    else if (filter.value === "stopped")
      list = list.filter((p) => p.state === "stopped" || p.state === "not-installed");

    const q = query.value.trim().toLowerCase();
    if (q) {
      list = list.filter((p) =>
        (p.name + " " + p.serviceName + " " + p.proxy.name + " " + p.template)
          .toLowerCase()
          .includes(q)
      );
    }
    return list;
  });

  function select(id: string) {
    selectedId.value = id;
    void ensureLogs(id);
  }

  /** 进程没跑时从磁盘补历史日志，保证「最近事件」不是空的 */
  async function ensureLogs(id: string) {
    if (!id || !inTauri() || projectLogs.value[id]?.length) return;
    try {
      const lines = await invoke<string[]>("project_read_log", { id });
      if (lines.length) projectLogs.value[id] = lines;
    } catch {
      /* 没有日志文件就算了 */
    }
  }

  function setFilter(f: FilterKey) {
    filter.value = filter.value === f ? "all" : f;
  }

  function setState(id: string, state: ServiceState, extra: Partial<Project> = {}) {
    const p = projects.value.find((x) => x.id === id);
    if (p) Object.assign(p, { state, ...extra });
  }

  function cycleTheme() {
    theme.value = theme.value === "system" ? "dark" : theme.value === "dark" ? "light" : "system";
  }

  function toggleLogAutoScroll() {
    logAutoScroll.value = !logAutoScroll.value;
  }

  function setTheme(mode: ThemeMode) {
    theme.value = mode;
  }

  /** 界面缩放：只接受 100%–150%、5% 一档（1.00/1.05/…/1.50） */
  function normalizeScale(raw: unknown): number {
    const n = Number(raw);
    if (!Number.isFinite(n)) return 1;
    const clamped = Math.min(1.5, Math.max(1, n));
    return Math.round(clamped * 20) / 20;
  }

  function setUiScale(scale: number) {
    uiScale.value = normalizeScale(scale);
    persist();
  }

  function updateServer(next: ServerConfig) {
    server.value = { ...next };
  }
  function updateNetwork(next: NetworkConfig) {
    network.value = { ...next };
  }

  function updatePaths(next: AppPaths) {
    paths.value = { ...next };
  }

  function setDefaultVersion(v: string) {
    defaultVersion.value = v;
  }

  /** 某个版本被多少项目使用 —— 设置页里用来防止误删 */
  function versionUsage(v: string) {
    return projects.value.filter((p) => p.version === v).length;
  }

  // ───────────────────────── 引导 / 设置入口 ─────────────────────────
  function openGuide() {
    guideOpen.value = true;
  }
  function dismissGuide() {
    guideOpen.value = false;
    onboarded.value = true;
  }
  function markOnboarded() {
    onboarded.value = true;
    guideOpen.value = false;
  }
  function openSettings(focus: SettingsFocus = null) {
    settingsFocus.value = focus;
    settingsOpen.value = true;
    void scanExternal();
  }
  function closeSettings() {
    settingsOpen.value = false;
    settingsFocus.value = null;
  }

  /** 切换界面语言：立即生效，并显式落盘，避免依赖 watch 的时序 */
  function setAppLocale(code: string) {
    setLocale(code);
    persist();
  }

  function setPendingUpdate(next: PendingUpdate | null) {
    pendingUpdate.value = next;
  }

  function clearPendingUpdate() {
    pendingUpdate.value = null;
  }

  // ───────────────────────── 外部 FRP 扫描 ─────────────────────────
  async function scanExternal(): Promise<void> {
    if (!inTauri() || externalScanning.value) return;
    externalScanning.value = true;
    try {
      externalVersions.value = await invoke<ExternalFrp[]>("version_scan_external");
    } catch (e) {
      console.warn("扫描外部 frp 失败：", e);
      externalVersions.value = [];
    } finally {
      externalScanning.value = false;
      externalScanned.value = true;
    }
  }

  /** 把外部 frpc 复制进本程序版本库，之后就能和内置版本一样启动/装服务 */
  async function takeOverExternal(item: ExternalFrp): Promise<{ ok: boolean; reason?: string }> {
    if (!inTauri()) return { ok: false, reason: "浏览器预览无法接管本机文件" };
    try {
      await invoke<string>("version_take_over", { version: item.version, path: item.path });
      await refreshLocalVersions();
      ensureDefaultVersion();
      await scanExternal();
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: String(e) };
    }
  }

  /** 手动选择一个 frpc 文件：只探测版本，不复制；用户确认后再走 takeOverExternal */
  async function probeExternalFile(
    path: string,
  ): Promise<{ ok: boolean; item?: ExternalFrp; reason?: string }> {
    if (!inTauri()) return { ok: false, reason: "浏览器预览无法读取本机文件" };
    try {
      const item = await invoke<ExternalFrp>("version_probe_file", { path });
      return { ok: true, item };
    } catch (e) {
      return { ok: false, reason: String(e) };
    }
  }

  // ───────────────────────── 真实版本下载 ─────────────────────────
  async function installVersion(v: string): Promise<{ ok: boolean; reason?: string }> {
    if (!inTauri()) {
      const it = versionList.value.find((x) => x.version === v);
      if (it) it.installed = true;
      ensureDefaultVersion();
      if (!defaultVersion.value) defaultVersion.value = v;
      return { ok: true };
    }
    installProgress.value[v] = { phase: "connect", pct: 0 };
    try {
      await invoke<string>("version_install", {
        version: v,
        proxy: network.value.useProxy ? network.value.proxyUrl : null,
        mirror: network.value.mirror?.trim() || null,
      });
      await refreshLocalVersions();
      if (!defaultVersion.value) defaultVersion.value = v;
      installProgress.value[v] = { phase: "done", pct: 100 };
      return { ok: true };
    } catch (e) {
      delete installProgress.value[v];
      return { ok: false, reason: String(e) };
    }
  }

  async function removeVersion(v: string): Promise<{ ok: boolean; reason?: string }> {
    const used = versionUsage(v);
    if (used > 0) return { ok: false, reason: `还有 ${used} 个项目在使用 ${v}，请先在配置页改掉这些项目的版本` };
    const it = versionList.value.find((x) => x.version === v);
    if (!it || !it.installed) return { ok: false, reason: "该版本尚未安装" };
    if (inTauri()) {
      try {
        await invoke("version_remove", { version: v });
      } catch (e) {
        return { ok: false, reason: String(e) };
      }
    }
    it.installed = false;
    it.size = undefined;
    // 默认版本被删掉后不自动挑别的版本：保留「无默认版本」状态即可
    if (defaultVersion.value === v) defaultVersion.value = "";
    return { ok: true };
  }

  // ───────────────────────── 真实进程 / 服务 ─────────────────────────
  async function projectTomlText(p: Project) {
    if (p.tomlOverride?.trim()) return p.tomlOverride.trimEnd() + "\n";
    return buildToml(p, server.value, globalTransport.value);
  }

  /** 启动前先留一份配置快照，配置改坏了还能回滚 */
  async function saveBackup(id: string, toml: string) {
    if (!inTauri()) return null;
    try {
      return await invoke<{ file: string; created: boolean; count: number }>("backup_save", {
        id,
        toml,
      });
    } catch {
      return null;
    }
  }

  async function startProject(id: string): Promise<void> {
    const p = projects.value.find((x) => x.id === id);
    if (!p) return;
    if (p.serviceInstalled) {
      throw new Error(
        `该项目已安装为${platformInfo.value.serviceKind}，由服务托管运行；要改成手动启动请先「卸载服务」。`,
      );
    }
    if (externalRun.value[id]) {
      throw new Error(t("该项目已由外部 frpc 进程运行，如需由本程序接管，请先停止外部进程"));
    }
    if (!p.version) p.version = defaultVersion.value || versions.value[0] || "";
    if (!isVersionInstalled(p.version)) {
      throw new Error(
        p.version
          ? `frp ${p.version} 还没安装，请先到「设置 → FRP 版本」里安装一个`
          : "检测到 FRP 未安装，请先安装一个",
      );
    }
    wantRun.value[id] = true;
    p.state = "starting";
    waitKind.value[id] = "connecting";
    try {
      const toml = await projectTomlText(p);
      void saveBackup(id, toml);
      const info = await invoke<ProcInfo>("proc_start", {
        id,
        name: p.name,
        version: p.version,
        toml,
      });
      p.state = "starting";
      // 下一轮轮询再细分：隧道通了且本机服务可达才是 running，否则 waiting
      p.pid = info.pid ?? undefined;
      p.uptime = t("刚刚");
      p.updatedAt = nowText();
      clearProjectError(id);
      if (info.pid) procPid.value[id] = info.pid;
    } catch (e) {
      wantRun.value[id] = false;
      p.state = "error";
      setProjectError(id, String(e).replace(/^Error:\s*/, ""));
      throw e;
    }
  }

  async function stopProject(id: string): Promise<void> {
    const p = projects.value.find((x) => x.id === id);
    if (!p) return;
    if (externalRun.value[id]) {
      throw new Error(t("该项目由外部 frpc 进程运行，请到对应的服务或终端里停止它"));
    }
    // 先标记停止，避免 frpc-exit 事件把手动停止误判成「断线」
    wantRun.value[id] = false;
    p.state = "stopped";
    p.pid = undefined;
    p.uptime = undefined;
    tunnelOk.value[id] = false;
    delete procPid.value[id];
    delete localReady.value[id];
    delete localCheckAt[id];
    delete downCheckAt[id];
    delete waitKind.value[id];
    delete traffic.value[id];
    if (inTauri()) {
      await invoke("proc_stop", { id }).catch(() => undefined);
    }
  }

  async function restartProject(id: string): Promise<void> {
    await stopProject(id);
    await startProject(id);
  }

  /** 安装为服务：Windows 注册 SCM 服务，macOS 写 launchd LaunchAgent */
  async function installService(id: string): Promise<void> {
    const p = projects.value.find((x) => x.id === id);
    if (!p) return;
    if (!p.version) p.version = defaultVersion.value || versions.value[0] || "";
    if (!isVersionInstalled(p.version)) {
      throw new Error(
        p.version
          ? `frp ${p.version} 还没安装，请先到「设置 → FRP 版本」里安装一个`
          : "检测到 FRP 未安装，请先安装一个",
      );
    }
    const toml = await projectTomlText(p);
    if (inTauri()) {
      await invoke("project_write_toml", { id, toml });
      await invoke("service_install", {
        name: p.serviceName,
        display: p.serviceName,
        description: `FRP Tunnel · ${p.name}`,
        id,
        version: p.version,
      });
    }
    p.serviceInstalled = true;
    wantRun.value[id] = true;
    p.state = "running";
    p.updatedAt = nowText();
  }

  async function uninstallService(id: string): Promise<void> {
    const p = projects.value.find((x) => x.id === id);
    if (!p) return;
    if (inTauri()) {
      await invoke("service_uninstall", { name: p.serviceName, id: p.id });
    }
    p.serviceInstalled = false;
    wantRun.value[id] = false;
    p.state = "stopped";
    p.pid = undefined;
    p.uptime = undefined;
  }

  /** 删除项目：先停进程，再删 projects/<id> 整目录（frpc.toml + 日志） */
  async function deleteProject(id: string): Promise<void> {
    const idx = projects.value.findIndex((x) => x.id === id);
    if (idx < 0) return;
    const p = projects.value[idx];
    if (p.serviceInstalled) {
      throw new Error("该项目已安装为服务，请先卸载服务再删除。");
    }
    // 外部进程不归本程序管：只从列表移除，不尝试停止
    if (isLive(p) && p.state !== "external") {
      await stopProject(id);
    }
    // 外部导入的项目只从本程序移除：磁盘上的 frpc.toml 与日志属于外部文件，不能删
    if (inTauri() && p.imported !== true) {
      await invoke("project_delete", { id });
    }
    projects.value.splice(idx, 1);
    delete projectLogs.value[id];
    delete tunnelOk.value[id];
    delete procPid.value[id];
    delete projectErrors.value[id];
    delete localReady.value[id];
    delete localCheckAt[id];
    delete traffic.value[id];
    delete externalRun.value[id];
    delete externalService.value[id];
    delete waitKind.value[id];
    delete downCheckAt[id];
    delete wantRun.value[id];
    if (selectedId.value === id) {
      const next = projects.value[Math.min(idx, projects.value.length - 1)];
      selectedId.value = next?.id ?? "";
      if (next) void ensureLogs(next.id);
    }
  }

  function sameServer(a: ServerConfig, b: ServerConfig): boolean {
    return (
      a.addr === b.addr &&
      a.port === b.port &&
      a.protocol === b.protocol &&
      a.tls === b.tls &&
      a.authMethod === b.authMethod &&
      a.token === b.token
    );
  }

  function sameTransport(a: TransportConfig, b: TransportConfig): boolean {
    return (
      a.tcpMux === b.tcpMux &&
      a.poolCount === b.poolCount &&
      a.heartbeatInterval === b.heartbeatInterval
    );
  }

  /** 导入用户已有的 frpc.toml；一条代理生成一个项目，文件本身不改动 */
  async function importFrpcToml(
    path: string,
    versionOverride?: string,
    importedFlag = true,
  ): Promise<{
    ok: boolean;
    reason?: string;
    count?: number;
    names?: string[];
    warnings?: string[];
    skipped?: number;
  }> {
    if (!inTauri()) return { ok: false, reason: "浏览器预览无法读取本机 frpc.toml" };
    let cfg: ImportedFrpc;
    try {
      cfg = await invoke<ImportedFrpc>("project_import_toml", { path });
    } catch (e) {
      return { ok: false, reason: String(e) };
    }
    if (!cfg.proxies.length) return { ok: false, reason: "frpc.toml 里没有可导入的代理" };

    const cfgServer: ServerConfig = {
      addr: cfg.serverAddr,
      port: cfg.serverPort,
      protocol: cfg.protocol,
      tls: cfg.tls,
      authMethod: cfg.authMethod,
      token: cfg.token,
    };
    const cfgTransport: TransportConfig = {
      tcpMux: cfg.tcpMux,
      poolCount: cfg.poolCount,
      heartbeatInterval: cfg.heartbeatInterval,
    };
    const ownServer = sameServer(cfgServer, server.value) ? null : cfgServer;
    const ownTransport = sameTransport(cfgTransport, globalTransport.value) ? null : cfgTransport;
    const version = versionOverride || defaultVersion.value || versions.value[0] || "";
    const added: Project[] = [];
    const warnings: string[] = [];
    let skipped = 0;

    // 导入的项目统一先落到「空白项目」，之后可以在配置页重新选择类型
    const tpl = templateByKey("blank");
    if (!tpl) return { ok: false, reason: "缺少「空白项目」模板" };

    for (const src of cfg.proxies) {
      const templateKey = "blank";
      const name = src.name.trim() || `导入项目 ${added.length + 1}`;
      const proxy: ProxyConfig = {
        name,
        type: src.type,
        localIP: src.localIP || "127.0.0.1",
        localPort: src.localPort,
      };
      if ((src.type === "tcp" || src.type === "udp") && src.remotePort) {
        proxy.remotePort = src.remotePort;
      }
      if (src.customDomains.length) {
        proxy.customDomain = src.customDomains[0];
        if (src.customDomains.length > 1) {
          warnings.push(`「${name}」有 ${src.customDomains.length} 个域名，只保留了 ${src.customDomains[0]}`);
        }
      }
      if (src.subdomain) proxy.subdomain = src.subdomain;
      if (src.hostHeader) proxy.hostHeader = src.hostHeader;
      if (src.httpUser) proxy.httpUser = src.httpUser;
      if (src.httpPassword) proxy.httpPassword = src.httpPassword;
      if (src.secretKey) proxy.secretKey = src.secretKey;

      // 同一服务器 + 同一代理名已经存在，就不再重复建项目
      const dup = projects.value.find(
        (x) =>
          x.proxy.name === name &&
          serverOf(x).addr === cfgServer.addr &&
          serverOf(x).port === cfgServer.port,
      );
      if (dup) {
        skipped++;
        continue;
      }

      const item: Project = {
        id: `${templateKey}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        name,
        template: tpl.name,
        templateKey: tpl.key,
        icon: TEMPLATE_ICONS[tpl.key] ?? "file",
        color: PROJECT_COLORS[(projects.value.length + added.length) % PROJECT_COLORS.length],
        proxy,
        serviceName: `FRP Tunnel · ${name}`,
        version,
        imported: importedFlag,
        origin: importedFlag ? path : undefined,
        state: "stopped",
        updatedAt: "刚刚",
        server: ownServer ? { ...ownServer } : null,
        transport: ownTransport ? { ...ownTransport } : null,
      };
      projects.value.push(item);
      added.push(item);
    }

    if (!added.length) {
      if (skipped) return { ok: true, count: 0, skipped, names: [], warnings };
      return { ok: false, reason: "没有导入任何项目" };
    }
    selectedId.value = added[0].id;
    markOnboarded();
    return {
      ok: true,
      count: added.length,
      skipped,
      names: added.map((p) => p.name),
      warnings,
    };
  }

  /** 数据目录绝对路径：启动后取一次，状态栏展示与「打开所在位置」用 */
  async function loadPathsInfo(): Promise<void> {
    if (!inTauri()) return;
    try {
      pathsInfo.value = await invoke<PathsInfo>("paths_info");
    } catch (e) {
      console.warn("读取数据目录失败：", e);
    }
  }

  /** 导入离线包：把本机 frpc 复制进版本库（等同安装），同目录 frpc.toml 一并按新建项目流程导入 */
  async function importOfflinePackage(
    path: string,
  ): Promise<{ ok: boolean; reason?: string; version?: string; toml?: string }> {
    if (!inTauri()) return { ok: false, reason: "浏览器预览无法读取本机文件" };
    let pkg: ImportedPackage;
    try {
      pkg = await invoke<ImportedPackage>("version_import_package", { path });
    } catch (e) {
      return { ok: false, reason: String(e) };
    }
    await refreshLocalVersions();
    if (!defaultVersion.value) defaultVersion.value = pkg.version;
    persist();
    // 同目录的 frpc.toml 不在这里顺手建项目：那会绕开「扫描本机 / 导入项目」的查重，
    // 导致同一个配置导入两次出现两个项目。这里只返回路径，由调用方提示用户。
    return { ok: true, version: pkg.version, toml: pkg.toml ?? undefined };
  }

  // ───────────────────────── 扫描本机 frpc.toml ─────────────────────────
  function openTomlScan(): void {
    tomlScanOpen.value = true;
  }

  function closeTomlScan(): void {
    tomlScanOpen.value = false;
  }

  async function scanLocalToml(): Promise<void> {
    if (!inTauri() || tomlScanning.value) return;
    tomlScanning.value = true;
    try {
      tomlCandidates.value = await invoke<TomlCandidate[]>("scan_local_toml");
    } catch (e) {
      console.warn("扫描本机 frpc.toml 失败：", e);
      tomlCandidates.value = [];
    } finally {
      tomlScanning.value = false;
    }
  }

  /** 只扫描指定目录，把结果并入当前列表（弹窗里的「选择目录…」） */
  async function scanTomlDir(dir: string): Promise<number> {
    if (!inTauri()) return 0;
    tomlScanning.value = true;
    try {
      const found = await invoke<TomlCandidate[]>("scan_toml_dir", { dir });
      const seen = new Set(tomlCandidates.value.map((c) => c.path));
      const merged = [...tomlCandidates.value];
      for (const c of found) {
        if (!seen.has(c.path)) {
          seen.add(c.path);
          merged.push(c);
        }
      }
      merged.sort((a, b) => b.modified - a.modified);
      tomlCandidates.value = merged;
      return found.length;
    } catch (e) {
      console.warn("扫描目录失败：", e);
      return 0;
    } finally {
      tomlScanning.value = false;
    }
  }

  /** 把扫描到的 frpc.toml 逐个走「导入项目」流程 */
  /** 已导入过的 frpc.toml 路径（统一成 / 小写后比较，避免同一个文件重复建项目） */
  const importedTomlPaths = computed(() => {
    const set = new Set<string>();
    for (const p of projects.value) {
      if (p.origin) set.add(p.origin.replace(/\\/g, "/").toLowerCase());
    }
    return set;
  });

  function isTomlImported(path: string): boolean {
    return importedTomlPaths.value.has(path.replace(/\\/g, "/").toLowerCase());
  }

  async function importTomlFiles(
    paths: string[],
  ): Promise<{ projects: number; failed: string[]; skipped: number }> {
    tomlImporting.value = true;
    let projects = 0;
    let skipped = 0;
    const failed: string[] = [];
    try {
      for (const path of paths) {
        if (isTomlImported(path)) {
          skipped++;
          continue;
        }
        const r = await importFrpcToml(path);
        if (r.ok) {
          projects += r.count ?? 0;
          skipped += r.skipped ?? 0;
        } else failed.push(path);
      }
    } finally {
      tomlImporting.value = false;
    }
    return { projects, failed, skipped };
  }

  // ───────────────────────── 配置导入 / 导出 ─────────────────────────
  const CONFIG_SCHEMA = "frp-tunnel-manager/config";
  const CONFIG_VERSION = 1;
  const CONFIG_PROTOCOLS = ["kcp", "tcp", "quic", "ws"] as const;
  const CONFIG_PROXY_TYPES = ["tcp", "udp", "http", "https", "stcp", "xtcp", "sudp"] as const;
  const CONFIG_AUTH_METHODS = ["token", "none"] as const;
  const CONFIG_THEMES = ["system", "dark", "light"] as const;

  function isRecord(v: unknown): v is Record<string, unknown> {
    return typeof v === "object" && v !== null && !Array.isArray(v);
  }

  function readText(v: unknown, fallback = ""): string {
    return typeof v === "string" ? v : fallback;
  }

  function readInt(v: unknown, fallback: number, min: number, max: number): number {
    const n = typeof v === "number" ? v : Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.trunc(n)));
  }

  function readBool(v: unknown, fallback: boolean): boolean {
    return typeof v === "boolean" ? v : fallback;
  }

  function readOneOf<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
    return typeof v === "string" && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
  }

  function readServer(v: unknown, base: ServerConfig): ServerConfig {
    const r = isRecord(v) ? v : {};
    return {
      addr: readText(r.addr, base.addr).trim(),
      port: readInt(r.port, base.port, 1, 65535),
      protocol: readOneOf(r.protocol, CONFIG_PROTOCOLS, base.protocol),
      tls: readBool(r.tls, base.tls),
      authMethod: readOneOf(r.authMethod, CONFIG_AUTH_METHODS, base.authMethod),
      token: readText(r.token, base.token),
    };
  }

  function readTransport(v: unknown, base: TransportConfig): TransportConfig {
    const r = isRecord(v) ? v : {};
    return {
      tcpMux: readBool(r.tcpMux, base.tcpMux),
      poolCount: readInt(r.poolCount, base.poolCount, 0, 1024),
      heartbeatInterval: readInt(r.heartbeatInterval, base.heartbeatInterval, 0, 3600),
    };
  }

  function readProxy(v: unknown, fallbackName: string): Project["proxy"] | string {
    const r = isRecord(v) ? v : {};
    const localPort = Number(r.localPort);
    if (!Number.isInteger(localPort) || localPort < 1 || localPort > 65535) {
      return "本地端口必须是 1–65535 的整数";
    }
    const proxy: Project["proxy"] = {
      name: readText(r.name, fallbackName).trim() || fallbackName,
      type: readOneOf(r.type, CONFIG_PROXY_TYPES, "tcp"),
      localIP: readText(r.localIP, "127.0.0.1").trim() || "127.0.0.1",
      localPort,
    };
    const remotePort = Number(r.remotePort);
    if (Number.isInteger(remotePort) && remotePort >= 1 && remotePort <= 65535) {
      proxy.remotePort = remotePort;
    }
    for (const key of ["customDomain", "subdomain", "hostHeader", "httpUser", "httpPassword", "secretKey"] as const) {
      const val = readText(r[key]).trim();
      if (val) proxy[key] = val;
    }
    return proxy;
  }

  function readProject(v: unknown, index: number): Project | string {
    const where = `第 ${index + 1} 个项目`;
    if (!isRecord(v)) return `${where}格式不正确`;
    const id = readText(v.id).trim();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || ["__proto__", "prototype", "constructor"].includes(id)) {
      return `${where}的 id 不合法`;
    }
    const name = readText(v.name).trim();
    if (!name) return `${where}缺少名称`;
    const proxy = readProxy(v.proxy, name);
    if (typeof proxy === "string") return `${where}：${proxy}`;
    const project: Project = {
      id,
      name,
      template: readText(v.template, "自定义").trim() || "自定义",
      templateKey: readText(v.templateKey, "blank").trim() || "blank",
      icon: readText(v.icon, "file").trim() || "file",
      proxy,
      serviceName: readText(v.serviceName, `FRP Tunnel · ${name}`).trim() || `FRP Tunnel · ${name}`,
      version: readText(v.version).trim(),
      state: "stopped",
      updatedAt: readText(v.updatedAt, nowText()),
    };
    const color = readText(v.color).trim();
    if (color) project.color = color;
    if (v.imported === true) project.imported = true;
    if (v.server !== undefined && v.server !== null) {
      if (!isRecord(v.server)) return `${where}的服务器配置格式不正确`;
      project.server = readServer(v.server, server.value);
    } else {
      project.server = null;
    }
    if (v.transport !== undefined && v.transport !== null) {
      if (!isRecord(v.transport)) return `${where}的传输配置格式不正确`;
      project.transport = readTransport(v.transport, globalTransport.value);
    } else {
      project.transport = null;
    }
    if (v.optim !== undefined && v.optim !== null) {
      if (!isRecord(v.optim)) return `${where}的优化项格式不正确`;
      const optim: Record<string, boolean | number> = {};
      for (const [key, val] of Object.entries(v.optim)) {
        if (typeof val === "boolean") optim[key] = val;
        else if (typeof val === "number" && Number.isFinite(val)) optim[key] = val;
      }
      project.optim = optim;
    }
    return project;
  }

  /** 解析配置文件；只保留受支持的字段，并把运行状态重置为停止 */
  function parseConfigText(text: string): ConfigParseResult {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { ok: false, reason: "不是有效的 JSON 文件" };
    }
    if (!isRecord(parsed)) return { ok: false, reason: "配置文件内容不是一个对象" };
    if (parsed.schema !== undefined && parsed.schema !== CONFIG_SCHEMA) {
      return { ok: false, reason: "不是 FRP Tunnel Manager 的配置文件" };
    }
    if (parsed.schema === CONFIG_SCHEMA && parsed.version !== CONFIG_VERSION) {
      return { ok: false, reason: `不支持的配置版本：${String(parsed.version)}` };
    }
    const payload = isRecord(parsed.data) ? parsed.data : parsed;
    if (!Array.isArray(payload.projects)) return { ok: false, reason: "配置文件里缺少项目列表" };
    if (payload.projects.length > 200) return { ok: false, reason: "项目数量超过 200，已取消导入" };

    const list: Project[] = [];
    const ids = new Set<string>();
    for (let i = 0; i < payload.projects.length; i++) {
      const item = readProject(payload.projects[i], i);
      if (typeof item === "string") return { ok: false, reason: item };
      if (ids.has(item.id)) return { ok: false, reason: `项目 id 重复：${item.id}` };
      ids.add(item.id);
      list.push(item);
    }

    const rawPaths = isRecord(payload.paths) ? payload.paths : {};
    const rawNetwork = isRecord(payload.network) ? payload.network : {};
    const selected = readText(payload.selectedId).trim();
    return {
      ok: true,
      count: list.length,
      names: list.slice(0, 5).map((p) => p.name),
      data: {
        projects: list,
        selectedId: ids.has(selected) ? selected : (list[0]?.id ?? ""),
        server: readServer(payload.server, server.value),
        transport: readTransport(payload.transport, globalTransport.value),
        network: {
          useProxy: readBool(rawNetwork.useProxy, network.value.useProxy),
          proxyUrl: readText(rawNetwork.proxyUrl, network.value.proxyUrl).trim(),
          mirror: readText(rawNetwork.mirror, network.value.mirror).trim(),
        },
        paths: {
          projects: readText(rawPaths.projects, paths.value.projects).trim() || paths.value.projects,
          config: readText(rawPaths.config, paths.value.config).trim() || paths.value.config,
        },
        defaultVersion: readText(payload.defaultVersion, defaultVersion.value).trim(),
        theme: readOneOf(payload.theme, CONFIG_THEMES, theme.value),
      },
    };
  }

  /** 导出当前配置；项目里的运行状态与 pid 等一律不写出去 */
  function exportConfigJson(): string {
    const data: ConfigData = {
      projects: projects.value.map((p) => ({
        ...p,
        state: "stopped",
        pid: undefined,
        uptime: undefined,
        trafficIn: undefined,
        trafficOut: undefined,
        serviceInstalled: false,
      })),
      selectedId: selectedId.value,
      server: { ...server.value },
      transport: { ...globalTransport.value },
      network: { ...network.value },
      paths: { ...paths.value },
      defaultVersion: defaultVersion.value,
      theme: theme.value,
    };
    return JSON.stringify(
      { schema: CONFIG_SCHEMA, version: CONFIG_VERSION, exportedAt: new Date().toISOString(), data },
      null,
      2,
    );
  }

  /** 应用已经解析、校验过的配置；调用方需要先停止正在运行的项目 */
  async function applyConfigData(data: ConfigData): Promise<ConfigApplyResult> {
    if (projects.value.some((p) => p.serviceInstalled)) {
      return { ok: false, reason: "当前有已安装为服务的项目，请先卸载服务再导入配置。" };
    }
    if (
      projects.value.some(
        (p) => isLive(p),
      )
    ) {
      return { ok: false, reason: "请先停止正在运行的项目，再导入配置。" };
    }
    projects.value = data.projects.map((p) => ({
      ...p,
      state: "stopped",
      serviceInstalled: false,
      pid: undefined,
      uptime: undefined,
      trafficIn: undefined,
      trafficOut: undefined,
    }));
    selectedId.value = projects.value.some((p) => p.id === data.selectedId)
      ? data.selectedId
      : (projects.value[0]?.id ?? "");
    server.value = { ...data.server };
    globalTransport.value = { ...data.transport };
    network.value = { ...data.network };
    paths.value = { ...data.paths };
    defaultVersion.value = data.defaultVersion;
    theme.value = data.theme;
    projectLogs.value = {};
    tunnelOk.value = {};
    procPid.value = {};
    onboarded.value = true;
    guideOpen.value = false;
    await refreshLocalVersions();
    ensureDefaultVersion();
    if (selectedId.value) void ensureLogs(selectedId.value);
    persist();
    return { ok: true, count: projects.value.length };
  }

  // ───────────────────────── 轮询：真实状态 + 延迟 / 流量采样 ─────────────────────────
  /** 曲线最多保留的采样点 */
  const TRAFFIC_SAMPLES = 60;
  /** frps 面板上次的累计流量，用于算实时速率 */
  const panelCache = new Map<string, { tin: number; tout: number; at: number }>();
  let pollBusy = false;
  /** 外部进程扫描比较贵（要起一次 powershell），最多 8 秒一次 */
  let externalScanAt = 0;

  function trafficOf(id: string): TrafficState {
    return (
      traffic.value[id] ??
      (traffic.value[id] = {
        todayIn: 0,
        todayOut: 0,
        conns: 0,
        rtt: 0,
        inRate: 0,
        outRate: 0,
        source: "rtt",
        samples: [],
        updatedAt: Date.now(),
      })
    );
  }

  function serverOf(p: Project): ServerConfig {
    return p.server ?? server.value;
  }

  /** 读 frpc 的 admin API，判断隧道是否真的连上服务器 */
  async function checkTunnelAt(p: Project, port: number): Promise<boolean> {
    try {
      const raw = await invoke<string>("frpc_status", { port });
      let status = "";
      try {
        status = String((JSON.parse(raw) as { status?: string }).status ?? "");
      } catch {
        status = /"status"\s*:\s*"([a-z]+)"/.exec(raw)?.[1] ?? "";
      }
      const ok = status === "running";
      tunnelOk.value[p.id] = ok;
      if (!ok && status === "error") p.state = "error";
      return ok;
    } catch {
      tunnelOk.value[p.id] = false;
      return false;
    }
  }

  function checkTunnel(p: Project): Promise<boolean> {
    return checkTunnelAt(p, adminPort(p.id));
  }

  /**
   * 本机代理目标：udp/sudp 没法用 TCP 判断，直接视为就绪；
   * 其余类型都转发到 localIP:localPort，用一次 TCP 连接确认本机服务是否已经起来。
   */
  function localTargetOf(p: Project): { host: string; port: number } | null {
    const proxy = p.proxy;
    if (!proxy || !proxy.localPort) return null;
    if (proxy.type === "udp" || proxy.type === "sudp") return null;
    const raw = (proxy.localIP || "").trim();
    const host = !raw || raw === "0.0.0.0" || raw === "::" || raw === "[::]" ? "127.0.0.1" : raw;
    return { host, port: proxy.localPort };
  }

  async function probeLocal(p: Project): Promise<boolean> {
    const target = localTargetOf(p);
    if (!target) return true;
    try {
      const r = await invoke<TcpProbe>("tcp_probe", {
        host: target.host,
        port: target.port,
        timeoutMs: 700,
      });
      return r.ok;
    } catch {
      return false;
    }
  }

  /** 本机端口探测（3 秒节流）；udp/sudp 没有可探目标时返回 null */
  async function peerLocal(p: Project): Promise<boolean | null> {
    if (!localTargetOf(p)) return null;
    const now = Date.now();
    if (now - (localCheckAt[p.id] ?? 0) > 3000) {
      localReady.value[p.id] = await probeLocal(p);
      localCheckAt[p.id] = now;
    }
    return localReady.value[p.id] ?? false;
  }

  function waitTarget(p: Project): string {
    const target = localTargetOf(p);
    return target ? `${target.host}:${target.port}` : t("本机服务");
  }

  /** 黄灯「等待中」的原因：鼠标悬停与详情页共用一句话 */
  function waitText(p: Project): string {
    switch (waitKind.value[p.id]) {
      case "local":
        return t("frpc 已连接，但本地服务未启动（{target} 没有监听）", { target: waitTarget(p) });
      case "no-frpc":
        return t("本地服务已在监听（{target}），但 frpc 未运行", { target: waitTarget(p) });
      case "external-local":
        return t("外部 frpc 正在运行，但本地服务未启动（{target} 没有监听）", { target: waitTarget(p) });
      default:
        return t("frpc 已启动，还没连上服务器（检查服务器地址、token 与网络）");
    }
  }

  /** 进程/服务没在跑：本机端口在监听也算「等待中」，而不是「已停止」 */
  async function settleDownState(p: Project): Promise<void> {
    // 从没启动过、也没装成服务的项目（比如只填了名字/端口）：本机端口在听也跟它无关，就是「已停止」
    if (!wantRun.value[p.id]) {
      p.state = "stopped";
      delete waitKind.value[p.id];
      return;
    }
    if (projectErrors.value[p.id]) {
      p.state = "error";
      delete waitKind.value[p.id];
      return;
    }
    const ready = await peerLocal(p);
    if (ready) {
      p.state = "waiting";
      waitKind.value[p.id] = "no-frpc";
    } else {
      p.state = "stopped";
      delete waitKind.value[p.id];
    }
  }

  /** 进程在跑之后细分：隧道没通 → 等待中；隧道通了但本地服务没起 → 等待中 */
  async function settleLiveState(p: Project, tunneled: boolean): Promise<void> {
    if (!tunneled) {
      p.state = "starting";
      waitKind.value[p.id] = "connecting";
      return;
    }
    const ready = await peerLocal(p);
    if (ready !== false) {
      p.state = "running";
      delete waitKind.value[p.id];
    } else {
      p.state = "waiting";
      waitKind.value[p.id] = "local";
    }
  }

  /** 手动进程：进程还活着吗 + 隧道连上了吗 */
  async function refreshProcState(p: Project): Promise<void> {
    if (!isLive(p)) return;
    const info = await invoke<ProcInfo>("proc_info", { id: p.id });
    if (!info.running) {
      // 进程没了：frpc-exit 事件通常已把真实原因写进 projectErrors
      p.pid = undefined;
      p.uptime = undefined;
      tunnelOk.value[p.id] = false;
      delete traffic.value[p.id];
      await settleDownState(p);
      return;
    }
    p.pid = info.pid ?? p.pid;
    p.uptime = info.uptime ? formatUptime(info.uptime) : "刚刚";
    const tunneled = await checkTunnel(p);
    await settleLiveState(p, tunneled);
  }

  /** 服务托管：以前这里直接 continue，状态永远停在「安装那一刻」 */
  async function refreshServiceState(p: Project): Promise<void> {
    const st = await invoke<{ installed: boolean; running: boolean }>("service_state", {
      name: p.serviceName,
      id: p.id,
    });
    if (!st.installed) {
      p.serviceInstalled = false;
      p.pid = undefined;
      p.uptime = undefined;
      tunnelOk.value[p.id] = false;
      delete traffic.value[p.id];
      await settleDownState(p);
      return;
    }
    p.serviceInstalled = true;
    if (!st.running) {
      p.pid = undefined;
      p.uptime = undefined;
      tunnelOk.value[p.id] = false;
      delete traffic.value[p.id];
      await settleDownState(p);
      return;
    }
    p.uptime = t("服务托管");
    const tunneled = await checkTunnel(p);
    await settleLiveState(p, tunneled);
  }

  /**
   * 外部导入的项目：本程序可能从没拉起过它，但本机的服务或别的 frpc 进程
   * 其实已经在跑这份配置，按 进程 → 服务 → 其它 frpc 进程 的顺序确认。
   */
  async function refreshImportedState(p: Project): Promise<void> {
    const info = await invoke<ProcInfo>("proc_info", { id: p.id });
    if (info.running) {
      p.state = "starting";
      p.pid = info.pid ?? p.pid;
      p.uptime = info.uptime ? formatUptime(info.uptime) : t("刚刚");
      delete externalRun.value[p.id];
      const tunneled = await checkTunnel(p);
      await settleLiveState(p, tunneled);
      return;
    }
    if (p.serviceName) {
      try {
        const st = await invoke<{ installed: boolean; running: boolean }>("service_state", {
          name: p.serviceName,
          id: p.id,
        });
        if (st.installed) {
          p.serviceInstalled = true;
          p.state = st.running ? "starting" : "stopped";
          p.pid = undefined;
          p.uptime = st.running ? t("服务托管") : undefined;
          delete externalRun.value[p.id];
          if (st.running) {
            const tunneled = await checkTunnel(p);
            await settleLiveState(p, tunneled);
          } else tunnelOk.value[p.id] = false;
          return;
        }
      } catch {
        /* 服务查询失败就继续看外部进程 */
      }
    }
    const srv = serverOf(p);
    const name = (p.proxy.name || "").trim();
    const hit = externalFrpc.value.find(
      (e) => e.serverAddr === srv.addr && e.serverPort === srv.port && e.proxyNames.includes(name),
    );
    if (hit) {
      p.state = "external";
      p.pid = hit.pid;
      p.uptime = t("外部进程");
      externalRun.value[p.id] = true;
      externalService.value[p.id] = hit.service ?? "";
      if (hit.adminPort) await checkTunnelAt(p, hit.adminPort);
      else tunnelOk.value[p.id] = true;
      const ready = await peerLocal(p);
      if (ready === false) waitKind.value[p.id] = "external-local";
      else delete waitKind.value[p.id];
      return;
    }
    delete externalRun.value[p.id];
    delete externalService.value[p.id];
    p.pid = undefined;
    p.uptime = undefined;
    tunnelOk.value[p.id] = false;
    delete traffic.value[p.id];
    await settleDownState(p);
  }

  /** frps 面板：只有用户填了面板地址才查询真实流量（frpc 本身没有流量指标） */
  async function refreshPanelStats(live: Project[]): Promise<void> {
    const panel = frpsPanel.value;
    if (!panel.enabled || !panel.addr || !live.length) return;
    const kinds = [...new Set(live.map((p) => p.proxy.type))];
    const byName = new Map<string, { tin: number; tout: number; conns: number }>();
    for (const kind of kinds) {
      try {
        const raw = await invoke<string>("frps_proxy_stats", {
          addr: panel.addr,
          port: panel.port,
          user: panel.user,
          password: panel.password,
          kind,
        });
        const proxies = (JSON.parse(raw) as { proxies?: Array<Record<string, unknown>> }).proxies ?? [];
        for (const it of proxies) {
          const name = String(it.name ?? "");
          if (!name) continue;
          byName.set(name, {
            tin: Number(it.todayTrafficIn) || 0,
            tout: Number(it.todayTrafficOut) || 0,
            conns: Number(it.curConns) || 0,
          });
        }
      } catch {
        /* 面板不可用就退回延迟曲线 */
      }
    }
    const now = Date.now();
    for (const p of live) {
      const hit = byName.get(p.proxy.name);
      if (!hit) continue;
      const st = trafficOf(p.id);
      const prev = panelCache.get(p.id);
      if (prev) {
        const dt = Math.max(1, (now - prev.at) / 1000);
        st.inRate = Math.max(0, (hit.tin - prev.tin) / dt);
        st.outRate = Math.max(0, (hit.tout - prev.tout) / dt);
      }
      panelCache.set(p.id, { tin: hit.tin, tout: hit.tout, at: now });
      st.source = "panel";
      st.todayIn = hit.tin;
      st.todayOut = hit.tout;
      st.conns = hit.conns;
      st.updatedAt = now;
    }
  }

  /** 服务器往返延迟：每个项目每个轮询周期测一次 TCP 连接耗时 */
  async function probeLatency(p: Project): Promise<void> {
    const srv = serverOf(p);
    if (!srv.addr) return;
    const st = trafficOf(p.id);
    try {
      const r = await invoke<TcpProbe>("tcp_probe", {
        host: srv.addr,
        port: srv.port,
        timeoutMs: 2500,
      });
      st.rtt = r.ok ? r.ms : 0;
    } catch {
      st.rtt = 0;
    }
    st.updatedAt = Date.now();
    st.samples.push({
      t: st.updatedAt,
      rtt: st.rtt,
      inRate: st.inRate ?? 0,
      outRate: st.outRate ?? 0,
    });
    if (st.samples.length > TRAFFIC_SAMPLES) {
      st.samples.splice(0, st.samples.length - TRAFFIC_SAMPLES);
    }
  }

  /** 轮询：进程 / 服务是否还活着 + 隧道是否真的连上 + 延迟/流量采样 */
  async function pollOnce() {
    if (MOCK || !inTauri() || pollBusy) return;
    pollBusy = true;
    try {
      // 外部导入的项目：本机可能已有别的 frpc 进程在跑这份配置
      if (!projects.value.some((p) => p.imported && !p.serviceInstalled)) {
        externalFrpc.value = [];
      } else if (Date.now() - externalScanAt > 8000) {
        externalScanAt = Date.now();
        try {
          externalFrpc.value = await invoke<ExternalFrpc[]>("find_external_frpc");
        } catch {
          externalFrpc.value = [];
        }
      }
      for (const p of projects.value) {
        try {
          if (p.serviceInstalled) await refreshServiceState(p);
          else if (p.imported) await refreshImportedState(p);
          else await refreshProcState(p);
        } catch {
          /* 单个项目的探测失败不影响其它项目 */
        }
      }
      // 未运行的项目也探一下本机端口：本地服务在跑而 frpc 没起，同样算「等待中」
      for (const p of projects.value) {
        if (isLive(p) || p.state === "error") continue;
        if (!wantRun.value[p.id]) continue;
        if (!localTargetOf(p)) continue;
        const downSrv = serverOf(p);
        if (!downSrv || !downSrv.addr.trim() || !isVersionInstalled(p.version)) continue;
        if (Date.now() - (downCheckAt[p.id] ?? 0) < 10000) continue;
        downCheckAt[p.id] = Date.now();
        try {
          await settleDownState(p);
        } catch {
          /* 探测失败按已停止处理 */
        }
      }
      const live = projects.value.filter(
        (p) => isLive(p),
      );
      if (frpsPanel.value.enabled) await refreshPanelStats(live);
      for (const p of live) {
        if (!frpsPanel.value.enabled) {
          const st = trafficOf(p.id);
          st.source = "rtt";
          st.todayIn = 0;
          st.todayOut = 0;
          st.conns = tunnelOk.value[p.id] ? 1 : 0;
        }
        await probeLatency(p);
      }
      // 已停止的项目不再保留采样，避免内存里越积越多
      for (const id of Object.keys(traffic.value)) {
        const p = projects.value.find((x) => x.id === id);
        if (!p || (!isLive(p)))
          delete traffic.value[id];
      }
    } finally {
      pollBusy = false;
    }
  }

  function startPolling() {
    if (!inTauri() || pollTimer) return;
    void pollOnce();
    pollTimer = setInterval(() => void pollOnce(), 2500);
  }

  function stopPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = undefined;
  }

  async function loadProjectLogs(id: string) {
    if (!inTauri()) return;
    try {
      const lines = await invoke<string[]>("proc_logs", { id });
      if (lines.length) projectLogs.value[id] = lines.slice(-800);
    } catch {
      /* ignore */
    }
  }

  // ───────────────────────── 项目操作（右键菜单 / 单项目导入导出） ─────────────────────────
  function uniqueServiceName(base: string): string {
    const used = new Set(projects.value.map((p) => p.serviceName));
    if (!used.has(base)) return base;
    let n = 2;
    while (used.has(`${base} ${n}`)) n++;
    return `${base} ${n}`;
  }

  function renameProject(id: string, name: string): void {
    const p = projects.value.find((x) => x.id === id);
    if (!p) return;
    const next = name.trim();
    if (!next) throw new Error("名称不能为空");
    p.name = next;
    p.updatedAt = nowText();
    persist();
  }

  async function duplicateProject(id: string): Promise<string> {
    const src = projects.value.find((x) => x.id === id);
    if (!src) throw new Error("项目不存在");
    const copy = JSON.parse(JSON.stringify(src)) as Project;
    copy.id = `${src.templateKey || "copy"}-${Date.now().toString(36)}`;
    copy.name = `${src.name} 副本`;
    copy.serviceName = uniqueServiceName(`${src.serviceName} 副本`);
    // 代理名在同一台 frps 上必须唯一
    const usedNames = new Set(projects.value.map((x) => x.proxy.name));
    const baseName = src.proxy.name || "proxy";
    let proxyName = `${baseName}-copy`;
    let seq = 2;
    while (usedNames.has(proxyName)) proxyName = `${baseName}-copy${seq++}`;
    copy.proxy.name = proxyName;
    copy.state = "stopped";
    copy.serviceInstalled = false;
    copy.pid = undefined;
    copy.uptime = undefined;
    copy.trafficIn = undefined;
    copy.trafficOut = undefined;
    copy.updatedAt = nowText();
    projects.value.push(copy);
    select(copy.id);
    persist();
    return copy.id;
  }

  const PROJECT_SCHEMA = "frp-tunnel-manager/project";
  const PROJECT_VERSION = 1;

  function stripProject(p: Project): Record<string, unknown> {
    return {
      id: p.id,
      name: p.name,
      template: p.template,
      templateKey: p.templateKey,
      icon: p.icon,
      color: p.color ?? null,
      proxy: p.proxy,
      serviceName: p.serviceName,
      version: p.version,
      server: p.server ?? null,
      optim: p.optim ?? null,
      transport: p.transport ?? null,
      tomlOverride: p.tomlOverride ?? null,
      notes: p.notes ?? null,
      imported: p.imported === true ? true : undefined,
      updatedAt: p.updatedAt,
    };
  }

  function exportProjectText(id: string): string {
    const p = projects.value.find((x) => x.id === id);
    if (!p) throw new Error("项目不存在");
    return JSON.stringify(
      {
        schema: PROJECT_SCHEMA,
        version: PROJECT_VERSION,
        exportedAt: new Date().toISOString(),
        app: "FRP Tunnel Manager",
        project: stripProject(p),
      },
      null,
      2,
    );
  }

  /** 导入单项目文件（.frptm）：总是新建一个项目，代理名冲突时自动改名 */
  function importProjectText(text: string): string {
    let data: { schema?: string; project?: Record<string, unknown> } & Record<string, unknown>;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error("不是合法的 JSON 文件");
    }
    const raw = (data?.project ?? data) as Record<string, unknown>;
    if (data?.schema && data.schema !== PROJECT_SCHEMA) {
      throw new Error("不是本程序的单项目文件（.frptm）");
    }
    const rawProxy = raw?.proxy;
    if (!rawProxy || typeof rawProxy !== "object") throw new Error("文件里没有 proxy 配置");
    const proxy = JSON.parse(JSON.stringify(rawProxy)) as ProxyConfig;
    const proxyName = typeof proxy.name === "string" && proxy.name.trim() ? proxy.name.trim() : "import";
    proxy.name = proxyName;
    const usedNames = new Set(projects.value.map((x) => x.proxy.name));
    let seq = 2;
    while (usedNames.has(proxy.name)) proxy.name = `${proxyName}-${seq++}`;
    const name =
      typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : proxy.name;
    const project: Project = {
      id: `${typeof raw.templateKey === "string" ? raw.templateKey : "import"}-${Date.now().toString(36)}`,
      name,
      template: typeof raw.template === "string" && raw.template.trim() ? raw.template : name,
      templateKey: typeof raw.templateKey === "string" ? raw.templateKey : "blank",
      icon: typeof raw.icon === "string" ? raw.icon : "file",
      color: typeof raw.color === "string" ? raw.color : undefined,
      proxy,
      serviceName: uniqueServiceName(
        typeof raw.serviceName === "string" && raw.serviceName.trim()
          ? raw.serviceName.trim()
          : `FRP Tunnel · ${name}`,
      ),
      version:
        typeof raw.version === "string" && raw.version.trim()
          ? raw.version.trim()
          : defaultVersion.value || versions.value[0] || "",
      state: "stopped",
      server: (raw.server as ServerConfig | null | undefined) ?? null,
      optim: (raw.optim as Project["optim"]) ?? undefined,
      transport: (raw.transport as TransportConfig | null | undefined) ?? null,
      tomlOverride: typeof raw.tomlOverride === "string" ? raw.tomlOverride : undefined,
      notes: typeof raw.notes === "string" ? raw.notes : undefined,
      imported: true,
      updatedAt: nowText(),
    };
    projects.value.push(project);
    select(project.id);
    persist();
    return project.id;
  }

  // ───────────────────────── 端口占用 / 冲突检测 ─────────────────────────
  async function checkLocalPort(port: number, ip = "127.0.0.1"): Promise<PortCheck> {
    if (!inTauri() || !port) return { inUse: false, known: false, owner: null, detail: "" };
    try {
      return await invoke<PortCheck>("port_check", { ip: ip?.trim() || "127.0.0.1", port });
    } catch {
      return { inUse: false, known: false, owner: null, detail: "" };
    }
  }

  /** 同一台 frps 上的公网端口 / 代理名冲突 */
  function conflictsFor(p: Project): { remote: Project[]; names: Project[] } {
    const srv = serverOf(p);
    const same = projects.value.filter((x) => {
      if (x.id === p.id) return false;
      const s = serverOf(x);
      return s.addr === srv.addr && Number(s.port) === Number(srv.port);
    });
    const remote =
      ["tcp", "udp"].includes(p.proxy.type) && p.proxy.remotePort
        ? same.filter(
            (x) =>
              x.proxy.type === p.proxy.type &&
              Number(x.proxy.remotePort) === Number(p.proxy.remotePort),
          )
        : [];
    const names = same.filter((x) => !!x.proxy.name && x.proxy.name === p.proxy.name);
    return { remote, names };
  }

  // ───────────────────────── 一键连通性诊断 ─────────────────────────
  async function diagnose(id: string): Promise<DiagnosisReport> {
    const p = projects.value.find((x) => x.id === id);
    if (!p) throw new Error("项目不存在");
    const srv = serverOf(p);
    const steps: DiagnosisStep[] = [];
    const add = (key: string, ok: boolean, detail: string, ms?: number) =>
      steps.push({ key, ok, detail, ms });

    // 1 配置语法：走和启动完全相同的生成逻辑
    try {
      const toml = await projectTomlText(p);
      await invoke("toml_validate", { text: toml });
      add("config", true, "配置语法正确");
    } catch (e) {
      add("config", false, String(e).replace(/^Error:\s*/, ""));
    }

    // 2 服务器地址
    const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(srv.addr) || srv.addr.includes(":");
    if (!srv.addr) {
      add("dns", false, "服务器地址为空");
    } else if (isIp) {
      add("dns", true, "服务器地址是 IP，跳过域名解析");
    } else {
      try {
        const r = await invoke<DnsResult>("dns_resolve", { host: srv.addr });
        add(
          "dns",
          r.ok,
          r.addrs.length ? `${r.detail}：${r.addrs.slice(0, 4).join("、")}` : r.detail,
          r.ms,
        );
      } catch (e) {
        add("dns", false, String(e).replace(/^Error:\s*/, ""));
      }
    }

    // 3 服务器端口可达
    try {
      const r = await invoke<TcpProbe>("tcp_probe", {
        host: srv.addr,
        port: srv.port,
        timeoutMs: 5000,
      });
      add("server", r.ok, r.detail, r.ms);
    } catch (e) {
      add("server", false, String(e).replace(/^Error:\s*/, ""));
    }

    // 4 TLS 握手（只有启用了才测）
    if (srv.tls) {
      try {
        const r = await invoke<TlsProbe>("tls_probe", {
          host: srv.addr,
          port: srv.port,
          timeoutMs: 6000,
        });
        add("tls", r.ok, r.detail, r.ms);
      } catch (e) {
        add("tls", false, String(e).replace(/^Error:\s*/, ""));
      }
    } else {
      add("tls", true, "未启用 TLS（transport.tls.enable = false）");
    }

    // 5 token
    if (srv.authMethod === "none") {
      add("token", true, "未启用 token 校验");
    } else {
      add(
        "token",
        !!srv.token.trim(),
        srv.token.trim() ? "已填写 token" : "启用了 token 校验但没有填写 token",
      );
    }

    // 6 本地目标端口
    try {
      const r = await invoke<TcpProbe>("tcp_probe", {
        host: p.proxy.localIP || "127.0.0.1",
        port: p.proxy.localPort,
        timeoutMs: 2000,
      });
      add("local", r.ok, r.detail, r.ms);
    } catch (e) {
      add("local", false, String(e).replace(/^Error:\s*/, ""));
    }

    // 7 公网端口 / 代理名冲突
    const conf = conflictsFor(p);
    const conflictParts = [
      conf.remote.length ? `公网端口与「${conf.remote.map((x) => x.name).join("、")}」重复` : "",
      conf.names.length ? `代理名与「${conf.names.map((x) => x.name).join("、")}」重复` : "",
    ].filter(Boolean);
    add("conflict", conflictParts.length === 0, conflictParts.join("；") || "没有端口 / 代理名冲突");

    // 8 当前隧道
    add(
      "tunnel",
      !!tunnelOk.value[id],
      tunnelOk.value[id]
        ? "frpc 已连上服务器"
        : p.state === "running"
          ? "进程在跑，但还没连上服务器"
          : "项目未运行",
    );

    return { ok: steps.every((s) => s.ok), steps };
  }

  // ───────────────────────── 日志：清空 / 导出 ─────────────────────────
  async function clearProjectLog(id: string): Promise<void> {
    projectLogs.value[id] = [];
    if (inTauri()) await invoke("project_clear_log", { id }).catch(() => undefined);
  }

  async function projectLogText(id: string): Promise<string> {
    if (inTauri()) {
      try {
        return await invoke<string>("project_log_text", { id });
      } catch {
        /* 回退到内存日志 */
      }
    }
    return projectLogs.value[id]?.join("\n") ?? "";
  }

  async function writeTextFile(path: string, content: string): Promise<void> {
    await invoke("config_write_file", { path, content });
  }

  // ───────────────────────── 配置备份 / 原始 TOML ─────────────────────────
  async function listBackups(id: string): Promise<BackupFile[]> {
    if (!inTauri()) return [];
    try {
      return await invoke<BackupFile[]>("backup_list", { id });
    } catch {
      return [];
    }
  }

  async function readBackup(id: string, file: string): Promise<string> {
    return invoke<string>("backup_read", { id, file });
  }

  async function saveRawToml(id: string, text: string): Promise<void> {
    const p = projects.value.find((x) => x.id === id);
    if (!p) return;
    const body = text.trim();
    if (!body) throw new Error("内容为空");
    await invoke("toml_validate", { text: body });
    p.tomlOverride = body + "\n";
    p.updatedAt = nowText();
    persist();
  }

  /** 把外部导入的项目收编：改用本机 frp 版本，配置直接沿用导入的 toml */
  async function adoptImportedProject(id: string, version: string): Promise<void> {
    const p = projects.value.find((x) => x.id === id);
    if (!p) throw new Error("项目不存在");
    p.imported = false;
    p.version = version;
    p.updatedAt = nowText();
    clearProjectError(id);
    try {
      await invoke("project_write_toml", { id, toml: await projectTomlText(p) });
    } catch (e) {
      // 写盘失败不影响标记转换，启动时还会再写一次；只在控制台留痕便于排查
      console.warn("[adopt] 写入 frpc.toml 失败：", e);
    }
    persist();
  }

  function resetTomlOverride(id: string): void {
    const p = projects.value.find((x) => x.id === id);
    if (!p) return;
    p.tomlOverride = undefined;
    p.updatedAt = nowText();
    persist();
  }

  // ───────────────────────── 设置：通知 / frps 面板 / 窗口 ─────────────────────────
  function updateNotify(next: Partial<NotifySettings>) {
    notify.value = { ...notify.value, ...next };
    persist();
  }

  function updateFrpsPanel(next: Partial<FrpsPanel>) {
    frpsPanel.value = { ...frpsPanel.value, ...next };
    persist();
  }

  function setWindowState(next: WindowState | null) {
    windowState.value = next;
    persist();
  }

  return {
    projects,
    selectedId,
    selected,
    filter,
    query,
    filtered,
    counts,
    logs,
    server,
    network,
    globalTransport,
    updateTransport,
    load,
    persist,
    paths,
    pathsInfo,
    loadPathsInfo,
    importOfflinePackage,
    tomlScanOpen,
    tomlScanning,
    tomlCandidates,
    tomlImporting,
    openTomlScan,
    closeTomlScan,
    scanLocalToml,
    scanTomlDir,
    importTomlFiles,
    versionList,
    versions,
    defaultVersion,
    releaseLoading,
    releaseError,
    fetchReleases,
    theme,
    projectTomlText,
    uiScale,
    logAutoScroll,
    select,
    setFilter,
    setState,
    cycleTheme,
    toggleLogAutoScroll,
    setTheme,
    setUiScale,
    updateServer,
    updateNetwork,
    updatePaths,
    setDefaultVersion,
    versionUsage,
    projectVersionRefs,
    importedVersionRefs,
    importedVersions,
    versionOptions,
    installVersion,
    removeVersion,
    refreshLocalVersions,
    projectLogs,
    tunnelOk,
    externalRun,
    externalService,
    waitText,
    isAdmin,
    checkAdmin,
    platformInfo,
    loadPlatform,
    relaunchElevated,
    procPid,
    installProgress,
    startProject,
    stopProject,
    restartProject,
    installService,
    uninstallService,
    deleteProject,
    importFrpcToml,
    importedTomlPaths,
    isTomlImported,
    startPolling,
    stopPolling,
    pollOnce,
    loadProjectLogs,
    projectErrors,
    traffic,
    notify,
    frpsPanel,
    windowState,
    saveBackup,
    renameProject,
    duplicateProject,
    exportProjectText,
    importProjectText,
    checkLocalPort,
    conflictsFor,
    diagnose,
    clearProjectLog,
    projectLogText,
    writeTextFile,
    listBackups,
    readBackup,
    saveRawToml,
    resetTomlOverride,
    adoptImportedProject,
    updateNotify,
    updateFrpsPanel,
    setWindowState,
    onboarded,
    guideOpen,
    settingsOpen,
    settingsFocus,
    externalVersions,
    externalScanning,
    externalScanned,
    pendingUpdate,
    loaded,
    setPendingUpdate,
    clearPendingUpdate,
    hasInstalledFrp,
    isVersionInstalled,
    ensureDefaultVersion,
    scanExternal,
    probeExternalFile,
    takeOverExternal,
    openGuide,
    dismissGuide,
    markOnboarded,
    openSettings,
    closeSettings,
    setAppLocale,
    exportConfigJson,
    parseConfigText,
    applyConfigData,
  };
});

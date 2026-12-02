<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from "vue";
import { useAppStore } from "@/stores/app";
import { adminPort, buildVisitorToml } from "@/utils/toml";
import {
  TEMPLATES,
  templateByKey,
  type BackupFile,
  type FieldDef,
  type ProxyType,
  type ServerConfig,
  type TransportConfig,
} from "@/types";
import { TEMPLATE_ICONS } from "@/icons";
import { optimsFor, type OptimItem } from "@/optimizations";
import { isTauri, rdpGet, rdpSet } from "@/services/rdp";
import { t } from "@/i18n";
import {
  fieldHint,
  fieldLabel,
  fieldPlaceholder,
  optimHint,
  optimLabel,
  templateName,
} from "@/i18n/labels";
import { ElMessage, ElMessageBox } from "element-plus";
import AppIcon from "./AppIcon.vue";

const store = useAppStore();
const project = computed(() => store.selected!);

const form = reactive({
  name: "",
  type: "tcp" as ProxyType,
  localIP: "127.0.0.1",
  localPort: 3389,
  remotePort: 0,
  customDomain: "",
  subdomain: "",
  hostHeader: "",
  httpUser: "",
  httpPassword: "",
  secretKey: "",
  version: "0.61.1",
});

/** 项目级服务器覆盖 */
const useOwnServer = ref(false);
const srv = reactive<ServerConfig>({ ...store.server });

/** 项目级传输参数覆盖 */
const useOwnTransport = ref(false);
const transport = reactive<TransportConfig>({ ...store.globalTransport });

const tmpl = computed(() => templateByKey(project.value?.templateKey ?? project.value?.template));

/** 项目类型（模板）可以在配置页随时切换；只改分类和专属字段，不动已有端口/域名 */
const projectTemplateKey = computed({
  get: () =>
    project.value?.templateKey ?? templateByKey(project.value?.template)?.key ?? "",
  set: (key: string) => {
    const p = project.value;
    const tpl = templateByKey(key);
    if (!p || !tpl) return;
    p.templateKey = tpl.key;
    p.template = tpl.name;
    p.icon = TEMPLATE_ICONS[tpl.key] ?? p.icon;
  },
});

/** 公网端口已经并到「映射」里，专属配置只保留其它字段 */
const fields = computed<FieldDef[]>(() => (tmpl.value?.fields ?? []).filter((f) => f.key !== "remotePort"));

const isWeb = computed(() => form.type === "http" || form.type === "https");
const isTcp = computed(() => form.type === "tcp" || form.type === "udp");
const isStcp = computed(() => form.type === "stcp" || form.type === "xtcp");
const showRemote = computed(() => isTcp.value && !isStcp.value);

const optims = computed<OptimItem[]>(() => optimsFor(project.value?.templateKey));
const osOptims = computed(() => optims.value.filter((o) => o.group === "os"));
/** 「系统与策略」写的是 Windows 注册表，macOS 上整组隐藏 */
const osSupported = computed(() => store.platformInfo.os === "windows");

const rdpValues = reactive<Record<string, number>>({});

const effectiveServer = computed<ServerConfig>(() => (useOwnServer.value ? { ...srv } : store.server));
const effectiveTransport = computed<TransportConfig>(() =>
  useOwnTransport.value ? { ...transport } : store.globalTransport,
);
/** 已安装版本 + 项目当前版本（版本被删掉时也不至于显示空白） */
const versionOptions = computed(() => {
  const list = [...store.versionOptions];
  if (form.version && !list.includes(form.version)) list.unshift(form.version);
  return list;
});

async function loadRdp() {
  if (!osSupported.value || !osOptims.value.length) return;
  const live = await rdpGet();
  for (const o of osOptims.value) {
    const v = live[o.key];
    rdpValues[o.key] = typeof v === "number" ? v : 0;
  }
}

async function toggleRdp(o: OptimItem, on: boolean) {
  const want = on ? (o.onValue ?? 1) : null;
  try {
    if (isTauri) await rdpSet(o.key, want);
    rdpValues[o.key] = want ?? 0;
    ElMessage({
      message: on
        ? t("已写入：{name}", { name: optimLabel(o) })
        : t("已恢复「未配置」：{name}", { name: optimLabel(o) }),
      type: "success",
      duration: 1600,
    });
  } catch (e) {
    ElMessage({
      message: t("写入注册表失败：{error}（需要以管理员身份运行）", { error: String(e) }),
      type: "error",
      duration: 4000,
    });
  }
}

function reset() {
  const p = project.value;
  if (!p) return;
  form.name = p.proxy.name;
  form.type = p.proxy.type;
  form.localIP = p.proxy.localIP;
  form.localPort = p.proxy.localPort;
  form.remotePort = p.proxy.remotePort ?? 0;
  form.customDomain = p.proxy.customDomain ?? "";
  form.subdomain = p.proxy.subdomain ?? "";
  form.hostHeader = p.proxy.hostHeader ?? "";
  form.httpUser = p.proxy.httpUser ?? "";
  form.httpPassword = p.proxy.httpPassword ?? "";
  form.secretKey = p.proxy.secretKey ?? "";
  form.version = p.version;
  useOwnServer.value = !!p.server;
  Object.assign(srv, p.server ?? store.server);
  useOwnTransport.value = !!p.transport;
  Object.assign(transport, p.transport ?? store.globalTransport);
}

watch(optims, () => { void loadRdp(); }, { immediate: true });

const locked = computed(() => project.value?.state === "external");

const toml = computed(() => {
  const s = effectiveServer.value;
  const auth = s.authMethod === "token" && s.token ? ["", "[auth]", 'method = "token"', `token = "${s.token}"`] : [];
  const tplLabel = templateName(tmpl.value?.key, project.value?.template);
  const lines = [
    `# ${project.value?.name} · ${t("由模板「{name}」生成", { name: tplLabel })}`,
    "",
    `serverAddr = "${s.addr}"`,
    `serverPort = ${s.port}`,
    ...auth,
    "",
    "[transport]",
    `protocol = "${s.protocol}"`,
    `tcpMux = ${effectiveTransport.value.tcpMux}`,
    `poolCount = ${effectiveTransport.value.poolCount}`,
    `heartbeatInterval = ${effectiveTransport.value.heartbeatInterval}`,
    "",
    "[transport.tls]",
    `enable = ${s.tls}`,
    "",
    "[webServer]",
    'addr = "127.0.0.1"',
    `port = ${adminPort(project.value?.id ?? "x")}`,
    "",
    "[[proxies]]",
    `name = "${form.name}"`,
    `type = "${form.type}"`,
    `localIP = "${form.localIP}"`,
    `localPort = ${form.localPort}`,
  ];
  if (showRemote.value && form.remotePort) lines.push(`remotePort = ${form.remotePort}`);
  if (isWeb.value) {
    if (form.customDomain) lines.push(`customDomains = ["${form.customDomain}"]`);
    if (form.subdomain) lines.push(`subdomain = "${form.subdomain}"`);
    if (form.hostHeader) lines.push(`hostHeader = "${form.hostHeader}"`);
    if (form.httpUser) {
      lines.push("[proxies.httpUser]", `user = "${form.httpUser}"`);
      if (form.httpPassword) lines.push(`password = "${form.httpPassword}"`);
    }
  }
  if (isStcp.value && form.secretKey) lines.push(`secretKey = "${form.secretKey}"`);
  return lines.join("\n");
});

// ───────────────────────── 原始 TOML 双视图 ─────────────────────────
const rawMode = ref(false);
const rawText = ref("");
const rawBusy = ref(false);

function enterRaw() {
  rawText.value = (project.value?.tomlOverride ?? toml.value).trimEnd();
  rawMode.value = true;
}

async function saveRaw() {
  const p = project.value;
  if (!p) return;
  rawBusy.value = true;
  try {
    await store.saveRawToml(p.id, rawText.value);
    ElMessage.success(t("原始配置已保存，重启服务后生效"));
    rawMode.value = false;
  } catch (e) {
    ElMessage.error(t("TOML 校验失败：{error}", { error: String(e) }));
  } finally {
    rawBusy.value = false;
  }
}

function cancelRaw() {
  rawMode.value = false;
}

/** 外部导入的项目：收编成本软件管理的普通项目，改用本机 frp 版本 */
const adoptBusy = ref(false);
const adoptTarget = ref("");
const adoptPct = computed(() => (adoptTarget.value ? (store.installProgress[adoptTarget.value]?.pct ?? 0) : 0));

async function adoptSystemVersion() {
  const p = project.value;
  if (!p) return;
  // 优先沿用项目自带的版本：系统里没有这个版本就先下载，实在不在版本库才退回默认版本
  const own = (p.version || "").trim();
  const repo = own ? store.versionList.find((v) => v.version === own) : undefined;
  const target = own && repo ? own : store.defaultVersion || store.versions[0] || "";
  if (!target) {
    ElMessage.warning(t("请先在设置里安装并指定一个 frp 版本"));
    return;
  }
  const needInstall = !!repo && !repo.installed;
  const size = repo?.size ? ` (${repo.size})` : "";
  const body = needInstall
    ? t(
        "系统里还没有 frp {version}{size}，需要先下载安装到版本库。之后会把当前项目导入的 frpc.toml 收进本软件统一管理，并改用该版本；该项目不再标记为「外部导入」。",
        { version: target, size },
      )
    : own && !repo
      ? t(
          "项目自带的 frp 版本「{own}」不在版本库中，只能用系统 frp 版本 {version}。之后会把当前项目导入的 frpc.toml 收进本软件统一管理，并不再标记为「外部导入」。",
          { own, version: target },
        )
      : t(
          "会把当前项目导入的 frpc.toml 收进本软件统一管理（写入 projects/{id}/frpc.toml），并改用系统 frp 版本 {version}；之后该项目不再标记为「外部导入」。",
          { id: p.id, version: target },
        );
  try {
    await ElMessageBox.confirm(body, t("转为内部项目"), {
      confirmButtonText: needInstall ? t("下载并使用") : t("转为内部项目"),
      cancelButtonText: t("取消"),
      type: "info",
    });
  } catch {
    return;
  }
  if (needInstall) {
    adoptBusy.value = true;
    adoptTarget.value = target;
    try {
      const r = await store.installVersion(target);
      if (!r.ok) {
        ElMessage.error(t("下载安装失败：{reason}", { reason: r.reason ?? "" }));
        return;
      }
      ElMessage.success(t("已安装 frp {version}", { version: target }));
    } finally {
      adoptBusy.value = false;
    }
  }
  await store.adoptImportedProject(p.id, target);
  ElMessage.success(t("已转为内部项目"));
}

function resetOverride() {
  const p = project.value;
  if (!p) return;
  store.resetTomlOverride(p.id);
  rawMode.value = false;
  ElMessage.success(t("已还原为表单生成"));
}

// ───────────────────────── 历史备份 ─────────────────────────
const backupOpen = ref(false);
const backupBusy = ref(false);
const backups = ref<BackupFile[]>([]);

async function openBackups() {
  const p = project.value;
  if (!p) return;
  backupOpen.value = true;
  backupBusy.value = true;
  try {
    backups.value = await store.listBackups(p.id);
  } finally {
    backupBusy.value = false;
  }
}

async function useBackup(file: string) {
  const p = project.value;
  if (!p) return;
  try {
    rawText.value = (await store.readBackup(p.id, file)).trimEnd();
    backupOpen.value = false;
    rawMode.value = true;
    ElMessage.success(t("已载入备份，可检查后保存"));
  } catch (e) {
    ElMessage.error(String(e));
  }
}

function fmtTime(sec: number): string {
  const d = new Date(sec * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// ───────────────────────── 端口检测 / 冲突 ─────────────────────────
const checking = ref(false);

async function checkPort() {
  const p = project.value;
  if (!p) return;
  checking.value = true;
  try {
    const r = await store.checkLocalPort(Number(form.localPort), form.localIP);
    if (r.inUse) {
      ElMessage.warning({
        message: r.known
          ? t("本地端口 {port} 已被占用：{owner}", { port: form.localPort, owner: r.owner || r.detail })
          : t("本地端口 {port} 已被占用（无法识别占用进程）", { port: form.localPort }),
        duration: 5000,
        showClose: true,
      });
    } else {
      ElMessage.success(t("本地端口 {port} 可用", { port: form.localPort }));
    }
  } catch (e) {
    ElMessage.error(String(e));
  } finally {
    checking.value = false;
  }
}

const conflicts = computed(() => (project.value ? store.conflictsFor(project.value) : { remote: [], names: [] }));

// ───────────────────────── stcp/xtcp 访问端 ─────────────────────────
const visitorOpen = ref(false);
const visitor = reactive({ bindAddr: "127.0.0.1", bindPort: 6000 });
const qrUrl = ref("");

const visitorToml = computed(() => {
  const p = project.value;
  if (!p) return "";
  return (
    buildVisitorToml(p, effectiveServer.value, effectiveTransport.value, {
      bindAddr: visitor.bindAddr,
      bindPort: visitor.bindPort,
      secretKey: form.secretKey,
    }) ?? ""
  );
});

async function openVisitor() {
  if (!visitorToml.value) {
    ElMessage.warning(t("访问端配置只用于 STCP / XTCP"));
    return;
  }
  visitorOpen.value = true;
  qrUrl.value = "";
  await nextTick();
  try {
    const mod = await import("qrcode");
    qrUrl.value = await mod.default.toDataURL(visitorToml.value, { margin: 1, width: 208, errorCorrectionLevel: "L" });
  } catch {
    /* 二维码生成失败时只显示文本 */
  }
}

async function copyVisitor() {
  try {
    await navigator.clipboard.writeText(visitorToml.value);
    ElMessage.success(t("访问端配置已复制"));
  } catch {
    ElMessage.error(t("复制失败"));
  }
}

function save() {
  const p = project.value;
  if (!p) return;
  p.proxy.name = form.name;
  p.proxy.type = form.type;
  p.proxy.localIP = form.localIP;
  p.proxy.localPort = Number(form.localPort);
  p.proxy.remotePort = form.remotePort ? Number(form.remotePort) : undefined;
  p.proxy.customDomain = form.customDomain || undefined;
  p.proxy.subdomain = form.subdomain || undefined;
  p.proxy.hostHeader = form.hostHeader || undefined;
  p.proxy.httpUser = form.httpUser || undefined;
  p.proxy.httpPassword = form.httpPassword || undefined;
  p.proxy.secretKey = form.secretKey || undefined;
  p.version = form.version;
  p.server = useOwnServer.value ? { ...srv } : null;
  p.transport = useOwnTransport.value ? { ...transport } : null;
  const next: Record<string, boolean | number> = {};
  for (const o of osOptims.value) next[o.key] = rdpValues[o.key] ? true : false;
  p.optim = next;
  ElMessage({ message: t("已保存，重启服务后生效"), type: "success", duration: 2000 });
}
watch(project, () => {
  reset();
  rawMode.value = false;
  rawText.value = "";
  visitorOpen.value = false;
}, { immediate: true });
</script>

<template>
  <div class="panel">
    <Teleport to="#cfg-actions" defer>
      <button class="btn sm" @click="openBackups"><AppIcon name="clock" :size="12" />{{ $t("备份") }}</button>
      <button class="btn sm" :disabled="locked" @click="reset"><AppIcon name="restart" :size="12" />{{ $t("还原") }}</button>
      <button class="btn sm accent" :disabled="locked" @click="save"><AppIcon name="ok" :size="12" />{{ $t("保存配置") }}</button>
    </Teleport>

    <div v-if="project?.imported" class="override-note import-note">
      <AppIcon name="inbox" :size="13" />
      <span class="flex1">{{ $t("外部导入 · 自带 FRP") }}</span>
      <button class="btn sm accent" :disabled="adoptBusy" @click="adoptSystemVersion">
        {{ adoptBusy ? $t("下载中 {pct}%", { pct: adoptPct }) : $t("转为内部项目") }}
      </button>
    </div>

    <div v-if="project?.tomlOverride && !rawMode" class="override-note">
      <AppIcon name="warn" :size="13" />
      <span class="flex1">{{ $t("当前项目使用原始 frpc.toml，下方表单改动不会进入配置。") }}</span>
      <button class="btn sm" @click="resetOverride">{{ $t("还原为表单") }}</button>
    </div>

    <div v-if="locked" class="override-note lock-note">
      <AppIcon name="warn" :size="13" />
      <span class="flex1">{{ $t("外部项目由其它 frpc 进程运行，配置不可修改；如需接管请先转为内部项目。") }}</span>
    </div>

    <div class="cfg-lock" :inert="locked">
    <div class="section">
      <div class="section-head">
        <span class="label">{{ $t("项目") }}</span>
        <span v-if="project?.imported" class="tag ext">{{ $t("外部导入") }}</span>
      </div>
      <div class="rows">
        <div class="row">
          <label>{{ $t("项目名称") }}</label>
          <div class="ctl"><el-input v-model="form.name" size="small" /></div>
        </div>
        <div class="row">
          <label>{{ $t("类型") }}</label>
          <div class="ctl">
            <el-select v-model="projectTemplateKey" size="small" :placeholder="$t('选择项目类型')">
              <el-option v-for="t in TEMPLATES" :key="t.key" :label="templateName(t.key)" :value="t.key" />
            </el-select>
          </div>
        </div>
        <div class="row">
          <label>{{ $t("frp 版本") }}</label>
          <div class="ctl">
            <template v-if="project?.state === 'external'">
              <span class="mono">{{ project.version || $t("未指定") }}</span>
              <span class="hint">{{ $t("外部项目由其它 frpc 进程运行，版本跟随它自己的配置") }}</span>
            </template>
            <template v-else-if="store.versions.length === 0">
              <button class="btn accent sm" @click="store.openSettings('frp')">
                <AppIcon name="download" :size="11" />
                {{ $t("去安装 FRP") }}
              </button>
              <span class="hint">{{ $t("还没有安装 frp 客户端，先去设置里安装一个版本。") }}</span>
            </template>
            <template v-else>
              <el-select
                v-model="form.version"
                size="small"
                :placeholder="
                  store.defaultVersion
                    ? $t('跟随全局 {version}', { version: store.defaultVersion })
                    : $t('未安装')
                "
              >
                <el-option v-for="v in versionOptions" :key="v" :label="v" :value="v" />
              </el-select>
              <span class="hint">{{ $t("默认跟随全局 {version}，项目内可单独指定", { version: store.defaultVersion || $t("未安装") }) }}</span>
            </template>
          </div>
        </div>
      </div>
    </div>

    <div class="section">
      <div class="section-head">
        <span class="label">{{ $t("服务器") }}</span>
        <span class="hint mono">
          {{
            useOwnServer
              ? $t("项目独立配置")
              : $t("跟随全局 {addr}:{port}", { addr: store.server.addr, port: store.server.port })
          }}
        </span>
      </div>
      <div class="rows">
        <div class="row">
          <label>{{ $t("独立配置") }}</label>
          <div class="ctl">
            <el-switch v-model="useOwnServer" size="small" :disabled="locked" />
            <span class="hint">{{ $t("关闭时使用设置页里的全局服务器；打开后可让这个项目连另一台 frps。") }}</span>
          </div>
        </div>
        <template v-if="useOwnServer">
          <div class="row">
            <label>{{ $t("服务器地址") }}</label>
            <div class="ctl"><el-input v-model="srv.addr" size="small" :placeholder="$t('例如 203.0.113.10')" /></div>
          </div>
          <div class="row">
            <label>{{ $t("服务器端口") }}</label>
            <div class="ctl">
              <el-input-number v-model="srv.port" :min="1" :max="65535" size="small" controls-position="right" />
            </div>
          </div>
          <div class="row">
            <label>{{ $t("传输协议") }}</label>
            <div class="ctl">
              <el-select v-model="srv.protocol" size="small">
                <el-option label="KCP" value="kcp" />
                <el-option label="TCP" value="tcp" />
                <el-option label="QUIC" value="quic" />
                <el-option label="WebSocket" value="ws" />
              </el-select>
            </div>
          </div>
          <div class="row">
            <label>TLS</label>
            <div class="ctl">
              <el-switch v-model="srv.tls" size="small" :disabled="locked" />
              <span class="hint">{{ $t("公网建议开启，需与 frps 的 transport.tls 保持一致。") }}</span>
            </div>
          </div>
          <div class="row">
            <label>{{ $t("认证方式") }}</label>
            <div class="ctl">
              <el-select v-model="srv.authMethod" size="small">
                <el-option label="Token" value="token" />
                <el-option :label="$t('不认证')" value="none" />
              </el-select>
            </div>
          </div>
          <div v-if="srv.authMethod === 'token'" class="row">
            <label>Token</label>
            <div class="ctl">
              <el-input v-model="srv.token" type="password" show-password size="small" />
              <span class="hint">{{ $t("需与 frps 的 auth.token 一致。") }}</span>
            </div>
          </div>
        </template>
      </div>
    </div>

    <div class="section">
      <div class="section-head">
        <span class="label">{{ $t("映射") }}</span>
      </div>
      <div class="rows">
        <div class="row">
          <label>{{ $t("代理类型") }}</label>
          <div class="ctl">
            <el-select v-model="form.type" size="small">
              <el-option label="TCP" value="tcp" />
              <el-option label="UDP" value="udp" />
              <el-option label="HTTP" value="http" />
              <el-option label="HTTPS" value="https" />
              <el-option label="STCP" value="stcp" />
              <el-option label="XTCP" value="xtcp" />
            </el-select>
          </div>
        </div>
        <div class="row">
          <label>{{ $t("本地地址") }}</label>
          <div class="ctl">
            <el-input v-model="form.localIP" size="small" />
            <span class="hint">{{ $t("被穿透服务在本机监听的地址，通常是 127.0.0.1") }}</span>
          </div>
        </div>
        <div class="row">
          <label>{{ $t("本地端口") }}</label>
          <div class="ctl">
            <el-input-number v-model="form.localPort" :min="1" :max="65535" size="small" controls-position="right" />
            <button class="btn sm" :disabled="checking" @click="checkPort">
              <AppIcon name="activity" :size="11" />{{ checking ? $t("检测中…") : $t("检测占用") }}
            </button>
            <span class="hint">{{ $t("检测本机上该端口是否已有程序在监听") }}</span>
          </div>
        </div>
        <div v-if="showRemote" class="row">
          <label>{{ $t("公网端口") }}</label>
          <div class="ctl">
            <el-input-number v-model="form.remotePort" :min="1" :max="65535" size="small" controls-position="right" />
            <span class="hint">{{ $t("服务器上暴露的端口，外部用「服务器地址:该端口」访问") }}</span>
            <span v-if="conflicts.remote.length" class="hint bad">
              {{ $t("与「{names}」的公网端口重复", { names: conflicts.remote.map((x) => x.name).join("、") }) }}
            </span>
          </div>
        </div>
        <div class="row">
          <label>{{ $t("代理名") }}</label>
          <div class="ctl">
            <span class="mono">{{ form.name }}</span>
            <span v-if="conflicts.names.length" class="hint bad">
              {{ $t("与「{names}」的代理名重复", { names: conflicts.names.map((x) => x.name).join("、") }) }}
            </span>
            <span v-else class="hint">{{ $t("frpc 中代理名必须唯一；修改项目名称不会自动改它。") }}</span>
          </div>
        </div>
        <div v-if="isStcp" class="row">
          <label>{{ $t("访问端") }}</label>
          <div class="ctl">
            <button class="btn sm" @click="openVisitor">
              <AppIcon name="link" :size="11" />{{ $t("生成访问端配置") }}
            </button>
            <span class="hint">{{ $t("STCP / XTCP 需要访问端，生成后连同密钥一起发给对方。") }}</span>
          </div>
        </div>
      </div>
    </div>

    <div class="section">
      <div class="section-head">
        <span class="label">{{ $t("传输优化") }}</span>
        <span class="hint mono">
          {{
            useOwnTransport
              ? $t("项目独立配置")
              : $t("跟随全局 tcpMux {state} · 池 {pool} · 心跳 {interval}s", {
                  state: store.globalTransport.tcpMux ? $t("开") : $t("关"),
                  pool: store.globalTransport.poolCount,
                  interval: store.globalTransport.heartbeatInterval,
                })
          }}
        </span>
      </div>
      <div class="rows">
        <div class="row">
          <label>{{ $t("独立配置") }}</label>
          <div class="ctl">
            <el-switch v-model="useOwnTransport" size="small" :disabled="locked" />
            <span class="hint">{{ $t("关闭时使用设置页里的全局传输参数；打开后可单独调整这个项目。") }}</span>
          </div>
        </div>
        <template v-if="useOwnTransport">
          <div v-for="o in optims.filter((x) => x.group === 'frp')" :key="o.key" class="row">
            <label>{{ optimLabel(o) }}</label>
            <div class="ctl">
              <el-switch v-if="o.kind === 'bool'" v-model="(transport as any)[o.key]" size="small" :disabled="locked" />
              <el-input-number
                v-else
                v-model="(transport as any)[o.key]"
                :min="o.min ?? 0"
                :max="o.max ?? 65535"
                size="small"
                controls-position="right"
              />
              <span class="hint">{{ optimHint(o) }}</span>
            </div>
          </div>
        </template>
      </div>
    </div>

    <div v-if="fields.length || osOptims.length" class="section">
      <div class="section-head">
        <span class="label">{{ $t("专属配置") }}</span>
        <span class="hint mono">{{ templateName(tmpl?.key, tmpl?.name) }} · {{ tmpl?.type }}</span>
      </div>
      <div class="rows">
        <template v-if="fields.length">
          <div v-for="f in fields" :key="f.key" class="row">
            <label>{{ fieldLabel(f) }}</label>
            <div class="ctl">
              <el-input-number
                v-if="f.kind === 'number'"
                v-model="(form as any)[f.key]"
                :min="f.min ?? 1"
                :max="f.max ?? 65535"
                size="small"
                controls-position="right"
              />
              <el-input
                v-else
                v-model="(form as any)[f.key]"
                size="small"
                :type="f.kind === 'password' ? 'password' : 'text'"
                :show-password="f.kind === 'password'"
                :placeholder="fieldPlaceholder(f)"
              />
              <span v-if="f.hint" class="hint">{{ fieldHint(f) }}</span>
            </div>
          </div>
        </template>
        <template v-if="osSupported && osOptims.length">
          <div class="group-label os">{{ $t("系统与策略（写入注册表，需要管理员权限）") }}</div>
          <div v-for="o in osOptims" :key="o.key" class="row">
            <label>{{ optimLabel(o) }}</label>
            <div class="ctl">
              <el-switch :model-value="!!rdpValues[o.key]" size="small" :disabled="locked" @change="(v: any) => toggleRdp(o, !!v)" />
              <span class="hint">{{ optimHint(o) }}</span>
            </div>
          </div>
        </template>
      </div>
    </div>

    <div class="section">
      <div class="section-head">
        <span class="label">{{ rawMode ? $t("原始 frpc.toml") : $t("生成的 frpc.toml") }}</span>
        <span v-if="!rawMode" class="hint mono">./projects/{{ project?.id }}/frpc.toml</span>
        <span class="flex1" />
        <template v-if="rawMode">
          <button class="btn sm" @click="cancelRaw">{{ $t("取消") }}</button>
          <button class="btn sm accent" :disabled="rawBusy" @click="saveRaw">{{ $t("保存原始配置") }}</button>
        </template>
        <button v-else class="btn sm" :disabled="locked" @click="enterRaw"><AppIcon name="terminal" :size="12" />{{ $t("原始 TOML") }}</button>
      </div>
      <el-input
        v-if="rawMode"
        v-model="rawText"
        type="textarea"
        :rows="16"
        class="raw-editor"
        spellcheck="false"
      />
      <pre v-else class="mono preview-code">{{ toml }}</pre>
      <div v-if="rawMode" class="hint pad">
        {{ $t("保存前会做 TOML 语法校验；保存后该内容优先于表单，启动与服务都会使用它。") }}
      </div>
    </div>

    </div>

    <el-dialog v-model="backupOpen" :title="$t('历史备份')" width="560px" align-center>
      <div v-if="backupBusy" class="hint pad">{{ $t("读取中…") }}</div>
      <div v-else-if="backups.length === 0" class="hint pad">
        {{ $t("还没有备份。每次启动服务前会自动保存一份。") }}
      </div>
      <div v-else class="bk-list">
        <div v-for="b in backups" :key="b.file" class="bk-row">
          <span class="mono bk-time">{{ fmtTime(b.time) }}</span>
          <span class="mono bk-size">{{ (b.size / 1024).toFixed(1) }} KB</span>
          <span class="mono bk-file">{{ b.file }}</span>
          <button class="btn sm" @click="useBackup(b.file)">{{ $t("载入") }}</button>
        </div>
      </div>
      <template #footer>
        <button class="btn" @click="backupOpen = false">{{ $t("关闭") }}</button>
      </template>
    </el-dialog>

    <el-dialog v-model="visitorOpen" :title="$t('访问端配置')" width="560px" align-center>
      <div class="rows">
        <div class="row">
          <label>{{ $t("监听地址") }}</label>
          <div class="ctl"><el-input v-model="visitor.bindAddr" size="small" /></div>
        </div>
        <div class="row">
          <label>{{ $t("监听端口") }}</label>
          <div class="ctl">
            <el-input-number v-model="visitor.bindPort" :min="1" :max="65535" size="small" controls-position="right" />
            <span class="hint">{{ $t("对方访问 127.0.0.1:该端口 即可") }}</span>
          </div>
        </div>
        <div class="row">
          <label>secretKey</label>
          <div class="ctl">
            <span class="mono">{{ form.secretKey || $t("未设置（请在下方表单填写）") }}</span>
            <span class="hint">{{ $t("访问端必须与服务端使用同一个 secretKey。") }}</span>
          </div>
        </div>
      </div>
      <pre class="mono preview-code">{{ visitorToml }}</pre>
      <div v-if="qrUrl" class="qr-wrap">
        <img :src="qrUrl" alt="visitor" />
        <span class="hint">{{ $t("扫码保存这段配置") }}</span>
      </div>
      <template #footer>
        <button class="btn" @click="copyVisitor">{{ $t("复制配置") }}</button>
        <button class="btn accent" @click="visitorOpen = false">{{ $t("关闭") }}</button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.flex1 {
  flex: 1;
}
.override-note {
  display: flex;
  align-items: center;
  gap: var(--sp-1);
  padding: var(--sp-1) var(--sp-2);
  border: 1px solid var(--amber);
  background: color-mix(in srgb, var(--amber) 10%, transparent);
  color: var(--text);
  font-size: var(--fs-2);
}
.lock-note {
  border-color: color-mix(in srgb, var(--amber) 45%, transparent);
  background: var(--amber-soft);
}

.cfg-lock[inert] {
  opacity: 0.55;
}

.cfg-lock[inert] :deep(.el-input__wrapper),
.cfg-lock[inert] :deep(.el-select__wrapper),
.cfg-lock[inert] :deep(.el-textarea__inner) {
  background: var(--bg-raised);
  box-shadow: 0 0 0 1px var(--line) inset;
}

.cfg-lock[inert] :deep(.el-input__inner) {
  color: var(--text-dim);
  -webkit-text-fill-color: var(--text-dim);
}

.import-note {
  border-color: var(--accent-line);
  background: color-mix(in srgb, var(--accent) 8%, transparent);
}
.override-note .flex1 {
  min-width: 0;
}
.hint.bad {
  color: var(--red);
}
.pad {
  padding: var(--sp-2);
}
.raw-editor :deep(textarea) {
  font-family: var(--font-mono);
  font-size: var(--fs-2);
  line-height: 1.6;
  border-radius: 0;
}
.bk-list {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--line);
  max-height: 320px;
  overflow-y: auto;
}
.bk-row {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  padding: var(--sp-1) var(--sp-2);
  font-size: var(--fs-2);
}
.bk-row + .bk-row {
  border-top: 1px solid var(--line);
}
.bk-time {
  flex: none;
  color: var(--text);
}
.bk-size {
  flex: none;
  color: var(--text-faint);
  font-size: var(--fs-1);
  width: 64px;
  text-align: right;
}
.bk-file {
  flex: 1;
  min-width: 0;
  color: var(--text-faint);
  font-size: var(--fs-1);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.qr-wrap {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  margin-top: var(--sp-2);
}
.qr-wrap img {
  width: 128px;
  height: 128px;
  image-rendering: pixelated;
  background: #fff;
  padding: 4px;
}
.group-label {
  padding: var(--sp-1) var(--sp-2);
  font-size: var(--fs-1);
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--text-faint);
  background: var(--bg);
  border-bottom: 1px solid var(--line);
}
.group-label.os {
  border-top: 1px solid var(--line);
}
.preview-code {
  margin: 0;
  padding: var(--sp-2);
  font-size: var(--fs-2);
  line-height: 1.6;
  color: var(--text-dim);
  overflow-x: auto;
}
</style>

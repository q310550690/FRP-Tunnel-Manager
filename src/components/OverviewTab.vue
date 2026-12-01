<script setup lang="ts">
import { computed, ref } from "vue";
import { ElMessage } from "element-plus";
import { useAppStore } from "@/stores/app";
import type { DiagnosisReport } from "@/types";
import { effectiveServer } from "@/utils/toml";
import { formatBytes, formatMs, formatRate } from "@/utils/format";
import { t as translate } from "@/i18n";
import AppIcon from "./AppIcon.vue";
import LedDot from "./LedDot.vue";

const store = useAppStore();
const p = computed(() => store.selected!);
const srv = computed(() => (p.value ? effectiveServer(p.value, store.server) : store.server));
const tunnel = computed(() => (p.value ? store.tunnelOk[p.value.id] : null));

const address = computed(() => {
  if (!p.value) return "—";
  const t = p.value.proxy.type;
  if (t === "http" || t === "https") {
    if (!srv.value.addr) return translate("未配置服务器");
    return p.value.proxy.customDomain ? `https://${p.value.proxy.customDomain}` : translate("未配置域名");
  }
  if (t === "stcp" || t === "xtcp") return translate("点对点（无需公网端口）");
  if (!srv.value.addr) return translate("未配置服务器");
  return `${srv.value.addr}:${p.value.proxy.remotePort ?? "—"}`;
});

/** 地址是否可直接复制：未配置服务器/域名时这里只是提示文字，不写剪贴板 */
const addressCopyable = computed(() => {
  const proj = p.value;
  if (!proj) return false;
  const type = proj.proxy.type;
  if (type === "http" || type === "https") return !!srv.value.addr && !!proj.proxy.customDomain;
  if (type === "stcp" || type === "xtcp") return true;
  return !!srv.value.addr;
});

function copy() {
  if (!addressCopyable.value) return;
  navigator.clipboard?.writeText(address.value);
}

/** 服务标识：Windows 是服务名，macOS 是 launchd Label（com.sxq.frptm.<id>） */
const serviceId = computed(() => {
  if (!p.value) return "—";
  const prefix = store.platformInfo.labelPrefix;
  return prefix ? `${prefix}${p.value.id}` : p.value.serviceName;
});

/** 底部提示：托管与手动两种模式的行为完全不同 */
const bottomHint = computed(() => {
  if (!p.value) return "";
  if (p.value.state === "external") {
    return translate("由本机其它 frpc 进程运行（{service}），隧道状态来自它的管理接口；本程序无法直接停止它。", {
      service: store.externalService[p.value.id] || translate("外部进程"),
    });
  }
  if (p.value.serviceInstalled) {
    return translate("隧道由本机 {kind} 托管，{autostart}；异常退出会按 3 秒间隔重试。", {
      kind: translate(store.platformInfo.serviceKind),
      autostart: translate(store.platformInfo.autostart),
    });
  }
  return translate("手动模式：由本程序拉起 frpc 进程，退出程序或点「停止」时隧道会断开。");
});

/** 运行方式：本程序进程 / 服务托管 / 外部进程 / 未运行 */
const runMode = computed(() => {
  const proj = p.value;
  if (!proj) return "—";
  if (store.externalRun[proj.id]) return translate("外部进程");
  if (proj.serviceInstalled) return translate("服务托管");
  if (proj.state === "running" || proj.state === "starting" || proj.state === "waiting")
    return translate("手动进程");
  return "—";
});

/** 最近一次真实错误（不是写死的文案） */
const errorText = computed(() => (p.value ? store.projectErrors[p.value.id] : undefined));

/** 真实事件：取当前项目最近 5 条 frpc 日志 */
const events = computed(() => {
  const lines = (p.value ? store.logs : []) as string[];
  return lines
    .slice(-5)
    .reverse()
    .map((raw) => {
      // frpc 日志形如 "2026-11-30 15:52:34.006 [I] [control.go:169] ..."，时间列只取 HH:MM:SS
      const m = raw.match(/(\d{2}:\d{2}:\d{2})(?:\.\d+)?\s*\[([^\]]+)\]\s*(.*)$/);
      if (m) {
        const lvl = m[2].toLowerCase();
        return { t: m[1], text: m[3], lvl: lvl.startsWith("e") ? "err" : lvl.startsWith("w") ? "warn" : "ok" };
      }
      return { t: "", text: raw, lvl: "ok" };
    });
});

/** 连接质量：frpc 没有流量指标，默认显示真实 TCP 往返延迟；填了 frps 面板才有流量 */
const tr = computed(() => (p.value ? store.traffic[p.value.id] : undefined));
const panelMode = computed(() => tr.value?.source === "panel");
const series = computed<number[]>(() => {
  const s = tr.value?.samples ?? [];
  return s.map((x) => (panelMode.value ? (x.inRate + x.outRate) / 2 : x.rtt));
});
const spark = computed(() => {
  const vals = series.value.slice(-48);
  if (vals.length < 2) return "";
  const max = Math.max(...vals, 1);
  const w = 100;
  const h = 34;
  return vals
    .map((v, i) => {
      const x = (i / (vals.length - 1)) * w;
      const y = h - (v / max) * (h - 4) - 2;
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(" ");
});

const rttText = computed(() => {
  const v = tr.value?.rtt ?? 0;
  return v > 0 ? formatMs(v) : "—";
});

// ───────────────────────── 一键诊断 ─────────────────────────
const diagOpen = ref(false);
const diagBusy = ref(false);
const report = ref<DiagnosisReport | null>(null);

const STEP_NAMES: Record<string, string> = {
  config: "配置语法",
  dns: "服务器解析",
  server: "服务器端口",
  tls: "TLS 握手",
  token: "Token 鉴权",
  local: "本地服务端口",
  conflict: "端口 / 名称冲突",
  tunnel: "隧道连接",
};

async function runDiag() {
  const proj = p.value;
  if (!proj) return;
  diagOpen.value = true;
  diagBusy.value = true;
  report.value = null;
  try {
    report.value = await store.diagnose(proj.id);
  } catch (e) {
    ElMessage.error({ message: String(e), duration: 6000, showClose: true });
  } finally {
    diagBusy.value = false;
  }
}
</script>

<template>
  <div v-if="p" class="panel">
    <Teleport to="#ov-actions" defer>
      <button class="btn sm" :title="$t('检查配置、服务器、端口与隧道')" @click="runDiag">
        <AppIcon name="activity" :size="12" />
        {{ $t("诊断") }}
      </button>
      <button class="btn sm accent" :title="$t('复制连接地址')" @click="copy">
        <AppIcon name="copy" :size="12" />
        {{ $t("复制连接") }}
      </button>
    </Teleport>
    <div class="addr-block">
      <div class="label">{{ $t("连接地址") }}</div>
      <div class="addr-row">
        <LedDot :state="p.state" :size="8" />
        <span class="addr mono">{{ address }}</span>
      </div>
      <div class="hint">{{ $t("mstsc / 浏览器 / 客户端都连这里；地址随项目配置实时变化。") }}</div>
    </div>

    <div class="grid">
      <div class="cell">
        <span class="label">{{ $t(store.platformInfo.serviceIdLabel) }}</span>
        <span class="mono val">{{ serviceId }}</span>
      </div>
      <div class="cell">
        <span class="label">{{ !p.version && store.defaultVersion ? $t("frp 版本（全局）") : $t("frp 版本") }}</span>
        <span class="mono val">{{ p.version || store.defaultVersion || $t("未安装") }}</span>
      </div>
      <div class="cell">
        <span class="label">{{ $t("本地监听") }}</span>
        <span class="mono val">{{ p.proxy.localIP }}:{{ p.proxy.localPort }}</span>
      </div>
      <div class="cell">
        <span class="label">{{ $t("进程 PID") }}</span>
        <span class="mono val">{{ p.pid ?? "—" }}</span>
      </div>
      <div class="cell">
        <span class="label">{{ $t("运行时长") }}</span>
        <span class="mono val">{{ p.uptime ? $t(p.uptime) : "—" }}</span>
      </div>
      <div class="cell">
        <span class="label">{{ $t("最后修改") }}</span>
        <span class="mono val">{{ $t(p.updatedAt) }}</span>
      </div>
    </div>

    <div class="section">
      <div class="section-head">
        <span class="label">{{ $t("连接质量") }}</span>
        <span class="hint mono">{{ panelMode ? $t("来自 frps 面板") : $t("服务器往返延迟") }}</span>
      </div>
      <div class="spark-wrap">
        <svg class="spark" viewBox="0 0 100 34" preserveAspectRatio="none">
          <line x1="0" y1="17" x2="100" y2="17" class="spark-mid" />
          <polyline v-if="spark" :points="spark" class="spark-line" />
        </svg>
        <span v-if="!spark" class="spark-empty">{{ $t("启动后开始采样") }}</span>
      </div>
      <div class="t-row">
        <span class="t-name">{{ $t("延迟") }}</span>
        <b class="mono t-val">{{ rttText }}</b>
        <span class="t-name right">{{ $t("连接") }}</span>
        <b class="mono t-val">{{ tr?.conns ?? 0 }}</b>
      </div>
      <template v-if="panelMode">
        <div class="t-row">
          <span class="t-name">{{ $t("今日下行") }}</span>
          <b class="mono t-val">{{ formatBytes(tr?.todayIn ?? 0) }}</b>
          <span class="t-name right">{{ $t("今日上行") }}</span>
          <b class="mono t-val">{{ formatBytes(tr?.todayOut ?? 0) }}</b>
        </div>
        <div class="t-row">
          <span class="t-name">{{ $t("实时下行") }}</span>
          <b class="mono t-val">{{ formatRate(tr?.inRate ?? 0) }}</b>
          <span class="t-name right">{{ $t("实时上行") }}</span>
          <b class="mono t-val">{{ formatRate(tr?.outRate ?? 0) }}</b>
        </div>
      </template>
      <div v-else class="t-note">
        {{ $t("frpc 只提供连接延迟，不提供流量统计；在「设置 → frps 面板」里填写面板地址后，这里会显示今日流量与实时速率。") }}
      </div>
    </div>

    <div class="section">
      <div class="section-head">
        <span class="label">{{ $t("隧道细节") }}</span>
        <span class="hint mono">{{ p.proxy.name }}</span>
      </div>
      <div class="tunnel-body">
        <div class="kv"><span>{{ $t("代理类型") }}</span><b class="mono up">{{ p.proxy.type }}</b></div>
        <div class="kv"><span>{{ $t("公网端口") }}</span><b class="mono">{{ p.proxy.remotePort ?? "—" }}</b></div>
        <div class="kv">
          <span>{{ $t("运行方式") }}</span>
          <b class="mono">{{ runMode }}</b>
        </div>
        <div class="kv">
          <span>{{ $t("服务器") }}</span>
          <b class="mono">{{ srv.addr ? `${srv.addr}:${srv.port}` : $t("未配置服务器") }}</b>
        </div>
        <div class="kv">
          <span>{{ $t("传输") }}</span>
          <b class="mono">{{ srv.protocol.toUpperCase() }}{{ srv.tls ? " · TLS" : "" }}</b>
        </div>
        <div class="kv">
          <span>{{ $t("隧道状态") }}</span>
          <b :class="{ ok: tunnel === true, bad: tunnel === false }">
            <LedDot :state="tunnel === true ? 'running' : tunnel === false ? 'error' : 'stopped'" :size="8" />
            {{ tunnel === true ? $t("已连接") : tunnel === false ? $t("未连接") : $t("未知") }}
          </b>
        </div>
      </div>
    </div>

    <div class="section">
      <div class="section-head">
        <span class="label">{{ $t("最近事件") }}</span>
        <span class="hint mono">{{ $t("来自 frpc 日志") }}</span>
      </div>
      <div v-if="events.length === 0" class="tl-empty muted">{{ $t("暂无事件，启动后这里显示 frpc 的最新日志。") }}</div>
      <div v-for="(e, i) in events" :key="i" class="tl-row">
        <span class="tl-time mono">{{ e.t }}</span>
        <span class="tl-led" :data-lvl="e.lvl" />
        <span class="tl-text">{{ e.text }}</span>
      </div>
    </div>

    <div v-if="errorText" class="err-strip">
      <AppIcon name="warn" :size="14" />
      <span class="err-label">{{ $t("最近一次失败：") }}</span>
      <span class="mono err-text">{{ errorText }}</span>
      <button class="btn sm err-link" @click="store.select(p.id)">{{ $t("查看日志") }}</button>
    </div>
    <div v-else-if="p.state === 'waiting' || p.state === 'starting'" class="warn-strip">
      <AppIcon name="warn" :size="14" />
      {{ store.waitText(p) }}
    </div>
    <div v-else class="ok-strip">
      <AppIcon name="shield" :size="14" />
      {{ bottomHint }}
    </div>

    <el-dialog
      v-model="diagOpen"
      width="520px"
      :show-close="false"
      align-center
      class="diag-dialog"
    >
      <template #header>
        <div class="dlg-head">
          <div class="dlg-title">{{ $t("一键诊断") }}</div>
          <button class="btn icon" @click="diagOpen = false">
            <AppIcon name="close" :size="13" />
          </button>
        </div>
      </template>
      <div v-if="diagBusy" class="diag-loading">{{ $t("正在检测服务器、端口与隧道…") }}</div>
      <template v-else-if="report">
        <div class="diag-summary" :class="{ bad: !report.ok }">
          <AppIcon :name="report.ok ? 'ok' : 'warn'" :size="14" />
          {{ report.ok ? $t("全部检查通过") : $t("有项目需要处理") }}
        </div>
        <div class="diag-list">
          <div v-for="s in report.steps" :key="s.key" class="diag-row">
            <span class="diag-ico" :class="s.ok ? 'ok' : 'bad'">
              <AppIcon :name="s.ok ? 'ok' : 'close'" :size="12" />
            </span>
            <span class="diag-name">{{ $t(STEP_NAMES[s.key] ?? s.key) }}</span>
            <span class="diag-detail mono">{{ s.detail }}</span>
            <span v-if="s.ms" class="diag-ms mono">{{ s.ms }} ms</span>
          </div>
        </div>
      </template>
      <template #footer>
        <div class="dlg-foot">
          <div class="btns">
            <button class="btn" @click="diagOpen = false">{{ $t("关闭") }}</button>
            <button class="btn accent" @click="runDiag">{{ $t("重新检测") }}</button>
          </div>
        </div>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.dlg-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-2);
}
.dlg-title {
  font-size: var(--fs-4);
  font-weight: 600;
}
.dlg-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--sp-2);
}
.btns {
  display: flex;
  gap: var(--sp-2);
}
.addr-block {
  border: 1px solid var(--line);
  background: var(--bg-raised);
  padding: var(--sp-2);
  display: flex;
  flex-direction: column;
  gap: var(--sp-1);
}
.addr-row {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
}
.addr {
  font-size: var(--fs-5);
  letter-spacing: 0.02em;
  color: var(--text);
}

.grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  border-top: 1px solid var(--line);
  border-left: 1px solid var(--line);
}
.cell {
  background: var(--bg-panel);
  border-right: 1px solid var(--line);
  border-bottom: 1px solid var(--line);
  padding: var(--sp-1) var(--sp-2);
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
/* 行高取整，避免 1px 分隔线落在半像素上被渲染成 2px */
.cell > span {
  line-height: 16px;
}
.val {
  font-size: var(--fs-2);
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.spark-wrap {
  position: relative;
  height: 44px;
  margin: var(--sp-2) var(--sp-2) 0;
  border: 1px solid var(--line);
  background: var(--bg-panel);
  overflow: hidden;
}
.spark {
  width: 100%;
  height: 100%;
  display: block;
}
.spark-mid {
  stroke: var(--line);
  stroke-width: 0.4;
  stroke-dasharray: 2 2;
}
.spark-line {
  fill: none;
  stroke: var(--accent);
  stroke-width: 1;
  vector-effect: non-scaling-stroke;
}
.spark-empty {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  font-size: var(--fs-1);
  color: var(--text-faint);
}

.t-row {
  display: flex;
  align-items: center;
  gap: var(--sp-1);
  padding: var(--sp-1) var(--sp-2);
  font-size: var(--fs-1);
  color: var(--text-faint);
}
.t-row + .t-row {
  border-top: 1px solid var(--line);
}
.t-name {
  flex: none;
  color: var(--text-dim);
}
.t-name.right {
  margin-left: auto;
}
.t-val {
  min-width: 58px;
  text-align: right;
  font-size: var(--fs-1);
  color: var(--text);
}
.t-note {
  padding: var(--sp-1) var(--sp-2) var(--sp-2);
  font-size: var(--fs-1);
  line-height: 1.6;
  color: var(--text-faint);
}

.tunnel-body {
  display: grid;
  grid-template-columns: 1fr 1fr;
}
.kv {
  display: flex;
  align-items: center;
  box-sizing: border-box;
  min-height: 30px;
  justify-content: space-between;
  padding: var(--sp-1) var(--sp-2);
  font-size: var(--fs-2);
  color: var(--text-faint);
  border-bottom: 1px solid var(--line);
}
.kv:nth-child(odd) {
  border-right: 1px solid var(--line);
}
.kv:nth-last-child(-n + 2) {
  border-bottom: none;
}
.kv b {
  font-weight: 500;
  color: var(--text);
  font-size: var(--fs-2);
}
.kv b.ok,
.kv b.bad {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-family: inherit;
}
.kv b.ok {
  color: var(--accent);
}
.kv b.bad {
  color: var(--red);
}

.tl-empty {
  padding: var(--sp-2);
  font-size: var(--fs-2);
}

.kv b.up {
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.tl-row {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  padding: var(--sp-1) var(--sp-2);
  font-size: var(--fs-2);
  color: var(--text-dim);
}
.tl-row + .tl-row {
  border-top: 1px solid var(--line);
}
.tl-time {
  width: 74px;
  flex: none;
  font-size: var(--fs-1);
  color: var(--text-faint);
}
.tl-led {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--text-faint);
  flex: none;
}
.tl-led[data-lvl="ok"] {
  background: var(--accent);
  box-shadow: 0 0 5px 0 color-mix(in srgb, var(--accent) 50%, transparent);
}
.tl-led[data-lvl="warn"] {
  background: var(--amber);
}
.tl-led[data-lvl="err"] {
  background: var(--red);
}
.tl-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ok-strip,
.warn-strip,
.err-strip {
  display: flex;
  align-items: center;
  gap: var(--sp-1);
  padding: var(--sp-1) var(--sp-2);
  border: 1px solid var(--line);
  font-size: var(--fs-2);
  color: var(--text-dim);
}
.ok-strip {
  border-color: var(--accent-line);
  background: var(--accent-soft);
}
.warn-strip {
  border-color: color-mix(in srgb, var(--amber) 45%, transparent);
  background: var(--amber-soft);
  color: var(--text);
}
.err-strip {
  border-color: var(--red-line);
  background: var(--red-soft);
  color: var(--text);
}
.err-label {
  flex: none;
  white-space: nowrap;
}
.err-text {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.err-link {
  margin-left: auto;
  flex: none;
}

.diag-loading {
  padding: var(--sp-3);
  text-align: center;
  color: var(--text-faint);
  font-size: var(--fs-2);
}
.diag-summary {
  display: flex;
  align-items: center;
  gap: var(--sp-1);
  padding: var(--sp-1) var(--sp-2);
  margin-bottom: var(--sp-2);
  border: 1px solid var(--accent-line);
  background: var(--accent-soft);
  color: var(--text);
  font-size: var(--fs-2);
}
.diag-summary.bad {
  border-color: var(--red-line);
  background: var(--red-soft);
}
.diag-list {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--line);
}
.diag-row {
  display: flex;
  align-items: center;
  gap: var(--sp-1);
  padding: var(--sp-1) var(--sp-2);
  font-size: var(--fs-2);
}
.diag-row + .diag-row {
  border-top: 1px solid var(--line);
}
.diag-ico {
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  flex: none;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius);
}
.diag-ico.ok {
  color: var(--accent);
  border-color: var(--accent-line);
}
.diag-ico.bad {
  color: var(--red);
  border-color: var(--red-line);
}
.diag-name {
  width: 96px;
  flex: none;
  color: var(--text-dim);
}
.diag-detail {
  flex: 1;
  min-width: 0;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.diag-ms {
  flex: none;
  color: var(--text-faint);
  font-size: var(--fs-1);
}
</style>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import type { ScrollbarInstance } from "element-plus";
import { useAppStore } from "@/stores/app";
import type { IconName } from "@/icons";
import { t } from "@/i18n";
import { stateLabel, templateName } from "@/i18n/labels";
import AppIcon from "./AppIcon.vue";
import OverviewTab from "./OverviewTab.vue";
import ConfigTab from "./ConfigTab.vue";
import LogsTab from "./LogsTab.vue";

const store = useAppStore();
const emit = defineEmits<{
  (e: "new-project"): void;
  (e: "open-guide"): void;
}>();
const p = computed(() => store.selected);
const busy = ref(false);
const ovScroll = ref<ScrollbarInstance>();
const cfgScroll = ref<ScrollbarInstance>();
const logScroll = ref<ScrollbarInstance>();

/** 切换项目时三个滚动区都回到顶部，避免继承上一个项目的位置 */
watch(
  () => store.selectedId,
  async () => {
    await nextTick();
    ovScroll.value?.setScrollTop(0);
    cfgScroll.value?.setScrollTop(0);
    logScroll.value?.setScrollTop(0);
  },
);

const iconName = computed<IconName>(() => (p.value?.icon as IconName) ?? "file");
const installed = computed(() => !!p.value && p.value.serviceInstalled === true);
const isExternal = computed(() => p.value?.state === "external");
const running = computed(
  () =>
    p.value?.state === "running" ||
    p.value?.state === "starting" ||
    p.value?.state === "waiting" ||
    p.value?.state === "external",
);

async function run(fn: () => Promise<void>, ok: string) {
  if (busy.value) return;
  busy.value = true;
  try {
    await fn();
    ElMessage.success(ok);
  } catch (e) {
    const msg = String(e);
    if (store.platformInfo.needsAdmin && /管理员/.test(msg)) {
      try {
        await ElMessageBox.confirm(
          t("安装 / 卸载{kind}需要管理员权限。是否以管理员身份重新启动本程序？", {
            kind: store.platformInfo.serviceKind,
          }),
          t("需要管理员权限"),
          { confirmButtonText: t("以管理员身份重启"), cancelButtonText: t("取消"), type: "warning" },
        );
        await store.relaunchElevated();
        return;
      } catch {
        /* 用户取消 */
      }
    }
    ElMessage.error({ message: msg, duration: 6000, showClose: true });
  } finally {
    busy.value = false;
  }
}

function toggle() {
  if (!p.value) return;
  if (running.value) {
    void run(() => store.stopProject(p.value!.id), t("已停止"));
    return;
  }
  if (isExternal.value) {
    ElMessage.warning(t("外部项目由其它 frpc 进程运行，不能在这里安装或卸载服务"));
    return;
  }
  const miss = missingFrpVersion();
  if (miss !== null) {
    void needFrp(miss);
    return;
  }
  void run(() => store.startProject(p.value!.id), t("已启动，正在连接服务器…"));
}

function restart() {
  if (!p.value) return;
  const miss = missingFrpVersion();
  if (miss !== null) {
    void needFrp(miss);
    return;
  }
  void run(() => store.restartProject(p.value!.id), t("已重启"));
}

function toggleInstall() {
  if (!p.value) return;
  if (installed.value) {
    void run(() => store.uninstallService(p.value!.id), t("服务已卸载"));
    return;
  }
  const miss = missingFrpVersion();
  if (miss !== null) {
    void needFrp(miss);
    return;
  }
  void run(
    () => store.installService(p.value!.id),
    t("已安装为{kind}", { kind: store.platformInfo.serviceKind }),
  );
}

/** 项目当前版本是否可用；不可用时返回版本号（空串表示完全没装） */
function missingFrpVersion(): string | null {
  const proj = p.value;
  if (!proj) return null;
  if (!proj.version && store.defaultVersion) proj.version = store.defaultVersion;
  if (store.isVersionInstalled(proj.version)) return null;
  return proj.version || "";
}

async function removeProject() {
  const proj = p.value;
  if (!proj) return;
  if (proj.serviceInstalled) {
    ElMessage.warning(t("请先卸载服务，再删除项目"));
    return;
  }
  const name = proj.proxy.name || proj.name;
  // 外部导入的项目只是从列表移除，磁盘上的 frpc.toml / 日志属于外部文件，收编后才归本程序管理
  const message = proj.state === "external"
    ? t("「{name}」由本机外部 frpc 进程运行，移除只是从列表移除，不会停止该进程，也不会删除磁盘上的文件。", { name })
    : proj.imported
    ? running.value
      ? t("删除「{name}」只是把它从列表移除，不会删除导入的 frpc.toml 与日志文件。项目正在运行，删除前会先停止。", { name })
      : t("删除「{name}」只是把它从列表移除，不会删除导入的 frpc.toml 与日志文件。", { name })
    : running.value
      ? t("删除「{name}」后，本地的 frpc.toml 与运行日志会一并删除，且无法恢复。项目正在运行，删除前会先停止。", { name })
      : t("删除「{name}」后，本地的 frpc.toml 与运行日志会一并删除，且无法恢复。", { name });
  try {
    await ElMessageBox.confirm(message, proj.imported ? t("移除项目") : t("删除项目"), {
      confirmButtonText: proj.imported ? t("移除") : t("删除"),
      cancelButtonText: t("取消"),
      type: "warning",
      confirmButtonClass: "el-button--danger",
    });
  } catch {
    return;
  }
  const id = proj.id;
  await run(() => store.deleteProject(id), proj.imported ? t("已从列表移除") : t("项目已删除"));
}

/** 未安装 frpc 时的统一提示：确认后直接跳到设置页的 FRP 版本区 */
async function needFrp(version: string) {
  const text = version
    ? t("检测到项目使用的 frp {version} 尚未安装。请先在「设置 → FRP 版本」里安装一个，再回来启动项目或安装服务。", {
        version,
      })
    : t("检测到 FRP 未安装，请先安装一个。安装完成后回到这里，就能启动项目或安装服务。");
  try {
    await ElMessageBox.alert(text, t("需要先安装 FRP 客户端"), {
      confirmButtonText: t("去安装"),
      type: "warning",
    });
  } catch {
    return;
  }
  store.openSettings("frp");
}
</script>

<template>
  <section v-if="p" class="detail">
    <!-- 项目头：唯一一处服务操作入口 -->
    <header class="dhead">
      <div class="title-row">
        <span class="p-ico"><AppIcon :name="iconName" :size="16" /></span>
        <h1>{{ p.proxy.name || p.name }}</h1>
        <span class="tag">{{ templateName(p.templateKey, p.template) }}</span>
        <span
          class="tag"
          :class="{
            on: p.state === 'running',
            err: p.state === 'error',
            info: p.state === 'external',
            warn: p.state === 'waiting' || p.state === 'starting',
          }"
          :title="
            p.state === 'external'
              ? $t('由本机其它 frpc 进程运行，本程序无法停止它')
              : p.state === 'waiting' || p.state === 'starting'
                ? store.waitText(p)
                : undefined
          "
        >
          {{ stateLabel(p.state) }}
        </span>
        <span
          v-if="store.platformInfo.needsAdmin && !store.isAdmin"
          class="tag"
          :title="$t('安装 / 卸载服务需要管理员权限')"
          >{{ $t("非管理员") }}</span
        >
        <span v-if="p.imported" class="tag ext" :title="$t('由外部文件导入，使用项目自带的 frp 版本')">{{
          $t("外部导入")
        }}</span>
        <span
          v-if="installed"
          class="tag on"
          :title="$t('由{kind}托管运行', { kind: store.platformInfo.serviceKind })"
          >{{ $t("服务") }}</span
        >
      </div>
      <div class="actions">
        <button
          class="btn"
          data-guide="start"
          :disabled="busy || installed || !!store.externalRun[p.id]"
          :title="store.externalRun[p.id] ? $t('由本机其它 frpc 进程运行，本程序无法停止它') : undefined"
          @click="toggle"
        >
          <AppIcon :name="running ? 'stop' : 'play'" :size="13" />
          {{ running ? $t("停止") : $t("启动") }}
        </button>
        <button
          class="btn"
          data-guide="start"
          :disabled="busy || installed || !!store.externalRun[p.id]"
          :title="store.externalRun[p.id] ? $t('由本机其它 frpc 进程运行，本程序无法停止它') : undefined"
          @click="restart"
        >
          <AppIcon name="restart" :size="13" />
          {{ $t("重启") }}
        </button>
        <button
          class="btn"
          :class="installed ? 'danger' : 'accent'"
          :disabled="busy || isExternal"
          :title="isExternal ? $t('外部项目由其它 frpc 进程运行，不能在这里安装或卸载服务') : undefined"
          @click="toggleInstall"
        >
          <AppIcon :name="installed ? 'uninstall' : 'install'" :size="13" />
          {{ installed ? $t("卸载服务") : $t("安装服务") }}
        </button>
        <button
          class="btn danger"
          :disabled="busy"
          :title="p.imported ? $t('从列表移除，不删除导入的 frpc.toml 与日志') : $t('删除项目及本地配置与日志')"
          @click="removeProject"
        >
          <AppIcon name="trash" :size="13" />
          {{ p.imported ? $t("移除") : $t("删除") }}
        </button>
      </div>
    </header>

    <!-- 上：左概述 / 右配置 -->
    <div class="panels">
      <section class="pane">
        <div class="pane-head">
          <span class="label">{{ $t("概述") }}</span>
          <span class="hint mono">{{ p.proxy.name }}</span>
          <span id="ov-actions" class="pane-actions"></span>
        </div>
        <div class="pane-body"><el-scrollbar ref="ovScroll"><OverviewTab /></el-scrollbar></div>
      </section>

      <section class="pane pane-config">
        <div class="pane-head">
          <span class="label">{{ $t("配置") }}</span>
          <span class="hint mono">frpc.toml</span>
          <span id="cfg-actions" class="pane-actions"></span>
        </div>
        <div class="pane-body"><el-scrollbar ref="cfgScroll"><ConfigTab /></el-scrollbar></div>
      </section>
    </div>

    <!-- 下：日志占满整行 -->
    <section class="pane logs-pane">
      <div class="pane-body"><el-scrollbar ref="logScroll"><LogsTab /></el-scrollbar></div>
    </section>
  </section>

  <!-- 没有项目 / 没有选中项目时的空状态 -->
  <section v-else class="detail empty">
    <div class="empty-wrap">
      <div class="empty-ico"><AppIcon :name="store.projects.length ? 'inbox' : 'plus'" :size="24" /></div>
      <h2>{{ store.projects.length ? $t("选择一个项目") : $t("还没有项目") }}</h2>
      <p v-if="store.projects.length">{{ $t("从左侧列表选择要管理的隧道，或者新建一个项目。") }}</p>
      <p v-else>
        {{ $t("先安装 frpc、配置服务器，再新建第一条隧道。frpc、配置与日志都放在程序目录，便携、不写系统目录。") }}
      </p>
      <div class="empty-actions">
        <button class="btn accent" @click="emit('new-project')">
          <AppIcon name="plus" :size="12" />
          {{ $t("新建项目") }}
        </button>
        <button class="btn" @click="emit('open-guide')">
          <AppIcon name="bolt" :size="12" />
          {{ $t("新手引导") }}
        </button>
        <button class="btn" :title="$t('扫描本机已有 frpc.toml 并导入为项目')" @click="store.openTomlScan()">
          <AppIcon name="search" :size="12" />
          {{ $t("扫描本机 TOML") }}
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.detail {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  background: var(--bg-panel);
  min-height: 0;
}

.dhead {
  height: 46px;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-2);
  padding: 0 var(--sp-2);
  border-bottom: 1px solid var(--line);
}
.title-row {
  display: flex;
  align-items: center;
  gap: var(--sp-1);
  min-width: 0;
}
.p-ico {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  flex: none;
  color: var(--accent);
  border: 1px solid var(--line-strong);
  border-radius: var(--radius);
}
h1 {
  margin: 0;
  font-size: var(--fs-4);
  font-weight: 600;
  letter-spacing: 0.01em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.actions {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  flex: none;
}

.panels {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 400px;
}
.pane {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
}
.pane-config {
  border-left: 1px solid var(--line);
}
.pane-head {
  height: 34px;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: var(--sp-1);
  padding: 0 var(--sp-2);
  border-bottom: 1px solid var(--line);
  background: var(--bg-raised);
}
.pane-actions {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: var(--sp-1);
}
.pane-body {
  flex: 1;
  min-height: 0;
}
.pane-body :deep(.el-scrollbar) {
  height: 100%;
}
.muted {
  color: var(--text-faint);
}

.logs-pane {
  flex: none;
  height: 210px;
  border-top: 1px solid var(--line);
  min-height: 0;
}

.detail.empty {
  align-items: center;
  justify-content: center;
  background:
    radial-gradient(80% 120% at 50% 0%, color-mix(in srgb, var(--accent) 6%, transparent), transparent 60%),
    var(--bg-panel);
}
.empty-wrap {
  width: min(430px, 86%);
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  padding: 28px;
}
.empty-ico {
  width: 52px;
  height: 52px;
  display: grid;
  place-items: center;
  color: var(--accent);
  border: 1px solid color-mix(in srgb, var(--accent) 35%, var(--line));
  border-radius: var(--radius);
  background: color-mix(in srgb, var(--accent) 8%, transparent);
  margin-bottom: 14px;
}
.empty-wrap h2 {
  margin: 0 0 8px;
  font-size: 17px;
  font-weight: 600;
}
.empty-wrap p {
  margin: 0;
  font-size: var(--fs-2);
  line-height: 1.7;
  color: var(--text-faint);
  max-width: 380px;
}
.empty-actions {
  display: flex;
  gap: 8px;
  margin-top: 18px;
}
@media (max-width: 1200px) {
  .panels {
    grid-template-columns: minmax(0, 1fr) 320px;
  }
}
</style>

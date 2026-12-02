<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { invoke } from "@tauri-apps/api/core";
import { useAppStore } from "@/stores/app";
import { effectiveServer } from "@/utils/toml";
import type { IconName } from "@/icons";
import { PROJECT_COLORS } from "@/icons";
import AppIcon from "./AppIcon.vue";
import LedDot from "./LedDot.vue";
import { t } from "@/i18n";
import { stateLabel } from "@/i18n/labels";
import type { Project } from "@/types";

const store = useAppStore();
const emit = defineEmits<{
  (e: "new-project"): void;
  (e: "open-guide"): void;
}>();

function iconOf(p: Project): IconName {
  return (p.icon as IconName) ?? "file";
}

function colorOf(p: Project, index: number): string {
  return p.color ?? PROJECT_COLORS[index % PROJECT_COLORS.length];
}

/** 侧栏第二行与「复制链接」共用：就是连接地址本身，不带类型/协议 */
function addressOf(p: Project) {
  const addr = effectiveServer(p, store.server).addr;
  const type = p.proxy.type;
  if (type === "http" || type === "https") {
    if (!addr) return t("未配置服务器");
    return p.proxy.customDomain ? `https://${p.proxy.customDomain}` : t("未配置域名");
  }
  if (type === "stcp" || type === "xtcp") return t("点对点（无需公网端口）");
  if (!addr) return t("未配置服务器");
  return p.proxy.remotePort ? `${addr}:${p.proxy.remotePort}` : t("无公网端口");
}

/** 提示文字（未配置服务器/域名）不写剪贴板 */
function addressCopyable(p: Project): boolean {
  const addr = effectiveServer(p, store.server).addr;
  const type = p.proxy.type;
  if (type === "http" || type === "https") return !!addr && !!p.proxy.customDomain;
  if (type === "stcp" || type === "xtcp") return true;
  return !!addr;
}

const list = computed(() => store.filtered);

// ───────────────────────── 右键菜单 ─────────────────────────
const menu = ref<{ x: number; y: number; p: Project } | null>(null);

function openMenu(e: MouseEvent, p: Project) {
  e.preventDefault();
  // 右键只弹菜单，不切换当前项目：菜单动作都基于 p，无需改动选中态
  menu.value = {
    x: Math.min(e.clientX, window.innerWidth - 200),
    y: Math.min(e.clientY, window.innerHeight - 340),
    p,
  };
}

function closeMenu() {
  menu.value = null;
}

/** 右键菜单里的启停动作：与详情页按钮走同一套 store 方法 */
async function runAction(kind: "start" | "stop" | "restart") {
  const p = menu.value?.p;
  if (!p) return;
  closeMenu();
  try {
    if (kind === "start") await store.startProject(p.id);
    else if (kind === "stop") await store.stopProject(p.id);
    else await store.restartProject(p.id);
  } catch (e) {
    ElMessage.error({ message: String(e).replace(/^Error:\s*/, ""), duration: 6000, showClose: true });
  }
}

/** 剪贴板在窗口失焦时会拒绝写入，退回到选择文本 + execCommand */
function legacyCopy(text: string): boolean {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.top = "-1000px";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}

async function copyLink() {
  const p = menu.value?.p;
  if (!p) return;
  closeMenu();
  const text = addressOf(p);
  if (!addressCopyable(p)) {
    ElMessage.warning(text);
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    if (!legacyCopy(text)) {
      ElMessage.error(t("复制失败"));
      return;
    }
  }
  ElMessage.success(t("已复制连接地址"));
}

async function renameProject() {
  const p = menu.value?.p;
  if (!p) return;
  closeMenu();
  try {
    const { value } = await ElMessageBox.prompt(t("项目名称"), t("重命名项目"), {
      inputValue: p.proxy.name || p.name,
      confirmButtonText: t("保存"),
      cancelButtonText: t("取消"),
      inputValidator: (v: string) => (v.trim() ? true : t("名称不能为空")),
    });
    store.renameProject(p.id, value.trim());
    ElMessage.success(t("已重命名"));
  } catch {
    /* 用户取消 */
  }
}

function duplicateProject() {
  const p = menu.value?.p;
  if (!p) return;
  closeMenu();
  try {
    store.duplicateProject(p.id);
    ElMessage.success(t("已复制项目"));
  } catch (e) {
    ElMessage.error(String(e));
  }
}

async function openProjectDir() {
  const p = menu.value?.p;
  if (!p) return;
  closeMenu();
  try {
    const dir = await invoke<string>("project_dir_path", { id: p.id });
    const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
    await revealItemInDir(dir);
  } catch (e) {
    ElMessage.error(String(e));
  }
}

async function exportProject() {
  const p = menu.value?.p;
  if (!p) return;
  closeMenu();
  try {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const path = await save({
      defaultPath: `${p.proxy.name || p.name}.frptm`,
      filters: [{ name: t("FRP Tunnel Manager 项目"), extensions: ["frptm"] }],
    });
    if (!path) return;
    await store.writeTextFile(path, store.exportProjectText(p.id));
    ElMessage.success(t("已导出项目"));
  } catch (e) {
    ElMessage.error(String(e));
  }
}

async function importProject() {
  try {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const path = await open({
      multiple: false,
      filters: [{ name: t("FRP Tunnel Manager 项目"), extensions: ["frptm", "json"] }],
    });
    if (typeof path !== "string") return;
    const text = await invoke<string>("config_read_file", { path });
    const id = store.importProjectText(text);
    ElMessage.success(t("已导入项目"));
    // 导入后自动选中，方便直接检查配置
    store.select(id);
  } catch (e) {
    ElMessage.error(String(e));
  }
}

function viewLog() {
  const p = menu.value?.p;
  if (!p) return;
  store.select(p.id);
  closeMenu();
}
/** 右键菜单删除：与详情面板确认口径一致，服务托管的项目需先卸载服务 */
/** 进程/服务在跑的状态（含本程序拉起与外部进程） */
function live(p: Project): boolean {
  return (
    p.state === "running" ||
    p.state === "starting" ||
    p.state === "waiting" ||
    p.state === "external"
  );
}

/** 已经连上、可以停止/重启的状态 */
function runningNow(p: Project): boolean {
  return p.state === "running" || p.state === "waiting" || p.state === "external";
}

/** 外部进程运行的项目：确认后收编为本程序管理的内部项目 */
async function adoptExternal() {
  const p = menu.value?.p;
  if (!p) return;
  closeMenu();
  const target = store.defaultVersion || store.versions[0] || "";
  if (!target) {
    ElMessage.warning(t("请先在设置里安装并指定一个 frp 版本"));
    return;
  }
  try {
    await ElMessageBox.confirm(
      t("转为内部项目后，本程序会接管这份配置（写入 projects/{id}/frpc.toml，并使用系统 frp 版本 {version}）。外部 frpc 进程如果还在运行，请先手动停止，否则两边会重复转发。", { id: p.id, version: target }),
      t("转为内部项目"),
      { confirmButtonText: t("转为内部项目"), cancelButtonText: t("取消"), type: "info" },
    );
  } catch {
    return;
  }
  try {
    await store.adoptImportedProject(p.id, target);
    ElMessage.success(t("已转为内部项目"));
  } catch (e) {
    ElMessage.error(String(e).replace(/^Error:\s*/, ""));
  }
}

async function removeProject() {
  const p = menu.value?.p;
  if (!p) return;
  closeMenu();
  if (p.serviceInstalled) {
    ElMessage.warning(t("请先卸载服务，再删除项目"));
    return;
  }
  const name = p.proxy.name || p.name;
  // 外部导入的项目只是从列表移除，磁盘上的 frpc.toml / 日志属于外部文件，收编后才归本程序管理
  const message = p.state === "external"
    ? t("「{name}」由本机外部 frpc 进程运行，移除只是从列表移除，不会停止该进程，也不会删除磁盘上的文件。", { name })
    : p.imported
    ? runningNow(p)
      ? t("删除「{name}」只是把它从列表移除，不会删除导入的 frpc.toml 与日志文件。项目正在运行，删除前会先停止。", { name })
      : t("删除「{name}」只是把它从列表移除，不会删除导入的 frpc.toml 与日志文件。", { name })
    : runningNow(p)
      ? t("删除「{name}」后，本地的 frpc.toml 与运行日志会一并删除，且无法恢复。项目正在运行，删除前会先停止。", { name })
      : t("删除「{name}」后，本地的 frpc.toml 与运行日志会一并删除，且无法恢复。", { name });
  try {
    await ElMessageBox.confirm(message, p.imported || p.state === "external" ? t("移除项目") : t("删除项目"), {
      confirmButtonText: p.imported || p.state === "external" ? t("移除") : t("删除"),
      cancelButtonText: t("取消"),
      type: "warning",
      confirmButtonClass: "el-button--danger",
    });
  } catch {
    return;
  }
  try {
    await store.deleteProject(p.id);
    ElMessage.success(p.imported ? t("已从列表移除") : t("项目已删除"));
  } catch (e) {
    ElMessage.error(String(e).replace(/^Error:\s*/, ""));
  }
}


const onKey = (e: KeyboardEvent) => {
  if (e.key === "Escape") closeMenu();
};
onMounted(() => {
  window.addEventListener("resize", closeMenu);
  window.addEventListener("keydown", onKey);
});
onBeforeUnmount(() => {
  window.removeEventListener("resize", closeMenu);
  window.removeEventListener("keydown", onKey);
});
</script>

<template>
  <aside class="rail">
    <div class="rail-head">
      <label class="search">
        <AppIcon name="search" :size="12" />
        <input v-model="store.query" type="text" :placeholder="$t('搜索项目、模板或端口')" spellcheck="false" />
        <button v-if="store.query" class="clear" :title="$t('清空')" @click="store.query = ''">
          <AppIcon name="close" :size="11" />
        </button>
      </label>
      <button class="btn icon" :title="$t('导入项目')" @click="importProject">
        <AppIcon name="file" :size="15" />
      </button>
      <button class="btn icon solid" data-guide="new-project" :title="$t('新建项目')" @click="emit('new-project')">
        <AppIcon name="plus" :size="16" />
      </button>
    </div>

    <el-scrollbar class="rail-scroll">
      <div class="rail-list">
      <button
        v-for="(p, i) in list"
        :key="p.id"
        class="item"
        :class="{ active: p.id === store.selectedId }"
        :style="{ '--pc': colorOf(p, i) }"
        @click="store.select(p.id)"
        @contextmenu="openMenu($event, p)"
      >
        <span class="ico"><AppIcon :name="iconOf(p)" :size="16" /></span>
        <div class="meta">
          <div class="line-1">
            <span class="name">{{ p.proxy.name || p.name }}</span>
            <span
              class="state"
              :title="p.state === 'waiting' || p.state === 'starting' ? store.waitText(p) : undefined"
            >
              <LedDot :state="p.state" :size="6" :pulse="false" />
              {{ stateLabel(p.state) }}
            </span>
          </div>
          <div class="line-2">
            <span class="ep mono" :title="addressOf(p)">{{ addressOf(p) }}</span>
          </div>
        </div>
      </button>

      <div v-if="list.length === 0" class="empty">
        <AppIcon :name="store.projects.length === 0 && !store.query ? 'plus' : 'inbox'" :size="18" />
        <span v-if="store.query">{{ $t("没有匹配「{query}」的项目", { query: store.query }) }}</span>
        <span v-else-if="store.projects.length === 0">{{ $t("还没有项目，先创建第一条隧道") }}</span>
        <span v-else>{{ $t("该状态下没有项目") }}</span>
        <div v-if="store.projects.length === 0 && !store.query" class="empty-actions">
          <button class="btn sm accent" @click="emit('new-project')">
            <AppIcon name="plus" :size="11" />
            {{ $t("新建项目") }}
          </button>
          <button class="btn sm" data-guide="scan" :title="$t('扫描本机已有 frpc.toml 并导入为项目')" @click="store.openTomlScan()">
            <AppIcon name="search" :size="11" />
            {{ $t("扫描 TOML") }}
          </button>
          <button class="btn sm" @click="emit('open-guide')">
            <AppIcon name="bolt" :size="11" />
            {{ $t("新手引导") }}
          </button>
        </div>
      </div>
      </div>
    </el-scrollbar>
    <Teleport to="body">
      <div v-if="menu" class="ctx-backdrop" @mousedown="closeMenu" @contextmenu.prevent="closeMenu" />
      <div v-if="menu" class="ctx-menu" :style="{ left: menu.x + 'px', top: menu.y + 'px' }" @mousedown.stop>
        <template v-if="menu.p.state !== 'external'">
          <button
            class="ctx-item"
            :disabled="live(menu.p)"
            @click="runAction('start')"
          >
            <AppIcon name="play" :size="13" />{{ $t("启动") }}
          </button>
          <button
            class="ctx-item"
            :disabled="!live(menu.p)"
            @click="runAction('stop')"
          >
            <AppIcon name="stop" :size="13" />{{ $t("停止") }}
          </button>
          <button
            class="ctx-item"
            :disabled="!runningNow(menu.p)"
            @click="runAction('restart')"
          >
            <AppIcon name="restart" :size="13" />{{ $t("重启") }}
          </button>
        </template>
        <button v-else class="ctx-item" @click="adoptExternal">
          <AppIcon name="adopt" :size="13" />{{ $t("转为内部项目") }}
        </button>
        <div class="ctx-sep" />
        <button class="ctx-item" @click="renameProject">
          <AppIcon name="file" :size="13" />{{ $t("重命名") }}
        </button>
        <button class="ctx-item" @click="duplicateProject">
          <AppIcon name="copy" :size="13" />{{ $t("复制项目") }}
        </button>
        <button class="ctx-item" @click="copyLink">
          <AppIcon name="link" :size="13" />{{ $t("复制链接") }}
        </button>
        <div class="ctx-sep" />
        <button class="ctx-item" @click="openProjectDir">
          <AppIcon name="folder" :size="13" />{{ $t("在资源管理器中打开") }}
        </button>
        <button class="ctx-item" @click="viewLog">
          <AppIcon name="terminal" :size="13" />{{ $t("查看日志") }}
        </button>
        <button class="ctx-item" @click="exportProject">
          <AppIcon name="down" :size="13" />{{ $t("导出项目配置") }}
        </button>
        <div class="ctx-sep" />
        <button class="ctx-item danger" @click="removeProject">
          <AppIcon name="trash" :size="13" />{{ menu?.p?.imported ? $t("移除项目") : $t("删除项目") }}
        </button>
      </div>
    </Teleport>
  </aside>
</template>

<style scoped>
.rail {
  width: var(--w-rail);
  flex: none;
  display: flex;
  flex-direction: column;
  background: var(--bg-panel);
  border-right: 1px solid var(--line);
  min-height: 0;
}

.rail-head {
  height: 46px;
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  padding: 0 var(--sp-2);
  border-bottom: 1px solid var(--line);
}

.search {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: var(--sp-1);
  height: 26px;
  padding: 0 var(--sp-1);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  color: var(--text-faint);
  transition: border-color 0.1s ease;
}
.search:focus-within {
  border-color: var(--accent);
}
.search input {
  flex: 1;
  min-width: 0;
  background: transparent;
  border: 0;
  outline: 0;
  color: var(--text);
  font-family: inherit;
  font-size: var(--fs-2);
}
.search input::placeholder {
  color: var(--text-faint);
}
.clear {
  display: grid;
  place-items: center;
  width: 16px;
  height: 16px;
  background: transparent;
  border: 0;
  color: var(--text-faint);
  cursor: pointer;
}
.clear:hover {
  color: var(--text);
}

/* 4) 列表加内边距 */
.rail-scroll {
  flex: 1;
  min-height: 0;
}
.rail-list {
  padding: var(--sp-2);
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
}

.item {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  width: 100%;
  padding: var(--sp-1) var(--sp-2);
  text-align: left;
  background: transparent;
  border: 1px solid transparent;
  border-left: 2px solid transparent;
  border-radius: var(--radius);
  color: var(--text-dim);
  font-family: inherit;
  cursor: pointer;
  transition: background-color 0.1s ease, border-color 0.1s ease;
}
.item:hover {
  background: var(--bg-hover);
}
.item.active {
  background: var(--bg-raised);
  border-color: var(--line);
  border-left-color: var(--pc);
}
.ico {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  flex: none;
  color: var(--pc);
  border: 1px solid color-mix(in srgb, var(--pc) 26%, transparent);
  background: color-mix(in srgb, var(--pc) 8%, transparent);
  border-radius: var(--radius);
}
.meta {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.line-1 {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-1);
  min-width: 0;
  height: 16px;
  line-height: 16px;
}
.state {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-1);
  flex: none;
  font-size: var(--fs-1);
  color: var(--text-faint);
  white-space: nowrap;
}
.name {
  min-width: 0;
  font-size: var(--fs-3);
  font-weight: 500;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.line-2 {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: var(--fs-1);
  color: var(--text-faint);
  min-width: 0;
  height: 12px;
  line-height: 12px;
}
.ep {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ctx-backdrop {
  position: fixed;
  inset: 0;
  z-index: 900;
}
.ctx-menu {
  position: fixed;
  z-index: 901;
  min-width: 168px;
  padding: 4px;
  background: var(--bg-raised);
  border: 1px solid var(--line-strong);
  border-radius: var(--radius);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.16);
}
.ctx-item {
  display: flex;
  align-items: center;
  gap: var(--sp-1);
  width: 100%;
  padding: 6px var(--sp-1);
  background: transparent;
  border: 0;
  border-radius: var(--radius);
  color: var(--text-dim);
  font-family: inherit;
  font-size: var(--fs-2);
  text-align: left;
  cursor: pointer;
}
.ctx-item:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--text);
}
.ctx-item:disabled {
  opacity: 0.45;
  cursor: default;
}
.ctx-item.danger {
  color: var(--red);
}
.ctx-item.danger:hover {
  background: color-mix(in srgb, var(--red) 12%, transparent);
  color: var(--red);
}
.ctx-sep {
  height: 1px;
  margin: 4px 2px;
  background: var(--line);
}

.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--sp-1);
  padding: var(--sp-3);
  text-align: center;
  font-size: var(--fs-2);
  color: var(--text-faint);
}
.empty-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 6px;
  margin-top: 8px;
}
</style>

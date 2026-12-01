<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ElMessage } from "element-plus";
import AppIcon from "./AppIcon.vue";
import { useAppStore } from "@/stores/app";
import { t } from "@/i18n";

const store = useAppStore();
const picked = ref<string[]>([]);

const count = computed(() => store.tomlCandidates.length);
const selectable = computed(() =>
  store.tomlCandidates.filter((c) => !store.isTomlImported(c.path)),
);
const allPicked = computed(
  () => selectable.value.length > 0 && picked.value.length === selectable.value.length,
);

watch(
  () => store.tomlScanOpen,
  (open) => {
    if (open) {
      picked.value = [];
      void store.scanLocalToml();
    }
  },
);

function toggle(path: string) {
  if (store.isTomlImported(path)) return;
  picked.value = picked.value.includes(path)
    ? picked.value.filter((p) => p !== path)
    : [...picked.value, path];
}

function toggleAll() {
  picked.value = allPicked.value ? [] : selectable.value.map((c) => c.path);
}

async function pickDir() {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const dir = await open({ directory: true, multiple: false, title: t("选择 frpc.toml 所在的文件夹") });
  if (!dir) return;
  const found = await store.scanTomlDir(String(dir));
  if (!found) ElMessage.warning(t("该目录下没有找到 frpc.toml"));
}

async function doImport() {
  const paths = picked.value.length
    ? picked.value
    : selectable.value.map((c) => c.path);
  if (!paths.length) {
    ElMessage.warning(t("选中的配置都已经导入过了"));
    return;
  }
  const r = await store.importTomlFiles(paths);
  if (r.projects > 0) {
    ElMessage.success(t("已导入 {count} 个项目", { count: r.projects }));
  }
  if (r.failed.length) {
    ElMessage.error(t("有 {count} 个文件导入失败", { count: r.failed.length }));
  }
  if (r.skipped) {
    ElMessage.warning(t("已跳过 {count} 个已导入的配置", { count: r.skipped }));
  }
  if (r.projects > 0) store.closeTomlScan();
}
</script>

<template>
  <el-dialog
    :model-value="store.tomlScanOpen"
    width="640"
    :show-close="false"
    :close-on-click-modal="false"
    :close-on-press-escape="false"
    align-center
    class="toml-dialog"
    @close="store.closeTomlScan()"
  >
    <template #header>
      <div class="dlg-head">
        <span class="dlg-title">{{ $t("扫描本机 TOML") }}</span>
        <button class="btn icon" :title="$t('关闭')" @click="store.closeTomlScan()">
          <AppIcon name="close" :size="12" />
        </button>
      </div>
    </template>

    <div class="dlg-body">
      <div class="scan-head">
        <span class="hint">
          <template v-if="store.tomlScanning">{{ $t("正在扫描…") }}</template>
          <template v-else-if="count">{{ $t("扫描到 {count} 个 frpc.toml", { count }) }}</template>
          <template v-else>{{ $t("没有找到 frpc.toml。可以点「选择目录…」指定它所在的文件夹。") }}</template>
        </span>
        <span class="spacer" />
        <button v-if="count" class="btn sm" @click="toggleAll">
          <AppIcon name="ok" :size="11" />{{ allPicked ? $t("取消全选") : $t("全选") }}
        </button>
        <button class="btn sm" :disabled="store.tomlScanning" @click="pickDir">
          <AppIcon name="folder" :size="11" />
          {{ $t("选择目录…") }}
        </button>
        <button class="btn sm" :disabled="store.tomlScanning" @click="store.scanLocalToml()">
          <AppIcon name="refresh" :size="11" :class="{ spin: store.tomlScanning }" />
          {{ $t("重新扫描") }}
        </button>
      </div>

      <el-scrollbar v-if="count" class="scan-list">
        <button
          v-for="c in store.tomlCandidates"
          :key="c.path"
          class="scan-row"
          :class="{ on: picked.includes(c.path), done: store.isTomlImported(c.path) }"
          :disabled="store.isTomlImported(c.path)"
          @click="toggle(c.path)"
        >
          <span class="tick"><AppIcon v-if="picked.includes(c.path)" name="ok" :size="11" /></span>
          <span class="scan-txt">
            <span class="mono path" :title="c.path">{{ c.path }}</span>
            <span class="meta">
              <span class="mono">{{ c.server || $t("未指定服务器") }}</span>
              <span class="dot">·</span>
              <span>{{ $t("{n} 个代理", { n: c.proxies }) }}</span>
              <span v-if="store.isTomlImported(c.path)" class="tag ext">{{ $t("已导入") }}</span>
            </span>
          </span>
        </button>
      </el-scrollbar>
    </div>

    <template #footer>
      <div class="dlg-foot">
        <span class="hint">{{ $t("导入后可在配置页逐个调整") }}</span>
        <span class="spacer" />
        <button class="btn" @click="store.closeTomlScan()">{{ $t("取消") }}</button>
        <button class="btn accent" :disabled="!count || store.tomlImporting" @click="doImport">
          <AppIcon name="down" :size="12" />
          {{ store.tomlImporting ? $t("导入中…") : $t("导入选中") }}
        </button>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.dlg-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.dlg-title {
  font-size: var(--fs-4);
  color: var(--text);
}
.dlg-body {
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
  min-height: 110px;
}
.scan-head {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
}
.scan-list {
  max-height: 360px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--bg-raised);
}
.scan-row {
  display: flex;
  align-items: flex-start;
  gap: var(--sp-2);
  width: 100%;
  padding: var(--sp-2);
  border: 0;
  border-bottom: 1px solid var(--line);
  background: transparent;
  color: var(--text);
  text-align: left;
  cursor: pointer;
}
.scan-row:last-child {
  border-bottom: 0;
}
.scan-row:hover {
  background: var(--bg-hover);
}
.scan-row.on {
  background: color-mix(in srgb, var(--accent) 10%, transparent);
}
.tick {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  margin-top: 2px;
  border: 1px solid var(--line-strong);
  border-radius: 3px;
  color: var(--accent);
  background: var(--bg-panel);
}
.scan-txt {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.path {
  font-size: var(--fs-2);
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.meta {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: var(--fs-1);
  color: var(--text-faint);
}
.dot {
  opacity: 0.6;
}
.dlg-foot {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
}
.spacer {
  flex: 1;
}
.spin {
  animation: spin 1s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
</style>

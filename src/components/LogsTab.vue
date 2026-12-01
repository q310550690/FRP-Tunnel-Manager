<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { useAppStore } from "@/stores/app";
import { t } from "@/i18n";
import AppIcon from "./AppIcon.vue";

const store = useAppStore();
const logPath = computed(() => (store.selectedId ? `./projects/${store.selectedId}/frpc.log` : ""));
type Level = "all" | "info" | "warn" | "error";
const level = ref<Level>("all");
const q = ref("");
const root = ref<HTMLElement>();

const isError = (l: string) => /\[E\]|level=error|\bERROR\b|\bERRO\b/i.test(l);
const isWarn = (l: string) => /\[W\]|level=warn|\bWARN\b/i.test(l);

const counts = computed(() => {
  let err = 0;
  let warn = 0;
  for (const l of store.logs) {
    if (isError(l)) err++;
    else if (isWarn(l)) warn++;
  }
  return { all: store.logs.length, err, warn, info: store.logs.length - err - warn };
});

const view = computed(() => {
  const kw = q.value.trim().toLowerCase();
  const rows: { l: string; no: number }[] = [];
  store.logs.forEach((l, i) => {
    if (level.value === "error" && !isError(l)) return;
    if (level.value === "warn" && !isWarn(l)) return;
    if (level.value === "info" && (isError(l) || isWarn(l))) return;
    if (kw && !l.toLowerCase().includes(kw)) return;
    rows.push({ l, no: i + 1 });
  });
  return rows;
});

function cls(line: string) {
  if (isError(line)) return "err";
  if (isWarn(line)) return "warn";
  return "";
}

function scroller(): HTMLElement | null {
  return (root.value?.closest(".el-scrollbar__wrap") as HTMLElement | null) ?? null;
}

function scrollToBottom() {
  const wrap = scroller();
  if (wrap) wrap.scrollTop = wrap.scrollHeight;
}

watch(
  () => [view.value.length, store.selectedId],
  async () => {
    if (!store.logAutoScroll) return;
    await nextTick();
    scrollToBottom();
  },
);

watch(
  () => store.logAutoScroll,
  async (on) => {
    if (!on) return;
    await nextTick();
    scrollToBottom();
  },
);

onMounted(scrollToBottom);

async function clearLog() {
  const id = store.selectedId;
  if (!id) return;
  try {
    await ElMessageBox.confirm(
      t("清空后会同时删除磁盘上的 frpc.log 与内存里的日志，历史记录将无法找回。"),
      t("清空运行日志"),
      { confirmButtonText: t("清空"), cancelButtonText: t("取消"), type: "warning" },
    );
  } catch {
    return;
  }
  await store.clearProjectLog(id);
  ElMessage.success(t("日志已清空"));
}

async function exportLog() {
  const id = store.selectedId;
  if (!id) return;
  if (!("__TAURI_INTERNALS__" in window)) {
    ElMessage.warning(t("浏览器预览无法保存文件，请在桌面应用中使用"));
    return;
  }
  try {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const p = await save({
      title: t("导出运行日志"),
      defaultPath: `frpc-${id}.log`,
      filters: [{ name: t("日志文件"), extensions: ["log", "txt"] }],
    });
    if (!p) return;
    const text = await store.projectLogText(id);
    await store.writeTextFile(p, text);
    ElMessage.success(t("日志已导出"));
  } catch (e) {
    ElMessage.error({ message: String(e), duration: 6000, showClose: true });
  }
}

async function copyLog() {
  try {
    await navigator.clipboard.writeText(view.value.map((x) => x.l).join("\n"));
    ElMessage.success(t("已复制当前视图"));
  } catch {
    ElMessage.warning(t("复制失败"));
  }
}
</script>

<template>
  <div ref="root" class="logs-wrap">
    <div class="logs-bar">
      <div class="log-head">
        <span class="label">{{ $t("运行日志") }}</span>
        <span class="hint mono" :title="logPath">{{ logPath }}</span>
      </div>
      <div class="chips">
        <button class="chip" :class="{ on: level === 'all' }" @click="level = 'all'">
          {{ $t("全部") }}<span class="num mono">{{ counts.all }}</span>
        </button>
        <button class="chip warn" :class="{ on: level === 'warn' }" @click="level = 'warn'">
          {{ $t("警告") }}<span class="num mono">{{ counts.warn }}</span>
        </button>
        <button class="chip err" :class="{ on: level === 'error' }" @click="level = 'error'">
          {{ $t("错误") }}<span class="num mono">{{ counts.err }}</span>
        </button>
        <button class="chip" :class="{ on: level === 'info' }" @click="level = 'info'">
          {{ $t("信息") }}<span class="num mono">{{ counts.info }}</span>
        </button>
      </div>
      <label class="search">
        <AppIcon name="search" :size="12" />
        <input v-model="q" :placeholder="$t('搜索日志…')" spellcheck="false" />
        <button v-if="q" class="x" :title="$t('清空搜索')" @click="q = ''">✕</button>
      </label>
      <div class="acts">
        <button
          class="btn sm"
          :class="{ accent: store.logAutoScroll }"
          :title="$t('新日志自动滚动到底部')"
          @click="store.toggleLogAutoScroll()"
        >
          <AppIcon name="down" :size="12" />
          {{ $t("跟随") }}
        </button>
        <button class="btn sm icon" :title="$t('复制当前视图')" @click="copyLog">
          <AppIcon name="copy" :size="12" />
        </button>
        <button class="btn sm icon" :title="$t('导出日志')" @click="exportLog">
          <AppIcon name="external" :size="12" />
        </button>
        <button class="btn sm icon" :title="$t('清空日志')" @click="clearLog">
          <AppIcon name="trash" :size="12" />
        </button>
      </div>
    </div>

    <div class="panel panel-flush logs">
      <div v-for="row in view" :key="row.no" class="line" :class="cls(row.l)">
        <span class="no mono">{{ String(row.no).padStart(2, "0") }}</span>
        <span class="text mono">{{ row.l }}</span>
      </div>
      <div v-if="view.length === 0" class="empty">
        {{ store.logs.length ? $t("没有匹配的日志行") : $t("暂无日志") }}
      </div>
    </div>
  </div>
</template>

<style scoped>
.logs-wrap {
  display: flex;
  flex-direction: column;
  min-height: 100%;
}
.logs-bar {
  position: sticky;
  top: 0;
  z-index: 2;
  height: 34px;
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  padding: 0 var(--sp-2);
  background: var(--bg-raised);
  border-bottom: 1px solid var(--line);
}
.log-head {
  display: flex;
  align-items: baseline;
  gap: var(--sp-1);
  flex: 0 1 auto;
  min-width: 0;
  margin-right: var(--sp-1);
}
.log-head .hint {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.chips {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: none;
}
.chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 7px;
  font-size: var(--fs-1);
  color: var(--text-faint);
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--radius);
  cursor: pointer;
}
.chip:hover {
  color: var(--text);
  background: var(--bg-hover);
}
.chip.on {
  color: var(--text);
  background: var(--bg-active);
  border-color: var(--line-strong);
}
.chip.warn.on {
  color: var(--amber);
}
.chip.err.on {
  color: var(--red);
}
.num {
  opacity: 0.65;
}
.search {
  flex: 1;
  min-width: 80px;
  display: flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 7px;
  color: var(--text-faint);
  background: var(--bg-panel);
  border: 1px solid var(--line);
  border-radius: var(--radius);
}
.search input {
  flex: 1;
  min-width: 0;
  font-size: var(--fs-2);
  color: var(--text);
  background: transparent;
  border: 0;
  outline: none;
}
.search .x {
  color: var(--text-faint);
  background: transparent;
  border: 0;
  cursor: pointer;
  font-size: var(--fs-1);
}
.acts {
  display: flex;
  align-items: center;
  gap: var(--sp-1);
  flex: none;
}

.logs {
  padding: var(--sp-1) 0;
  gap: 0;
}
.line {
  display: flex;
  gap: var(--sp-2);
  padding: 2px var(--sp-2);
  font-size: var(--fs-2);
  line-height: 1.7;
  color: var(--text-dim);
  user-select: text;
}
.line:hover {
  background: var(--bg-hover);
}
.no {
  color: var(--text-faint);
  width: 22px;
  flex: none;
  text-align: right;
  opacity: 0.6;
}
.text {
  white-space: pre-wrap;
  word-break: break-all;
}
.line.err .text {
  color: var(--red);
}
.line.warn .text {
  color: var(--amber);
}
.empty {
  padding: var(--sp-3);
  text-align: center;
  color: var(--text-faint);
  font-size: var(--fs-2);
}
</style>

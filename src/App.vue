<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useAppStore } from "@/stores/app";
import TopBar from "@/components/TopBar.vue";
import ProjectRail from "@/components/ProjectRail.vue";
import DetailPanel from "@/components/DetailPanel.vue";
import StatusBar from "@/components/StatusBar.vue";
import NewProjectDialog from "@/components/NewProjectDialog.vue";
import SettingsDialog from "@/components/SettingsDialog.vue";
import OnboardingGuide from "@/components/OnboardingGuide.vue";
import TomlScanDialog from "@/components/TomlScanDialog.vue";
import { elementLocale } from "@/i18n";

const store = useAppStore();
const showNew = ref(false);

const mq = window.matchMedia("(prefers-color-scheme: dark)");

function applyTheme() {
  const dark = store.theme === "system" ? mq.matches : store.theme === "dark";
  const root = document.documentElement;
  root.classList.toggle("dark", dark);
  root.setAttribute("data-theme", dark ? "dark" : "light");
}

watch(() => store.theme, applyTheme, { immediate: true });

/* ─────────────── 界面整体缩放 ───────────────
   用 webview 的原生 zoom，连固定定位的弹窗与滚动条一起缩放。 */
async function applyZoom() {
  if (!inTauriZoom) return;
  try {
    const { getCurrentWebview } = await import("@tauri-apps/api/webview");
    await getCurrentWebview().setZoom(store.uiScale);
  } catch (e) {
    console.warn("设置界面缩放失败：", e);
  }
}
const inTauriZoom = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
// 启动时不等 immediate：Rust 在显示窗口前已按 store.json 应用过缩放，
// 这里等 store 读完再设一次同值，避免先闪一帧 100% 再跳变。
watch(() => store.uiScale, applyZoom);
/* ─────────────── 窗口尺寸 / 位置记忆 ───────────────
   只记住普通状态下的位置与大小；最大化时保留上一次普通尺寸，还原后窗口不会跳成全屏大小。 */
const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
let unlistenWin: (() => void)[] = [];
let saveTimer: number | undefined;

let winReady = false;

function scheduleSave() {
  if (!inTauri || !winReady) return;
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => void saveWindow(), 500);
}

async function saveWindow() {
  if (!inTauri) return;
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const win = getCurrentWindow();
    const [pos, size, max] = await Promise.all([win.outerPosition(), win.outerSize(), win.isMaximized()]);
    const prev = store.windowState;
    if (max && prev) {
      store.setWindowState({ ...prev, maximized: true });
      return;
    }
    // 最小化/隐藏时窗口会挪到 -32000 或缩成极小尺寸，别把这种状态写进配置
    if (size.width < 800 || size.height < 500 || pos.x < -10000 || pos.y < -10000) return;
    store.setWindowState({ x: pos.x, y: pos.y, w: size.width, h: size.height, maximized: max });
  } catch {
    /* 非桌面环境或窗口 API 不可用时忽略 */
  }
}

async function initWindowState() {
  if (!inTauri) return;
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const { PhysicalPosition, PhysicalSize } = await import("@tauri-apps/api/dpi");
    const win = getCurrentWindow();
    const saved = store.windowState;
    if (saved) {
      try {
        const w = Math.max(900, saved.w);
        const h = Math.max(560, saved.h);
        const [curPos, curSize] = await Promise.all([win.outerPosition(), win.outerSize()]);
        // 只在尺寸确实不一致时才调整，避免每次启动都看到窗口跳一下
        if (Math.abs(curSize.width - w) > 1 || Math.abs(curSize.height - h) > 1) {
          await win.setSize(new PhysicalSize(w, h));
        }
        // 显示器可能已经拔掉，坐标离谱时只恢复尺寸，保持系统默认位置
        if (
          Math.abs(saved.x) < 20000 &&
          Math.abs(saved.y) < 20000 &&
          (Math.abs(curPos.x - saved.x) > 1 || Math.abs(curPos.y - saved.y) > 1)
        ) {
          await win.setPosition(new PhysicalPosition(saved.x, saved.y));
        }
        if (saved.maximized) await win.maximize();
      } catch {
        /* 位置 / 尺寸恢复失败时保持默认窗口 */
      }
    }
    unlistenWin = [await win.onResized(scheduleSave), await win.onMoved(scheduleSave)];
    winReady = true;
    await win.show();
  } catch {
    /* 窗口 API 不可用时也要保证窗口可见 */
    winReady = true;
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().show();
    } catch {
      /* 忽略 */
    }
  }
}

onMounted(() => {
  applyTheme();
  mq.addEventListener("change", applyTheme);
  // 兜底：1.5 秒内没走到 show（比如 store 读取卡住），也把窗口显示出来
  window.setTimeout(() => {
    if (winReady || !inTauri) return;
    winReady = true;
    void import("@tauri-apps/api/window")
      .then((m) => m.getCurrentWindow().show())
      .catch(() => undefined);
  }, 1500);
  // 读取上次保存的项目与设置（<exe>/config/store.json）
  void store.load().then(async () => {
    await applyZoom();
    void store.fetchReleases();
    store.startPolling();
    void initWindowState();
  });
});
onBeforeUnmount(() => {
  mq.removeEventListener("change", applyTheme);
  store.stopPolling();
  window.clearTimeout(saveTimer);
  for (const off of unlistenWin) off();
  void saveWindow();
});

function refresh() {
  void store.pollOnce();
}
</script>

<template>
  <el-config-provider :locale="elementLocale">
    <div class="app">
      <TopBar @refresh="refresh" @open-settings="store.openSettings()" />
      <div class="main">
        <ProjectRail @new-project="showNew = true" @open-guide="store.openGuide()" />
        <DetailPanel @new-project="showNew = true" @open-guide="store.openGuide()" />
      </div>
      <StatusBar />
      <OnboardingGuide v-if="store.guideOpen" @close="store.dismissGuide()" />
      <NewProjectDialog v-model="showNew" />
      <SettingsDialog v-model="store.settingsOpen" :focus="store.settingsFocus" />
      <TomlScanDialog />
    </div>
  </el-config-provider>
</template>

<style scoped>
.app {
  height: 100vh;
  display: flex;
  flex-direction: column;
  background: var(--bg);
  overflow: hidden;
}
.main {
  flex: 1;
  display: flex;
  min-height: 0;
}
</style>

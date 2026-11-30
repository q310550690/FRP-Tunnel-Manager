import { createApp } from "vue";
import { createPinia } from "pinia";
import App from "./App.vue";

import "element-plus/theme-chalk/dark/css-vars.css";
import "element-plus/es/components/message-box/style/css";
import "element-plus/es/components/message/style/css";
import "./styles/tokens.css";
import { initI18n } from "./i18n";

const app = createApp(App);
initI18n(app);
app.use(createPinia()).mount("#app");

/**
 * 关闭 WebView2 的默认右键菜单（返回/刷新/另存为/打印/检查）。
 * 自定义菜单自己 preventDefault 并渲染，不受影响。
 *
 * 生产构建里连输入框一起关掉：原生菜单里的「检查」会打开开发者工具，
 * 而输入框的剪切/复制/粘贴用键盘快捷键仍然可用。
 * 开发模式下保留输入框系统菜单，方便调试。
 */
const IS_DEV = import.meta.env.DEV;

document.addEventListener(
  "contextmenu",
  (event) => {
    const target = event.target as HTMLElement | null;
    if (IS_DEV && target?.closest?.("input, textarea, [contenteditable='true']")) return;
    event.preventDefault();
  },
  true,
);

/** 生产构建禁用开发者工具快捷键（F12 / Ctrl+Shift+I·J·C / Ctrl+U） */
if (!IS_DEV) {
  document.addEventListener(
    "keydown",
    (event) => {
      const key = event.key.toLowerCase();
      const devtools =
        key === "f12" ||
        (event.ctrlKey && event.shiftKey && (key === "i" || key === "j" || key === "c")) ||
        (event.ctrlKey && !event.shiftKey && key === "u");
      if (!devtools) return;
      event.preventDefault();
      event.stopPropagation();
    },
    true,
  );
}

/** 启动层（index.html 内联）最短展示时长：避免应用秒开时闪一下就没 */
const SPLASH_MIN_VISIBLE_MS = 520;
/** 淡出时长，需略大于 .ftp-splash 的 300ms opacity 过渡 */
const SPLASH_FADE_MS = 340;

// 等 Vue 首帧真正画出来再开始收尾；浏览器预览 / 热更新重跑时启动层可能已移除
requestAnimationFrame(() => {
  const splash = document.querySelector<HTMLElement>(".ftp-splash");
  if (!splash) return;

  const startedAt = (window as Window & { __FTPM_SPLASH_AT__?: number }).__FTPM_SPLASH_AT__;
  const shownFor = typeof startedAt === "number" ? performance.now() - startedAt : 0;
  const remaining = Math.max(0, SPLASH_MIN_VISIBLE_MS - shownFor);

  window.setTimeout(() => {
    if (!splash.isConnected) return;
    splash.classList.add("boot-hide");
    window.setTimeout(() => splash.remove(), SPLASH_FADE_MS);
  }, remaining);
});

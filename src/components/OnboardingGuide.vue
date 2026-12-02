<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useAppStore } from "@/stores/app";
import AppIcon from "@/components/AppIcon.vue";

const store = useAppStore();
const emit = defineEmits<{ (e: "close"): void }>();

interface GuideStep {
  key: string;
  sel: string;
  title: string;
  desc: string;
  /** 点击「去完成」时要跳到设置里的哪个分区 */
  settings?: "frp" | "server" | null;
}

const steps: GuideStep[] = [
  {
    key: "server",
    sel: '[data-guide="settings"]',
    title: "先打开设置",
    desc: "在设置里填上 frps 的地址和端口，安装一个 frpc 版本。这两样就绪后项目才能启动。",
    settings: "frp",
  },
  {
    key: "new",
    sel: '[data-guide="new-project"]',
    title: "新建一个项目",
    desc: "选一个模板（RDP、SSH、HTTP……），填好本地端口，保存后会生成对应的 frpc.toml。",
  },
  {
    key: "scan",
    sel: '[data-guide="scan"]',
    title: "本机已有配置？一键导入",
    desc: "如果这台机器上已经有 frpc.toml，点「扫描 TOML」就能把它导入成项目，不用重新填。",
  },
  {
    key: "start",
    sel: '[data-guide="start"]',
    title: "启动，然后看日志",
    desc: "点「启动」拉起 frpc；下方运行日志会显示连接结果，异常时还可以点「诊断」逐项检查。",
  },
];

const idx = ref(0);
const step = computed(() => steps[Math.min(idx.value, steps.length - 1)]!);
const rect = ref<{ x: number; y: number; w: number; h: number } | null>(null);
const card = reactive({ left: 0, top: 0, centered: true });

const CARD_W = 372;
const CARD_H = 214;

function placeCard(r: DOMRect) {
  const top = r.bottom + 14 + CARD_H > window.innerHeight
    ? Math.max(16, r.top - CARD_H - 14)
    : r.bottom + 14;
  const left = Math.min(
    Math.max(16, r.left + r.width / 2 - CARD_W / 2),
    Math.max(16, window.innerWidth - CARD_W - 16),
  );
  card.top = top;
  card.left = left;
  card.centered = false;
}

function measure() {
  const el = document.querySelector(step.value.sel) as HTMLElement | null;
  const r = el?.getBoundingClientRect();
  if (!el || !r || r.width < 2 || r.height < 2) {
    rect.value = null;
    card.centered = true;
    return;
  }
  rect.value = { x: r.left - 6, y: r.top - 6, w: r.width + 12, h: r.height + 12 };
  placeCard(r);
}

let timer: number | undefined;
function schedule() {
  void nextTick(measure);
}

watch(idx, schedule);
onMounted(() => {
  // 从设置里重新查看引导时，先把设置收起来，避免两层弹窗叠在一起
  store.closeSettings();
  schedule();
  window.addEventListener("resize", measure);
  // 目标可能在动画/布局后移动，低频跟随即可
  timer = window.setInterval(measure, 300);
});
onBeforeUnmount(() => {
  window.removeEventListener("resize", measure);
  if (timer) window.clearInterval(timer);
});

function prev() {
  if (idx.value > 0) idx.value -= 1;
}
function next() {
  if (idx.value < steps.length - 1) idx.value += 1;
  else finish();
}
function finish() {
  store.dismissGuide();
  emit("close");
}
function act() {
  const s = step.value;
  if (s.settings) {
    finish();
    store.openSettings(s.settings);
    return;
  }
  next();
}
</script>

<template>
  <div class="guide" role="dialog" aria-modal="true" aria-labelledby="guide-title">
    <div
      v-if="rect"
      class="spot"
      :style="{ left: rect.x + 'px', top: rect.y + 'px', width: rect.w + 'px', height: rect.h + 'px' }"
    />
    <div v-else class="dim" />

    <div
      class="card"
      :class="{ centered: card.centered }"
      :style="card.centered ? undefined : { left: card.left + 'px', top: card.top + 'px' }"
    >
      <div class="card-head">
        <span class="eyebrow mono">{{ $t("新手引导") }}</span>
        <span class="stepno mono">{{ idx + 1 }} / {{ steps.length }}</span>
      </div>
      <h2 id="guide-title">{{ $t(step.title) }}</h2>
      <p>{{ $t(step.desc) }}</p>
      <p v-if="!rect" class="missing hint">{{ $t("这一步的按钮当前不在界面上，可以跳过这一步。") }}</p>

      <div class="card-foot">
        <div class="dots">
          <span v-for="(s, i) in steps" :key="s.key" class="dot" :class="{ on: i === idx }" />
        </div>
        <div class="acts">
          <button v-if="idx > 0" class="btn" @click="prev">{{ $t("上一步") }}</button>
          <button class="btn" @click="finish">{{ $t("跳过") }}</button>
          <button v-if="step.settings" class="btn" @click="act">
            {{ $t("去完成") }}
            <AppIcon name="chevron" :size="11" />
          </button>
          <button class="btn accent" @click="next">
            {{ idx === steps.length - 1 ? $t("开始使用") : $t("下一步") }}
            <AppIcon name="chevron" :size="11" />
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.guide {
  position: fixed;
  inset: 0;
  z-index: 3000;
}
.dim {
  position: absolute;
  inset: 0;
  background: rgba(8, 12, 17, 0.62);
  backdrop-filter: blur(1.5px);
}
.spot {
  position: absolute;
  border-radius: 10px;
  border: 1.5px solid color-mix(in srgb, var(--accent) 70%, transparent);
  box-shadow:
    0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent),
    0 0 0 9999px rgba(8, 12, 17, 0.62);
  transition: left 0.18s ease, top 0.18s ease, width 0.18s ease, height 0.18s ease;
  pointer-events: none;
}
.card {
  position: absolute;
  width: 372px;
  padding: 16px 18px 14px;
  background: var(--bg-panel);
  border: 1px solid var(--line-strong);
  border-radius: calc(var(--radius) + 2px);
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.45);
  animation: card-in 0.18s ease-out;
}
.card.centered {
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
}
.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 6px;
}
.eyebrow {
  font-size: var(--fs-1);
  letter-spacing: 0.16em;
  color: var(--accent);
}
.stepno {
  font-size: var(--fs-1);
  color: var(--text-faint);
}
.card h2 {
  margin: 0 0 6px;
  font-size: var(--fs-4);
  font-weight: 650;
}
.card p {
  margin: 0;
  font-size: var(--fs-3);
  line-height: 1.65;
  color: var(--text-dim);
}
.card .missing {
  margin-top: 8px;
  color: var(--text-faint);
}
.card-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-2);
  margin-top: 14px;
}
.dots {
  display: flex;
  gap: 5px;
}
.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--line-strong);
}
.dot.on {
  background: var(--accent);
}
.acts {
  display: flex;
  gap: var(--sp-1);
}
@keyframes card-in {
  from {
    opacity: 0;
    transform: translateY(6px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}
</style>

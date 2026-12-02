<script setup lang="ts">
import { computed, ref } from "vue";
import { TEMPLATES, type Project, type Template } from "@/types";
import { ElMessage } from "element-plus";
import { PROJECT_COLORS, TEMPLATE_ICONS } from "@/icons";
import AppIcon from "./AppIcon.vue";
import { useAppStore } from "@/stores/app";
import { t as translate } from "@/i18n";
import { templateName, templateSummary } from "@/i18n/labels";
import { buildToml } from "@/utils/toml";

const props = defineProps<{ modelValue: boolean }>();
const emit = defineEmits<{ (e: "update:modelValue", v: boolean): void }>();
const store = useAppStore();
/** 模板网格里高亮的模板 */
const picked = ref<string | null>(null);
/** 二级页（填写表单）还是模板网格 */
const page = ref<"grid" | "form">("grid");
/** 未落库的项目草稿：点「完成」才真正创建 */
const draft = ref<Project | null>(null);
const importing = ref(false);
const PROXY_TYPES = ["tcp", "udp", "http", "https", "stcp", "xtcp", "sudp"];

/** 只取生成的 [[proxies]] 片段，供用户在弹窗里核对 */
const proxyToml = computed(() => {
  const d = draft.value;
  if (!d) return "";
  const text = buildToml(d, store.server, store.globalTransport);
  const i = text.indexOf("[[proxies]]");
  return (i >= 0 ? text.slice(i) : text).trim();
});


const idx: Record<string, number> = {};
TEMPLATES.forEach((t, i) => (idx[t.key] = i));

function reset() {
  picked.value = null;
  page.value = "grid";
  draft.value = null;
}

function close() {
  emit("update:modelValue", false);
}

function scanLocal() {
  close();
  store.openTomlScan();
}

/** 点模板：直接滑到二级页，先不创建项目 */
function pick(t: Template) {
  picked.value = t.key;
  const seq = store.projects.length + 1;
  draft.value = {
    id: `${t.key}-${Date.now().toString(36)}`,
    name: t.name,
    template: t.name,
    templateKey: t.key,
    icon: TEMPLATE_ICONS[t.key] ?? "file",
    color: PROJECT_COLORS[idx[t.key] % PROJECT_COLORS.length],
    proxy: { name: `${t.key}-${seq}`, ...JSON.parse(JSON.stringify(t.defaults)) },
    serviceName: `FRP Tunnel · ${templateName(t.key, t.name)}`,
    version: store.defaultVersion || store.versions[0] || "",
    state: "stopped",
    updatedAt: "刚刚",
  } as Project;
  page.value = "form";
}

/** 返回模板网格，重新选一个模板 */
function back() {
  page.value = "grid";
  draft.value = null;
}

/** 完成：这时才真正创建项目 */
function finish() {
  const d = draft.value;
  if (!d) return;
  const id = d.id;
  store.projects.push({ ...d, proxy: { ...d.proxy } });
  store.select(id);
  store.markOnboarded();
  const name = d.name;
  close();
  ElMessage({ message: translate("已创建「{name}」", { name }), type: "success", duration: 2000 });
}

/** 选择已有的 frpc.toml，按其中的代理创建项目；源文件不改动 */
async function importProject() {
  if (importing.value) return;
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
    ElMessage.warning(translate("浏览器预览无法选择本机文件，请在桌面应用中使用"));
    return;
  }
  importing.value = true;
  try {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const selected = await open({
      multiple: false,
      directory: false,
      title: translate("选择 frpc.toml"),
      filters: [{ name: translate("frpc 配置"), extensions: ["toml"] }],
    });
    if (!selected || Array.isArray(selected)) return;
    const r = await store.importFrpcToml(selected);
    if (!r.ok) {
      ElMessage.error({
        message: translate("导入失败：{reason}", { reason: r.reason ?? translate("未知错误") }),
        duration: 6000,
        showClose: true,
      });
      return;
    }
    const summary =
      r.count === 1
        ? translate("已导入「{name}」", { name: r.names?.[0] ?? translate("项目") })
        : translate("已导入 {count} 个项目", { count: r.count ?? 0 });
    const warnings = (r.warnings ?? []).join("；");
    const message = warnings ? translate("{summary}；{warnings}", { summary, warnings }) : summary;
    ElMessage.success({
      message,
      duration: warnings ? 6000 : 2400,
      showClose: warnings.length > 0,
    });
    close();
  } catch (e) {
    ElMessage.error({
      message: translate("导入失败：{reason}", { reason: String(e) }),
      duration: 6000,
      showClose: true,
    });
  } finally {
    importing.value = false;
  }
}
</script>

<template>
  <el-dialog
    :model-value="props.modelValue"
    width="760px"
    :show-close="false"
    :close-on-click-modal="false"
    :close-on-press-escape="false"
    align-center
    class="np-dialog"
    @update:model-value="emit('update:modelValue', $event)"
    @closed="reset"
  >
    <template #header>
      <div class="dlg-head">
        <div class="head-text">
          <div class="dlg-title">{{ $t("新建项目") }}</div>
          <div class="dlg-sub">
            {{
              page === "form"
                ? $t("填好本机服务地址和端口，点「创建项目」创建项目。")
                : $t("选一个模板，字段和默认端口已经替你填好，之后随时可改。")
            }}
          </div>
        </div>
        <button class="btn icon" @click="close">
          <AppIcon name="close" :size="13" />
        </button>
      </div>
    </template>

    <div v-if="!store.hasInstalledFrp" class="np-note">
      <AppIcon name="warn" :size="13" />
      <span>{{ $t("还没有安装 FRP 客户端。项目可以先创建，稍后到「设置 → FRP 版本」安装一个，再回来安装服务。") }}</span>
    </div>

    <div class="np-stage" :class="{ form: page === 'form' }">
      <div class="np-track">
        <div class="np-pane">
          <div class="tpl-grid">
            <button
              v-for="t in TEMPLATES"
              :key="t.key"
              class="tpl"
              :class="{ on: picked === t.key }"
              :style="{ '--tc': PROJECT_COLORS[idx[t.key] % PROJECT_COLORS.length] }"
              @click="pick(t)"
            >
              <div class="tpl-top">
                <span class="tpl-ico"><AppIcon :name="TEMPLATE_ICONS[t.key]" :size="16" /></span>
                <span class="tpl-name">{{ templateName(t.key, t.name) }}</span>
                <span class="tag">{{ t.type }}</span>
              </div>
              <div class="tpl-desc">{{ templateSummary(t) }}</div>
              <div class="tpl-def mono">
                127.0.0.1:{{ t.defaults.localPort }}
                <template v-if="t.defaults.remotePort"> → {{ t.defaults.remotePort }}</template>
                <template v-else-if="t.defaults.customDomain"> → {{ t.defaults.customDomain }}</template>
              </div>
            </button>
          </div>
        </div>

        <div class="np-pane">
          <div v-if="draft" class="cfg-step">
            <div class="cfg-grid">
              <div class="f">
                <label>{{ $t("代理名") }}</label>
                <el-input v-model="draft.proxy.name" />
              </div>
              <div class="f">
                <label>{{ $t("代理类型") }}</label>
                <el-select v-model="draft.proxy.type">
                  <el-option v-for="k in PROXY_TYPES" :key="k" :label="k.toUpperCase()" :value="k" />
                </el-select>
              </div>
              <div class="f">
                <label>{{ $t("本地地址") }}</label>
                <el-input v-model="draft.proxy.localIP" />
              </div>
              <div class="f">
                <label>{{ $t("本地端口") }}</label>
                <el-input-number v-model="draft.proxy.localPort" :min="1" :max="65535" :controls="false" />
              </div>
            </div>
            <div class="toml-step">
              <div class="ts-head">{{ $t("生成的转发配置") }}</div>
              <pre class="mono">{{ proxyToml }}</pre>
            </div>
          </div>
        </div>
      </div>
    </div>

    <template #footer>
      <div v-if="page === 'form'" class="dlg-foot">
        <span class="hint">{{ $t("随时可以在项目配置页继续调整这些字段。") }}</span>
        <div class="btns">
          <button class="btn" @click="back">{{ $t("返回") }}</button>
          <button class="btn accent" @click="finish">{{ $t("创建项目") }}</button>
        </div>
      </div>
      <div v-else class="dlg-foot">
        <span class="hint">{{ picked ? $t("已选择模板") : $t("请选择一个模板") }}</span>
        <div class="btns">
          <button class="btn" @click="close">{{ $t("取消") }}</button>
          <button class="btn" @click="scanLocal">
            <AppIcon name="search" :size="12" />{{ $t("扫描本机") }}
          </button>
          <button class="btn" :disabled="importing" @click="importProject">
            <AppIcon name="up" :size="12" />{{ importing ? $t("导入中…") : $t("导入项目") }}
          </button>
        </div>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.dlg-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--sp-2);
}
.head-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.dlg-title {
  font-size: var(--fs-4);
  font-weight: 600;
}
.dlg-sub {
  font-size: var(--fs-2);
  color: var(--text-faint);
}
.np-note {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-bottom: var(--sp-2);
  padding: 8px 10px;
  font-size: var(--fs-2);
  line-height: 1.55;
  color: color-mix(in srgb, var(--amber) 85%, var(--text));
  border: 1px solid color-mix(in srgb, var(--amber) 35%, var(--line));
  background: color-mix(in srgb, var(--amber) 8%, transparent);
  border-radius: var(--radius);
}
.np-note :deep(.app-icon) {
  margin-top: 1px;
}

.np-stage {
  overflow: hidden;
}
.np-track {
  display: flex;
  width: 200%;
  transform: translateX(0);
  transition: transform 0.24s cubic-bezier(0.22, 0.61, 0.36, 1);
}
.np-track {
  transform: translateX(0);
}
.np-stage.form .np-track {
  transform: translateX(-50%);
}
.np-pane {
  width: 50%;
  flex: none;
  min-width: 0;
}

.tpl-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: var(--sp-1);
}
.tpl {
  text-align: left;
  padding: var(--sp-2);
  background: var(--bg-raised);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  color: var(--text-dim);
  font-family: inherit;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: var(--sp-1);
  transition: border-color 0.1s ease, background-color 0.1s ease;
}
.tpl:hover {
  border-color: var(--line-accent);
  background: var(--bg-hover);
}
.tpl.on {
  border-color: var(--tc);
  border-left-color: var(--tc);
  background: color-mix(in srgb, var(--tc) 8%, var(--bg-raised));
}
.tpl-top {
  display: flex;
  align-items: center;
  gap: var(--sp-1);
  color: var(--text);
}
.tpl-ico {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  flex: none;
  color: var(--tc);
  border: 1px solid color-mix(in srgb, var(--tc) 28%, transparent);
  background: color-mix(in srgb, var(--tc) 8%, transparent);
  border-radius: var(--radius);
}
.tpl-name {
  font-size: var(--fs-2);
  font-weight: 500;
}
.tpl-top .tag {
  margin-left: auto;
}
.tpl-desc {
  font-size: var(--fs-1);
  line-height: 1.5;
  color: var(--text-faint);
  min-height: 30px;
}
.tpl-def {
  font-size: var(--fs-1);
  color: var(--text-dim);
}

.dlg-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-2);
}
.hint {
  font-size: var(--fs-2);
  color: var(--text-faint);
}
.btns {
  display: flex;
  gap: var(--sp-1);
}

.cfg-step {
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
}
.cfg-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--sp-2) var(--sp-2);
}
.cfg-grid .f {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.cfg-grid label {
  font-size: var(--fs-2);
  color: var(--text-faint);
}
.cfg-grid :deep(.el-input-number) {
  width: 100%;
}
.toml-step {
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--bg-raised);
  overflow: hidden;
}
.ts-head {
  padding: 6px var(--sp-2);
  font-size: var(--fs-2);
  color: var(--text-faint);
  border-bottom: 1px solid var(--line);
}
.toml-step pre {
  margin: 0;
  padding: var(--sp-2);
  max-height: 150px;
  overflow: auto;
  font-size: var(--fs-2);
  line-height: 1.6;
  color: var(--text-dim);
}
</style>

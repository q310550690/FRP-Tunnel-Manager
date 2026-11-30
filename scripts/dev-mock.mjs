// 开发/截图用的 mock 模式：pnpm dev:mock
// 打开窗口后界面用固定演示数据填充（不读也不写 store.json，不轮询真实进程）。
import { spawn } from "node:child_process";

const cmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
const child = spawn(cmd, ["tauri", "dev"], {
  stdio: "inherit",
  shell: process.platform === "win32",
  env: { ...process.env, VITE_MOCK: "1" },
});
child.on("exit", (code) => process.exit(code ?? 0));

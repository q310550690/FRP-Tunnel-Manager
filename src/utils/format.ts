import { t } from "@/i18n";

/** 把字节数变成易读的上下行文案 */
export function formatBytes(n: number | undefined | null): string {
  if (!n || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

/** 速率：字节/秒 */
export function formatRate(n: number | undefined | null): string {
  if (!n || n <= 0) return "0 B/s";
  return `${formatBytes(n)}/s`;
}

/** 毫秒数 → 「23 ms」 */
export function formatMs(n: number | undefined | null): string {
  if (n === undefined || n === null || n < 0) return "—";
  return n < 10 ? `${n.toFixed(1)} ms` : `${Math.round(n)} ms`;
}

/** 毫秒时间戳 → HH:MM:SS */
export function formatClock(ms: number): string {
  const d = new Date(ms);
  const p = (v: number) => String(v).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** 毫秒时间戳 → YYYY-MM-DD HH:MM */
export function formatDateTime(ms: number): string {
  if (!ms) return "—";
  const d = new Date(ms);
  const p = (v: number) => String(v).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 秒数 → 「1 小时 3 分钟」 */
export function formatUptime(sec: number | undefined | null): string {
  if (sec === undefined || sec === null || sec <= 0) return "—";
  const m = Math.floor(sec / 60);
  if (m < 1) return t("不到 1 分钟");
  if (m < 60) return t("{n} 分钟", { n: m });
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? t("{h} 小时 {m} 分钟", { h, m: rest }) : t("{h} 小时", { h });
}

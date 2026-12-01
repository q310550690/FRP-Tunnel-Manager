// 生成 release 用的 latest.json：给客户端一条不依赖 GitHub REST API 配额的更新检查路径。
// 用法：node scripts/latest-json.mjs <artifacts 目录> <tag> [repo]
// 输出到 stdout，由 CI 上传为 release 资产。
import { readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";

const dir = process.argv[2] || "artifacts";
const tag = (process.argv[3] || "").trim();
const repo = (process.argv[4] || process.env.GITHUB_REPOSITORY || "").trim();

if (!tag) {
  console.error("缺少 tag 参数");
  process.exit(1);
}
if (!repo) {
  console.error("缺少仓库名（可用环境变量 GITHUB_REPOSITORY）");
  process.exit(1);
}

const version = tag.replace(/^v/i, "");
const base = `https://github.com/${repo}/releases/download/${tag}`;

/** 只收集安装包，latest.json/校验文件等不参与分发 */
const RE = /\.(exe|msi|dmg|deb|AppImage|app\.tar\.gz|tar\.gz)$/i;

function walk(d) {
  const out = [];
  for (const name of readdirSync(d)) {
    const p = join(d, name);
    const s = statSync(p);
    if (s.isDirectory()) out.push(...walk(p));
    else if (RE.test(name)) out.push({ name: basename(p), size: s.size });
  }
  return out;
}

const assets = walk(dir)
  // action-gh-release 上传时会把空格替换成点号（例如 "FRP Tunnel Manager_0.5.0.dmg"），
  // 这里同步一份，保证 latest.json 里的文件名与 release 资产完全一致。
  .map((a) => ({ ...a, name: a.name.replace(/\s+/g, ".") }))
  .sort((a, b) => a.name.localeCompare(b.name));
if (assets.length === 0) {
  console.error(`没有在 ${dir} 下找到安装包`);
  process.exit(1);
}

const manifest = {
  version,
  url: `https://github.com/${repo}/releases/tag/${tag}`,
  name: `FRP Tunnel Manager ${tag}`,
  publishedAt: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
  assets: assets.map((a) => ({ name: a.name, url: `${base}/${a.name}`, size: a.size })),
};

process.stdout.write(JSON.stringify(manifest, null, 2) + "\n");

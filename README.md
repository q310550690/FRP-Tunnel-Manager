# FRP Tunnel Manager

把 [frp](https://github.com/fatedier/frp) 客户端收进一个图形界面的管理器：多项目隧道、模板化配置、服务托管、实时状态与日志。基于 Tauri 2 + Vue 3，Windows / macOS / Linux 通用，中文界面、便携运行。

## 功能

- **多项目管理** —— 每条隧道一个项目，配置、日志与运行状态互相独立；右键即可启停、重启、复制连接地址、导出配置。
- **开箱即用模板** —— RDP、Vite、SSH、HTTP、数据库、SMB、游戏联机、stcp、空白，自动生成带注释的 `frpc.toml`。
- **服务托管** —— Windows 服务（SCM）、macOS LaunchAgent、Linux systemd 用户单元，登录自启、崩溃自动拉起，不需要 nssm；macOS / Linux 免管理员权限。
- **frp 版本管理** —— 从 GitHub Releases 拉取真实版本列表，一键安装、切换、删除，镜像与代理可配；导入项目自带的版本单独成行标「外部导入」，可一键收编为系统版本。
- **真实状态与日志** —— 轮询进程、服务与 frpc 管理接口，区分运行中 / 启动中 / 本地未起 / 停止 / 异常；frpc 已连上服务器但本机端口没人监听时显示黄色「本地未起」，不会把外部访问不了的隧道报成运行。日志按级别过滤、搜索、导出，单文件 5 MB × 3 轮转。
- **配置双视图** —— 表单与原始 `frpc.toml` 可互相切换，保存前校验 TOML，每次启动自动留一份备份（保留最近 20 份）。
- **导入与接管** —— 一键扫描本机 `frpc.toml`（含 C 盘全盘、最多 10 秒）或导入离线 frpc 包，按每条代理生成项目；由其它 frpc 进程运行的项目会自动识别为「外部进程」，并阻止误启停。
- **升级保护** —— 应用内更新前把配置与项目快照到临时目录，安装完成后启动时若发现配置缺失会自动还原。
- **排障工具** —— 本地端口占用检测、项目间公网端口/代理名冲突提示、一键诊断（配置语法、DNS、服务器端口、TLS、Token、本地服务、冲突、隧道状态）。
- **连接信息** —— 默认显示到服务器的真实延迟曲线；在「设置 → frps 面板」填面板后显示今日流量与实时速率，不伪造数据。
- **RDP 优化（仅 Windows）** —— 12 项远程桌面组策略一键开关，支持恢复未配置。
- **深色 / 浅色主题** —— 跟随系统，也可手动切换；窗口大小与位置会记住。

## 界面

| 深色 | 浅色 |
|---|---|
| ![主界面 · 深色](screenshots/overview-dark.png) | ![主界面 · 浅色](screenshots/overview-light.png) |
| ![设置 · 深色](screenshots/settings-dark.png) | ![设置 · 浅色](screenshots/settings-light.png) |

## 下载

到 [Releases](https://github.com/q310550690/FRP-Tunnel-Manager/releases) 下载对应平台：

| 平台 | 产物 |
|---|---|
| Windows | NSIS 安装包 / MSI |
| macOS | Universal DMG（Intel + Apple Silicon） |
| Linux | `.deb` / `.AppImage` |

便携运行：配置与日志写在程序所在目录（macOS 写在 `.app` 同级目录）。

## 快速开始

1. 打开程序，在 **设置 → FRP 版本** 里装一个 frpc 版本并设为全局默认。
2. 在 **设置 → 全局服务器** 填 frps 地址、端口、传输协议与 Token。
3. 点左侧 **+** 新建项目，选模板、改端口或域名。
4. 点 **启动** 直接运行，或点 **安装服务** 交给系统托管。

## 从源码构建

需要 Rust（Windows MSVC / macOS Xcode CLT / Linux gcc）、Node.js 20+ 与 pnpm：

```bash
pnpm install
pnpm tauri build
```

界面截图/演示可以用 `pnpm dev:mock` 打开，会用固定演示数据铺满界面，且不读写本地配置。

## 说明

- 仅支持 frp 0.52+（更早版本为 YAML 配置，不兼容）。
- Windows 安装服务与 RDP 组策略需要管理员权限；macOS LaunchAgent 与 Linux systemd 用户单元是用户级服务，不需要。
- 概览页「连接质量」默认是到服务器的 TCP 延迟曲线；frpc 本身不提供流量接口，填了 frps 面板地址才会显示真实流量。
- 导入项目不会改写外部 `frpc.toml`：删除时只从列表移除，点「使用系统 frp 版本」收编后才归本程序管理。
- 检查更新优先读 release 里的 `latest.json`（不占 GitHub API 配额），没有该文件时才回退到 GitHub REST API。
- 许可证：[AGPL-3.0](LICENSE)。

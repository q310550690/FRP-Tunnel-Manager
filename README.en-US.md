# FRP Tunnel Manager

[简体中文](README.md) · [繁體中文](README.zh-TW.md) · [English](README.en-US.md) · [日本語](README.ja-JP.md) · [한국어](README.ko-KR.md) · [Español](README.es-ES.md)

Puts the [frp](https://github.com/fatedier/frp) client behind a graphical interface: one project per tunnel, with templated configuration, system service hosting, real runtime status and logs, version management, and troubleshooting tools all in one window. Built with Tauri 2 + Vue 3, it runs on Windows / macOS / Linux, ships as an installer of about 3 MB, and keeps its configuration portably alongside the program.

![Main window · Dark](screenshots/overview-dark.png)

## Contents

- [Features](#features)
- [Screenshots](#screenshots)
- [Download and installation](#download-and-installation)
- [Quick start](#quick-start)
- [Project templates](#project-templates)
- [Runtime states](#runtime-states)
- [Advanced features](#advanced-features)
- [Data and portability](#data-and-portability)
- [Building from source](#building-from-source)
- [Release process](#release-process)
- [FAQ](#faq)
- [License](#license)

## Features

### Project management

- Each tunnel is a standalone project with its own `frpc.toml`, run log, runtime state, and frp version.
- The sidebar list supports search (project name, proxy name, template, server address) and status filtering, with running / stopped / error counts at the top.
- The project light strip at the top is color-coded by status; with many projects only the strip itself scrolls horizontally (mouse wheel), so the title, statistics, and server information are never squeezed.
- Right-click menu: start, stop, restart, rename, duplicate project, copy connection address, open project folder, view log, export project config, delete / remove project.
- Before starting, it checks whether the local port is in use and whether public ports or proxy names conflict between projects, and points straight at the project responsible when there is a duplicate.

### Configuration and templates

- 9 templates ready to use: Remote desktop, Vite frontend, SSH, HTTP website, Database, SMB file sharing, Game multiplayer (UDP), stcp peer-to-peer, and Blank project.
- Creating a project takes two steps: click a template and the form slides in from the left, where you fill in the proxy name / type / local address / local port and see the generated `[[proxies]]` preview live; you can go back and switch templates at any time, and the project is only really created when you click “Create project”.
- Two config views: switch between the form and the raw `frpc.toml` at any time; raw mode validates TOML syntax before saving, and if you break it, there is a backup to fall back to.
- Before each service start, it automatically saves a snapshot of `frpc.toml`, keeping the latest 20; any of them can be loaded with one click.
- Fields such as custom domain, subdomain, Host header, HTTP Basic authentication, and stcp/xtcp secret are shown dynamically based on the proxy type.
- Server and transport settings support per-project overrides, so a single project can connect to a different frps.

### Running and service hosting

- Direct run: the app launches a `frpc` child process that stops when the app exits — handy for temporary debugging.
- Service hosting: a Windows service (SCM), macOS LaunchAgent, or Linux systemd user unit; starts automatically at boot, restarts after a crash, and requires no separate nssm install.
- Real status: polls the process, the service, and the frpc admin API to distinguish “Running / Starting / Waiting / Stopped / Error / External”, so a project whose frpc is up but whose tunnel is not connected is never reported as healthy.
- Disconnect alerts: a system notification (with an optional sound) when a tunnel exits unexpectedly.

### Versions and import

- frp version repository: fetches the real version list from GitHub Releases and lets you download, install, set as default, or delete with one click; downloads support mirror prefixes and an HTTP proxy.
- Import an offline package: choose an `frpc` executable already on this machine and copy it into the version repository — that is all it takes to install it. If the same folder contains an `frpc.toml`, it is imported too.
- Import project: projects imported from external files are marked “External import”, and Settings shows a dedicated “External import · referenced by N project(s)” row; you can also adopt one as a system version with one click (downloading the matching version first when needed).
- Scan this PC: scans all drives for `frpc.toml` (including the C: drive, for up to 10 seconds), with checkbox selection for import and a manual folder picker; the entry point is in the sidebar empty state, the detail empty state, the Getting started guide, and the New project dialog.
- External run: projects whose tunnel is already being run by another frpc process on this machine (including nssm-hosted Windows services) are detected and shown with a blue “External” state, preventing duplicate starts or accidental stops; they cannot be started, stopped, or installed as a service, and their config is read-only until you click “Convert to managed project” to take them over.
- Upgrade protection: since 0.6.0, overwrite installs and uninstalls no longer delete the portable data (`config/`, `projects/`, `versions/`), and before an in-app update the app snapshots `config/` and `projects/` to `%TEMP%`, restoring them on the next start if they are missing.

### Troubleshooting and monitoring

- One-click eight-step diagnosis: config syntax, DNS resolution, server port reachability, TLS handshake, Token validation, local service, port/name conflicts, and tunnel status, reporting pass/fail and elapsed time for each.
- Connection quality: by default it shows a real TCP round-trip latency curve to the server; after entering the panel address under “Settings → frps panel”, it also shows today's upload / download traffic and live throughput (the data comes from frps and is never fabricated).
- Logs: filter by All / Warning / Error / Info, search by keyword, copy the current view, export, and clear; each file is capped at 5 MB, with automatic rotation that keeps 3 files.
- Port check: one click to see whether a local port is in use, with the owning process when it can be identified; duplicate public ports between projects are flagged immediately.
- Connection sharing: stcp / xtcp projects can generate a visitor config directly and display a QR code, ready to use by scanning.

### Interface and experience

- Dark / light theme, with an option to follow the system; window size and position are remembered.
- Title bar dragging is handled by the app itself, so the window drags reliably even at the very moment of launch; double-clicking empty space in the title bar maximizes / restores it.
- Six interface languages: Simplified Chinese, Traditional Chinese, English, Japanese, Korean, and Spanish.
- Interface scaling from 100%–150% in 5% steps; after a restart the window renders directly at the previous scale, with no flash before it grows.
- A step-by-step Getting started guide with spotlight highlighting: the Settings, New project, Scan this PC, and Start buttons are each focused and explained in turn, and it can be skipped or replayed anytime from Help.
- The Settings page brings together versions, server, transport tuning, data directory, config backup, notifications, the frps panel, and appearance.
- RDP optimization (Windows only): one-click toggles for 12 Remote Desktop group policies, with support for restoring them to “Not configured”.

## Screenshots

| Main window · Dark | Main window · Light |
|---|---|
| ![Main window · Dark](screenshots/overview-dark.png) | ![Main window · Light](screenshots/overview-light.png) |

| Settings · Dark | Settings · Light |
|---|---|
| ![Settings · Dark](screenshots/settings-dark.png) | ![Settings · Light](screenshots/settings-light.png) |

## Download and installation

Download the installer for your platform from [Releases](https://github.com/q310550690/FRP-Tunnel-Manager/releases):

| Platform | Artifact | Notes |
|---|---|---|
| Windows | `*-setup.exe` / `*.msi` | Double-click to install; installing into a folder you have write access to is recommended |
| macOS | `*_universal.dmg` | Universal for Intel and Apple Silicon; drag it into Applications |
| Linux | `.deb` / `.AppImage` | AppImage needs no installation — `chmod +x` and run |

System requirements:

- Windows 10 / 11 (WebView2 runtime; included in Win11, may need to be installed on Win10)
- macOS 11+ (Universal)
- Mainstream x86_64 Linux desktop distributions
- frp must be **0.52 or newer** (starting with 0.52, the config is TOML; older YAML is not compatible)

## Quick start

1. Open **Settings → FRP version**, choose a version, click “Install”, and set it as default.
2. Under **Settings → Global server**, enter the frps address, port, transport protocol (TCP / KCP / QUIC / WS), and Token, and enable TLS if needed.
3. Click **+** on the left to create a project, choose a template (for example “Remote desktop”), and confirm the local and public ports.
4. Click **Start** to run it directly, or **Install service** to let the system host it and start it at boot.
5. The Overview page lets you copy the connection address and view the latency curve and recent events; if something goes wrong, click **Diagnose**.

## Project templates

| Template | Protocol | Typical use | Default local port |
|---|---|---|---|
| Remote desktop | TCP | Windows RDP | 3389 |
| Vite frontend | TCP | Local dev server | 5173 |
| SSH | TCP | Remote terminal | 22 |
| HTTP website | HTTP | Domain / subdomain reverse proxy | 80 |
| Database | TCP | MySQL / PostgreSQL | 3306 |
| SMB sharing | TCP | Windows file sharing | 445 |
| Game multiplayer | UDP | Minecraft, various UDP services | 25565 |
| stcp peer-to-peer | stcp | Secure access without exposing a public port | 22 |
| Blank project | TCP | Fill in manually | 22 |

A template only sets the initial fields and comments; every parameter can be changed after creation.

## Runtime states

| State | Indicator | Meaning |
|---|---|---|
| Running | Green | frpc is connected to the server, and the local port behind the proxy is reachable |
| Starting | Flashing yellow | The frpc process is up but has not connected to the server yet |
| Waiting | Solid yellow | Three causes: frpc is up but has not connected to the server yet; the tunnel is connected but the local service is not up; or the local service is listening but frpc is not running. Hover for the specific reason |
| Stopped | Gray | The process or service is not running |
| Error | Red | Failed to start or exited unexpectedly; the overview shows the most recent real error |
| External | Blue badge | The tunnel is run by another frpc process on this machine; this app cannot start or stop it, install services, or change its config. Click “Convert to managed project” to take it over |

“Waiting” is determined by a TCP probe against `localIP:localPort`; UDP / SUDP cannot be judged over TCP and are treated as ready. Probe results are cached for 3 seconds, and the state turns green automatically once the local service comes up.

## Advanced features

- **Raw TOML**: click “Raw TOML” in the “Generated frpc.toml” section to edit and save directly; syntax is validated before saving, and a failed save does not overwrite the old config.
- **Backups**: the “Backups” button in the config section header shows the latest 20 snapshots and lets you load one.
- **One-click diagnosis**: “Diagnose” in the top-right corner of the overview gives a pass/fail result and elapsed time for each check — useful for “the tunnel is up but I can't reach it”.
- **frps panel traffic**: after entering the panel address and account in Settings, the overview shows today's upload / download and live throughput.
- **Visitor config / QR code**: on the config page of an stcp or xtcp project, click “Generate visitor config”, fill in the listen address and port, and you get a visitor config and a QR code.
- **Log filtering**: the log area supports level filtering, keyword search, export, and clear, and the Follow toggle can auto-scroll to the bottom.
- **RDP policies**: on Windows, 12 Remote Desktop group policy toggles are available (network level authentication, clipboard, drive redirection, and more).

## Data and portability

All data lives in the program's own directory, so moving the whole folder is all it takes to migrate (on macOS, the directory next to the `.app`):

```text
<程序目录>/
├── frp-tunnel-manager.exe
├── config/
│   └── store.json            # 项目、服务器、外观与窗口状态
├── projects/
│   └── <项目 id>/
│       ├── frpc.toml         # 当前配置
│       ├── frpc.log          # 运行日志（5 MB × 3 轮转）
│       └── backups/          # 最近 20 份配置快照
└── versions/
    └── <版本>/frpc[.exe]     # 版本仓库
```

- Nothing is written to `%APPDATA%` / `~/Library`, so uninstalling or migrating leaves no pile of hidden files behind.
- Before an in-app update, `config/` and `projects/` are snapshotted to the system temp directory; if the config is missing when the app starts after installation, it is restored automatically.
- Removing an externally imported project only takes it off the list and does not delete its original `frpc.toml`; it comes under this app's management only after you click “Convert to managed project” to take it over (stop the external frpc process first if it is still running).
- Export config: right-click a project to export a single `.frptm`; the Settings page can export / import the entire config as JSON.

## Building from source

A Rust toolchain is required (MSVC on Windows, Xcode Command Line Tools on macOS, gcc on Linux), along with Node.js 20+ and pnpm:

```bash
pnpm install
pnpm tauri dev      # 开发模式
pnpm tauri build    # 构建本机安装包
```

To look at the interface only, start it with mock data (a fixed demo project that does not read or write local config):

```bash
pnpm dev:mock
```

Directory layout at a glance:

```text
src/                 Vue 3 前端（组件、状态、i18n）
src-tauri/src/       Rust 后端（进程、服务、版本、扫描、诊断）
src-tauri/capabilities/  Tauri 权限声明
scripts/             发版、latest.json、mock 启动脚本
```

## Release process

1. Bump the version: `node scripts/set-version.mjs vX.Y.Z` (updates `package.json`, `tauri.conf.json`, and `Cargo.toml` in sync).
2. Commit and tag: `git tag vX.Y.Z && git push origin vX.Y.Z`.
3. GitHub Actions builds a three-platform matrix: Windows (NSIS + MSI), macOS (Universal DMG), and Linux (deb + AppImage).
4. The workflow creates the Release and uploads the artifacts, then generates the `latest.json` manifest (in-app update checks read it first and do not consume GitHub API quota).

## FAQ

**Q: Why does it say only frp 0.52+ is supported?**
Starting with 0.52, frp moved its config from YAML to TOML, changing both fields and structure; earlier versions cannot be generated from this app's config.

**Q: Do I need administrator rights to install a service on Windows?**
Yes. Installing a Windows service and changing RDP group policies both require administrator rights, and the app will prompt you to restart with elevation when needed. macOS LaunchAgents and Linux systemd user units are user-level services and do not.

**Q: Why does a tunnel show “Waiting”?**
Three cases: frpc is up but has not connected to the server yet; the tunnel is connected but nothing is listening on `localIP:localPort`; or the local service is listening but frpc is not running. Start whichever side is missing (the local service or frpc) and the next poll updates the state; hover over the state to see the specific reason.

**Q: Why are there no traffic numbers?**
frpc itself does not provide traffic statistics, only proxy status. The overview shows real TCP round-trip latency by default; today's traffic and live throughput are read from frps only after you enter the panel address and account under “Settings → frps panel”.

**Q: Will update checks hit GitHub rate limits often?**
No. By default it reads `latest.json` from the release first, which does not consume GitHub API quota; it falls back to the REST API only when that file is absent.

**Q: Why does an imported project show “External import” and sometimes “External”?**
“External import” means the config came from an external file, and removing it only takes it off the list without touching the files on disk. If the tunnel is currently being run by another frpc process on this machine — including an nssm-hosted Windows service — a blue “External” is shown as well; starting, stopping, installing a service, and changing the config are then all locked, so stop the external process through its own service or terminal, or click “Convert to managed project” to let this app take it over (the config is written to `projects/<id>/frpc.toml` and the system frp version is used). On the Config tab the form, raw TOML, Save / Revert and switches are disabled, with a hint strip: “This project runs under an external frpc process, so its configuration can't be changed. Convert it to an internal project first to take it over.”

## License

[AGPL-3.0](LICENSE)

The frp client is provided by [fatedier/frp](https://github.com/fatedier/frp); this app only manages and orchestrates it.

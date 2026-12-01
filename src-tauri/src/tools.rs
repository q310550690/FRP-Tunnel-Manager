//! 辅助能力：连通性诊断、端口占用检测、frps 面板代理流量、配置快照备份。
//! 全部只依赖标准库 + 已有的 ureq，不引入新 crate。
use crate::paths;
use serde::Serialize;
use std::io::Read;
use std::net::{TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::collections::HashSet;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const BACKUP_KEEP: usize = 20;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeResult {
    pub ok: bool,
    pub ms: u64,
    pub detail: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DnsResult {
    pub ok: bool,
    pub ms: u64,
    pub addrs: Vec<String>,
    pub detail: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortCheck {
    pub in_use: bool,
    pub known: bool,
    pub owner: Option<String>,
    pub detail: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct BackupFile {
    pub file: String,
    pub time: u64,
    pub size: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupSave {
    pub file: String,
    pub created: bool,
    pub count: usize,
}

/// 测量一次 TCP 连接耗时：能连上说明服务器可达（不代表 token / TLS 正确）
#[tauri::command]
pub async fn tcp_probe(host: String, port: u16, timeout_ms: u64) -> ProbeResult {
    tauri::async_runtime::spawn_blocking(move || tcp_probe_sync(host, port, timeout_ms))
        .await
        .unwrap_or_else(|e| ProbeResult { ok: false, ms: 0, detail: format!("探测被中断：{e}") })
}

fn tcp_probe_sync(host: String, port: u16, timeout_ms: u64) -> ProbeResult {
    let host = host.trim().trim_start_matches('[').trim_end_matches(']').to_string();
    if host.is_empty() || port == 0 {
        return ProbeResult { ok: false, ms: 0, detail: "服务器地址或端口为空".into() };
    }
    let timeout = Duration::from_millis(timeout_ms.clamp(200, 10_000));
    let started = Instant::now();
    match resolve_target(&host, port) {
        Err(e) => ProbeResult { ok: false, ms: started.elapsed().as_millis() as u64, detail: e },
        Ok(addrs) => {
            let mut last = String::new();
            for addr in addrs {
                match TcpStream::connect_timeout(&addr, timeout) {
                    Ok(_) => {
                        let ms = started.elapsed().as_millis() as u64;
                        return ProbeResult { ok: true, ms, detail: format!("{}:{port} 连接成功", addr.ip()) };
                    }
                    Err(e) => last = format!("{addr}：{e}"),
                }
            }
            ProbeResult {
                ok: false,
                ms: started.elapsed().as_millis() as u64,
                detail: if last.is_empty() { "没有可用的解析结果".into() } else { last },
            }
        }
    }
}

/// TLS 握手探测：完成完整握手（含证书链校验），确认 frps 的 TLS 是否真的可用
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TlsProbe {
    pub ok: bool,
    pub ms: u64,
    pub detail: String,
}

#[tauri::command]
pub async fn tls_probe(host: String, port: u16, timeout_ms: u64) -> TlsProbe {
    tauri::async_runtime::spawn_blocking(move || tls_probe_sync(host, port, timeout_ms))
        .await
        .unwrap_or_else(|e| TlsProbe { ok: false, ms: 0, detail: format!("探测被中断：{e}") })
}

fn tls_probe_sync(host: String, port: u16, timeout_ms: u64) -> TlsProbe {
    let host = host.trim().trim_start_matches('[').trim_end_matches(']').to_string();
    if host.is_empty() || port == 0 {
        return TlsProbe { ok: false, ms: 0, detail: "服务器地址或端口为空".into() };
    }
    let timeout = Duration::from_millis(timeout_ms.clamp(300, 15_000));
    let started = Instant::now();
    let addrs = match resolve_target(&host, port) {
        Ok(a) => a,
        Err(e) => return TlsProbe { ok: false, ms: 0, detail: e },
    };
    let mut sock = {
        let mut last = String::new();
        let mut ok = None;
        for addr in &addrs {
            match TcpStream::connect_timeout(addr, timeout) {
                Ok(s) => {
                    ok = Some(s);
                    break;
                }
                Err(e) => last = format!("{addr}：{e}"),
            }
        }
        match ok {
            Some(s) => s,
            None => {
                return TlsProbe {
                    ok: false,
                    ms: started.elapsed().as_millis() as u64,
                    detail: if last.is_empty() { "无法连接服务器端口".into() } else { last },
                };
            }
        }
    };
    sock.set_read_timeout(Some(timeout)).ok();
    sock.set_write_timeout(Some(timeout)).ok();

    let mut roots = rustls::RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let provider = std::sync::Arc::new(rustls::crypto::ring::default_provider());
    let config = match rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
    {
        Ok(builder) => builder.with_root_certificates(roots).with_no_client_auth(),
        Err(e) => {
            return TlsProbe { ok: false, ms: started.elapsed().as_millis() as u64, detail: format!("TLS 配置失败：{e}") };
        }
    };
    let server_name = match rustls::pki_types::ServerName::try_from(host.clone()) {
        Ok(n) => n,
        Err(_) => {
            return TlsProbe { ok: false, ms: started.elapsed().as_millis() as u64, detail: format!("{host} 不是合法的 TLS 域名（可改用 IP 直连 + 关闭证书校验）") };
        }
    };
    let mut conn = match rustls::ClientConnection::new(std::sync::Arc::new(config), server_name) {
        Ok(c) => c,
        Err(e) => {
            return TlsProbe { ok: false, ms: started.elapsed().as_millis() as u64, detail: format!("TLS 初始化失败：{e}") };
        }
    };
    match conn.complete_io(&mut sock) {
        Ok(_) => {
            let ms = started.elapsed().as_millis() as u64;
            TlsProbe { ok: true, ms, detail: format!("TLS 握手成功（{ms} ms，证书校验通过）") }
        }
        Err(e) => TlsProbe {
            ok: false,
            ms: started.elapsed().as_millis() as u64,
            detail: format!("TLS 握手失败：{e}"),
        },
    }
}

/// 域名 / IP 解析：返回全部地址，失败时给出具体原因
#[tauri::command]
pub async fn dns_resolve(host: String) -> DnsResult {
    tauri::async_runtime::spawn_blocking(move || dns_resolve_sync(host))
        .await
        .unwrap_or_else(|e| DnsResult {
            ok: false,
            ms: 0,
            addrs: Vec::new(),
            detail: format!("解析被中断：{e}"),
        })
}

fn dns_resolve_sync(host: String) -> DnsResult {
    let host = host.trim().to_string();
    if host.is_empty() {
        return DnsResult { ok: false, ms: 0, addrs: Vec::new(), detail: "服务器地址为空".into() };
    }
    let started = Instant::now();
    match (host.as_str(), 443u16).to_socket_addrs() {
        Ok(iter) => {
            let mut addrs: Vec<String> = Vec::new();
            for a in iter {
                let s = a.ip().to_string();
                if !addrs.contains(&s) {
                    addrs.push(s);
                }
            }
            DnsResult {
                ok: !addrs.is_empty(),
                ms: started.elapsed().as_millis() as u64,
                detail: if addrs.is_empty() { "解析结果为空".into() } else { format!("解析到 {} 个地址", addrs.len()) },
                addrs,
            }
        }
        Err(e) => DnsResult {
            ok: false,
            ms: started.elapsed().as_millis() as u64,
            addrs: Vec::new(),
            detail: format!("解析失败：{e}"),
        },
    }
}

/// 本地端口是否已被占用（尝试连接 127.0.0.1:port），并尽量给出占用进程
#[tauri::command]
pub async fn port_check(ip: String, port: u16) -> PortCheck {
    tauri::async_runtime::spawn_blocking(move || port_check_sync(ip, port))
        .await
        .unwrap_or_else(|e| PortCheck {
            in_use: false,
            known: false,
            owner: None,
            detail: format!("检测被中断：{e}"),
        })
}

fn port_check_sync(ip: String, port: u16) -> PortCheck {
    if port == 0 {
        return PortCheck { in_use: false, known: true, owner: None, detail: "未填写端口".into() };
    }
    let ip = ip.trim();
    let target = match ip {
        "" | "0.0.0.0" | "::" | "[::]" => "127.0.0.1".to_string(),
        "localhost" => "127.0.0.1".to_string(),
        other => other.trim_start_matches('[').trim_end_matches(']').to_string(),
    };
    let timeout = Duration::from_millis(500);
    let addr = match resolve_target(&target, port) {
        Ok(list) => list.into_iter().next(),
        Err(_) => None,
    };
    let Some(addr) = addr else {
        return PortCheck { in_use: false, known: false, owner: None, detail: format!("无法解析本地地址 {target}") };
    };
    match TcpStream::connect_timeout(&addr, timeout) {
        Ok(_) => {
            let owner = port_owner(port);
            let detail = match &owner {
                Some(o) => format!("端口 {port} 已被 {o} 占用"),
                None => format!("端口 {port} 已被其它程序占用"),
            };
            PortCheck { in_use: true, known: true, owner, detail }
        }
        Err(e) if e.kind() == std::io::ErrorKind::ConnectionRefused => {
            PortCheck { in_use: false, known: true, owner: None, detail: format!("端口 {port} 空闲") }
        }
        Err(e) => PortCheck {
            in_use: false,
            known: false,
            owner: None,
            detail: format!("端口 {port} 探测超时或不可达（{e}）"),
        },
    }
}

/// 读取 frps 面板里某个代理的今日流量（需要面板地址 + 账号密码）
/// 返回面板原始 JSON，由前端解析 todayTrafficIn / todayTrafficOut / curConns
#[tauri::command]
pub async fn frps_proxy_stats(
    addr: String,
    port: u16,
    user: String,
    password: String,
    kind: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || frps_proxy_stats_sync(addr, port, user, password, kind))
        .await
        .unwrap_or_else(|e| Err(format!("请求被中断：{e}")))
}

fn frps_proxy_stats_sync(
    addr: String,
    port: u16,
    user: String,
    password: String,
    kind: String,
) -> Result<String, String> {
    let addr = addr.trim();
    if addr.is_empty() || port == 0 {
        return Err("还没有配置 frps 面板地址".into());
    }
    let host = addr.trim_start_matches("http://").trim_start_matches("https://").trim_end_matches('/');
    let scheme = if addr.starts_with("https://") { "https" } else { "http" };
    let kind = match kind.as_str() {
        "udp" => "udp",
        "http" => "http",
        "https" => "https",
        "stcp" => "stcp",
        "xtcp" => "xtcp",
        "sudp" => "sudp",
        _ => "tcp",
    };
    let url = format!("{scheme}://{host}:{port}/api/proxy/{kind}");
    let auth = format!("Basic {}", b64(format!("{user}:{password}").as_bytes()));
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_millis(900))
        .timeout_read(Duration::from_millis(1800))
        .build();
    let resp = agent
        .get(&url)
        .set("Authorization", &auth)
        .set("User-Agent", "FRP-Tunnel-Manager")
        .call()
        .map_err(|e| format!("连接面板失败：{e}"))?;
    let mut out = String::new();
    resp.into_reader()
        .take(2 * 1024 * 1024)
        .read_to_string(&mut out)
        .map_err(|e| format!("读取面板响应失败：{e}"))?;
    Ok(out)
}

/// 保存一份 frpc.toml 快照（内容与最新一份相同则跳过），只保留最近 20 份
#[tauri::command]
pub fn backup_save(id: String, toml: String) -> Result<BackupSave, String> {
    let dir = backup_dir(&id)?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建备份目录失败：{e}"))?;
    let files = list_backups(&dir);
    if let Some(latest) = files.first() {
        if let Ok(old) = std::fs::read_to_string(dir.join(&latest.file)) {
            if old == toml {
                return Ok(BackupSave { file: latest.file.clone(), created: false, count: files.len() });
            }
        }
    }
    let mut stamp = now_millis();
    let mut file = format!("frpc-{stamp}.toml");
    while dir.join(&file).exists() {
        stamp += 1;
        file = format!("frpc-{stamp}.toml");
    }
    std::fs::write(dir.join(&file), toml.as_bytes()).map_err(|e| format!("写入备份失败：{e}"))?;
    let mut after = list_backups(&dir);
    while after.len() > BACKUP_KEEP {
        if let Some(oldest) = after.pop() {
            let _ = std::fs::remove_file(dir.join(oldest.file));
        }
    }
    Ok(BackupSave { file, created: true, count: after.len() })
}

/// 列出某个项目的配置快照，最新的在前
#[tauri::command]
pub fn backup_list(id: String) -> Result<Vec<BackupFile>, String> {
    let dir = backup_dir(&id)?;
    if !dir.exists() {
        return Ok(Vec::new());
    }
    Ok(list_backups(&dir))
}

/// 读取一份快照内容，用于回滚或对比
#[tauri::command]
pub fn backup_read(id: String, file: String) -> Result<String, String> {
    let dir = backup_dir(&id)?;
    if !safe_backup_name(&file) {
        return Err("备份文件名非法".into());
    }
    std::fs::read_to_string(dir.join(&file)).map_err(|e| format!("读取备份失败：{e}"))
}

/// 校验 TOML 语法，返回错误位置（保存原始配置前先跑一遍）
#[tauri::command]
pub fn toml_validate(text: String) -> Result<(), String> {
    toml::from_str::<toml::Value>(&text)
        .map(|_| ())
        .map_err(|e| format!("{e}"))
}

/// 项目目录的绝对路径（右键「打开项目目录」用）
#[tauri::command]
pub fn project_dir_path(id: String) -> Result<String, String> {
    let dir = paths::project_dir(&id)?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建项目目录失败：{e}"))?;
    Ok(dir.display().to_string())
}

/// 本机常见的 frpc.toml（用于空项目时一键扫描导入）。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TomlCandidate {
    pub path: String,
    pub server: String,
    pub proxies: usize,
    pub modified: u64,
}

const TOML_SCAN_BUDGET: usize = 60000;
const TOML_SCAN_DEPTH: usize = 4;
const TOML_SCAN_LIMIT: usize = 50;

const TOML_SKIP_DIRS: [&str; 12] = [
    "appdata",
    "node_modules",
    "target",
    ".git",
    "windows",
    "program files",
    "program files (x86)",
    "$recycle.bin",
    "system volume information",
    "tmp",
    ".cache",
    "library",
];

fn toml_candidate(path: &Path) -> Option<TomlCandidate> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > 1024 * 1024 {
        return None;
    }
    let text = std::fs::read_to_string(path).ok()?;
    let val: toml::Value = text.parse().ok()?;
    let server = val
        .get("serverAddr")
        .and_then(|v| v.as_str())
        .or_else(|| val.get("common").and_then(|c| c.get("serverAddr")).and_then(|v| v.as_str()))
        .unwrap_or("")
        .to_string();
    let port = val
        .get("serverPort")
        .and_then(|v| v.as_integer())
        .or_else(|| val.get("common").and_then(|c| c.get("serverPort")).and_then(|v| v.as_integer()))
        .unwrap_or(0);
    let proxies = val
        .get("proxies")
        .and_then(|v| v.as_array())
        .map(|a| a.len())
        .unwrap_or(0);
    let modified = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    Some(TomlCandidate {
        path: path.display().to_string(),
        server: if port > 0 { format!("{server}:{port}") } else { server },
        proxies,
        modified,
    })
}

fn walk_toml(dir: &Path, depth: usize, budget: &mut usize, out: &mut Vec<TomlCandidate>, deadline: Instant) {
    if depth == 0 || *budget == 0 || out.len() >= TOML_SCAN_LIMIT || Instant::now() > deadline {
        return;
    }
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for entry in rd.flatten() {
        if *budget == 0 || out.len() >= TOML_SCAN_LIMIT || Instant::now() > deadline {
            return;
        }
        *budget = budget.saturating_sub(1);
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let Ok(ft) = entry.file_type() else { continue };
        if ft.is_symlink() {
            continue;
        }
        let path = entry.path();
        if ft.is_dir() {
            let low = name.to_lowercase();
            if TOML_SKIP_DIRS.contains(&low.as_str()) {
                continue;
            }
            walk_toml(&path, depth - 1, budget, out, deadline);
        } else if name.eq_ignore_ascii_case("frpc.toml") {
            if let Some(c) = toml_candidate(&path) {
                out.push(c);
            }
        }
    }
}

/// 本机固定磁盘的根目录（Windows 为 A:\ ~ Z:\ 中存在的盘符；其它平台给几个常见根）。
fn drive_roots() -> Vec<PathBuf> {
    #[cfg(windows)]
    {
        (b'A'..=b'Z')
            .filter_map(|c| {
                let root = PathBuf::from(format!("{}:\\", c as char));
                root.is_dir().then_some(root)
            })
            .collect()
    }
    #[cfg(not(windows))]
    {
        ["/home", "/opt", "/srv", "/usr/local"]
            .iter()
            .map(PathBuf::from)
            .filter(|p| p.is_dir())
            .collect()
    }
}

/// 扫描本机常见的 frpc.toml（桌面/下载/文档 → 程序目录 → 用户主目录，深度 4、条目上限 20000）。
/// 不读托管目录 projects/ 里的配置，避免把已有项目再导入一遍。
#[tauri::command]
pub async fn scan_local_toml() -> Vec<TomlCandidate> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut out: Vec<TomlCandidate> = Vec::new();
        let mut budget = TOML_SCAN_BUDGET;
        let mut roots: Vec<PathBuf> = Vec::new();
        // 先扫用户桌面上放 frpc.toml 的常见位置，再扫程序目录与整个主目录。
        if let Ok(home) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
            let home = PathBuf::from(home);
            for sub in ["Desktop", "Downloads", "Documents"] {
                let p = home.join(sub);
                if p.is_dir() {
                    roots.push(p);
                }
            }
            if let Ok(base) = paths::base_dir() {
                roots.push(base.clone());
                if let Some(parent) = base.parent() {
                    roots.push(parent.to_path_buf());
                }
            }
            if let Ok(cwd) = std::env::current_dir() {
                roots.push(cwd);
            }
            roots.push(home);
        } else {
            if let Ok(base) = paths::base_dir() {
                roots.push(base.clone());
                if let Some(parent) = base.parent() {
                    roots.push(parent.to_path_buf());
                }
            }
            if let Ok(cwd) = std::env::current_dir() {
                roots.push(cwd);
            }
        }
        let started = Instant::now();
        // 最长 10 秒：全盘扫描很吃时间，超过就直接返回已有的结果。
        let deadline = started + Duration::from_secs(10);
        let managed = paths::projects_dir().ok();
        for root in roots {
            if !root.is_dir() || Instant::now() > deadline {
                continue;
            }
            walk_toml(&root, TOML_SCAN_DEPTH, &mut budget, &mut out, deadline);
        }
        // 便携版 frp 常被放在别的盘（如 D:\Software\Network\frp），再按盘符全盘扫一遍。
        // 系统盘放在最前面扫，保证 C 盘的配置不会被时限先耗光。
        let system_drive = std::env::var("SystemDrive").ok();
        let mut drives = drive_roots();
        if let Some(sys) = &system_drive {
            let sys_root = format!("{}\\", sys);
            drives.sort_by_key(|d| {
                if d.display().to_string().to_lowercase() == sys_root.to_lowercase() {
                    0
                } else {
                    1
                }
            });
        }
        let mut drive_budget = 40000usize;
        for drive in drives {
            if Instant::now() > deadline || drive_budget == 0 {
                break;
            }
            let mut local = drive_budget.min(10000);
            walk_toml(&drive, 4, &mut local, &mut out, deadline);
            drive_budget = drive_budget.saturating_sub(drive_budget.min(10000) - local);
        }
        if let Some(managed) = &managed {
            let managed = managed.display().to_string();
            out.retain(|c| !c.path.starts_with(&managed));
        }
        let mut seen = HashSet::new();
        out.retain(|c| seen.insert(c.path.clone()));
        out.sort_by(|a, b| b.modified.cmp(&a.modified));
        out.truncate(TOML_SCAN_LIMIT);
        out
    })
    .await
    .unwrap_or_default()
}

/// 只扫描用户指定的目录（弹窗里的「选择目录…」），深度 6、条目上限 40000。
#[tauri::command]
pub async fn scan_toml_dir(dir: String) -> Vec<TomlCandidate> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut out: Vec<TomlCandidate> = Vec::new();
        let mut budget = 40000usize;
        let deadline = Instant::now() + Duration::from_secs(8);
        walk_toml(Path::new(&dir), 6, &mut budget, &mut out, deadline);
        let mut seen = HashSet::new();
        out.retain(|c| seen.insert(c.path.clone()));
        out.sort_by(|a, b| b.modified.cmp(&a.modified));
        out.truncate(TOML_SCAN_LIMIT);
        out
    })
    .await
    .unwrap_or_default()
}

/// 数据目录的绝对路径（状态栏展示与「打开所在位置」用）。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PathsInfo {
    pub base: String,
    pub projects: String,
    pub config: String,
    pub versions: String,
}

#[tauri::command]
pub fn paths_info() -> Result<PathsInfo, String> {
    let base = paths::base_dir()?;
    Ok(PathsInfo {
        projects: paths::projects_dir()?.display().to_string(),
        config: paths::config_dir()?.join("store.json").display().to_string(),
        versions: paths::versions_dir()?.display().to_string(),
        base: base.display().to_string(),
    })
}

/// 找出本机正在运行、但不是本程序拉起的 frpc 进程。
/// 两条路径：
/// ① 命令行里带 `-c <配置>` 的普通进程；
/// ② 由 Windows 服务（例如 nssm 托管）拉起的 frpc —— 这类进程的
///    CommandLine 在普通权限下读不到，改从服务注册表 Parameters 里
///    取 Application / AppParameters / AppDirectory，再读配置。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ExternalFrpc {
    pub pid: u32,
    pub config_path: String,
    pub server_addr: String,
    pub server_port: u16,
    pub proxy_names: Vec<String>,
    pub admin_port: Option<u16>,
    pub service: Option<String>,
}

#[derive(Clone, Debug)]
struct FrpcProc {
    pid: u32,
    parent: u32,
    cmd: String,
}

#[derive(Clone, Debug)]
struct FrpcService {
    name: String,
    running: bool,
    pid: u32,
    app: String,
    args: String,
    dir: String,
    pathname: String,
}

#[tauri::command]
pub async fn find_external_frpc() -> Vec<ExternalFrpc> {
    tauri::async_runtime::spawn_blocking(find_external_frpc_sync)
        .await
        .unwrap_or_default()
}

fn find_external_frpc_sync() -> Vec<ExternalFrpc> {
    let procs = frpc_processes();
    let services = frpc_services_cached();
    let mut out: Vec<ExternalFrpc> = Vec::new();
    let mut seen: HashSet<u32> = HashSet::new();
    for p in &procs {
        if p.cmd.trim().is_empty() {
            continue;
        }
        if let Some(item) = external_from(p.pid, &p.cmd, None, None) {
            if seen.insert(p.pid) {
                out.push(item);
            }
        }
    }
    for s in &services {
        if !s.running {
            continue;
        }
        let child = procs.iter().find(|p| p.parent == s.pid);
        let pid = child.map(|c| c.pid).unwrap_or(s.pid);
        if seen.contains(&pid) {
            continue;
        }
        let cmd = if s.app.trim().is_empty() {
            s.pathname.clone()
        } else if s.args.trim().is_empty() {
            s.app.clone()
        } else {
            format!("{} {}", s.app, s.args)
        };
        let base = if s.dir.trim().is_empty() { None } else { Some(s.dir.as_str()) };
        if let Some(item) = external_from(pid, &cmd, base, Some(s.name.clone())) {
            if seen.insert(pid) {
                out.push(item);
            }
        }
    }
    out
}

#[cfg(windows)]
/// 服务列表 30 秒缓存：每次轮询都枚举服务 + 读注册表太慢
fn frpc_services_cached() -> Vec<FrpcService> {
    use std::sync::{Mutex, OnceLock};
    use std::time::{Duration, Instant};
    static CACHE: OnceLock<Mutex<Option<(Instant, Vec<FrpcService>)>>> = OnceLock::new();
    let cell = CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cell.lock() {
        if let Some((at, list)) = guard.as_ref() {
            if at.elapsed() < Duration::from_secs(30) {
                return list.clone();
            }
        }
    }
    let fresh = frpc_services();
    if let Ok(mut guard) = cell.lock() {
        *guard = Some((Instant::now(), fresh.clone()));
    }
    fresh
}

#[cfg(windows)]
#[cfg(not(windows))]
fn frpc_services_cached() -> Vec<FrpcService> {
    Vec::new()
}

#[cfg(windows)]
fn frpc_processes() -> Vec<FrpcProc> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let script = "$ErrorActionPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_Process -Filter \"Name like 'frpc%'\" | ForEach-Object { \"$($_.ProcessId)`t$($_.ParentProcessId)`t$($_.CommandLine)\" }";
    let out = std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    let Ok(out) = out else { return Vec::new() };
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    let mut list = Vec::new();
    for line in text.lines() {
        let line = line.trim_end_matches('\r');
        if line.trim().is_empty() {
            continue;
        }
        let mut parts = line.splitn(3, '\t');
        let (Some(pid), Some(parent)) = (parts.next(), parts.next()) else { continue };
        let (Ok(pid), Ok(parent)) = (pid.trim().parse::<u32>(), parent.trim().parse::<u32>()) else {
            continue;
        };
        let cmd = parts.next().unwrap_or_default().trim().to_string();
        list.push(FrpcProc { pid, parent, cmd });
    }
    list
}

#[cfg(not(windows))]
fn frpc_processes() -> Vec<FrpcProc> {
    let out = std::process::Command::new("ps").args(["-axo", "pid=,ppid=,command="]).output();
    let Ok(out) = out else { return Vec::new() };
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    let mut list = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || !line.contains("frpc") {
            continue;
        }
        let mut it = line.split_whitespace();
        let (Some(pid), Some(ppid)) = (it.next(), it.next()) else { continue };
        let (Ok(pid), Ok(parent)) = (pid.parse::<u32>(), ppid.parse::<u32>()) else { continue };
        let cmd = it.collect::<Vec<_>>().join(" ");
        list.push(FrpcProc { pid, parent, cmd });
    }
    list
}

#[cfg(windows)]
fn frpc_services() -> Vec<FrpcService> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let script = "$ErrorActionPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_Service | ForEach-Object { $n=$_.Name; $p=Get-ItemProperty \"HKLM:\\SYSTEM\\CurrentControlSet\\Services\\$n\\Parameters\" -ErrorAction SilentlyContinue; $app=$p.Application; if (($app -like '*frpc*') -or ($_.PathName -like '*frpc*')) { \"$($_.State)`t$($_.ProcessId)`t$app`t$($p.AppParameters)`t$($p.AppDirectory)`t$n`t$($_.PathName)\" } }";
    let out = std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    let Ok(out) = out else { return Vec::new() };
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    let mut list = Vec::new();
    for line in text.lines() {
        let line = line.trim_end_matches('\r');
        if line.trim().is_empty() {
            continue;
        }
        let parts: Vec<&str> = line.splitn(7, '\t').collect();
        if parts.len() < 7 {
            continue;
        }
        let Ok(pid) = parts[1].trim().parse::<u32>() else { continue };
        list.push(FrpcService {
            running: parts[0].trim().eq_ignore_ascii_case("Running"),
            pid,
            app: parts[2].trim().to_string(),
            args: parts[3].trim().to_string(),
            dir: parts[4].trim().to_string(),
            name: parts[5].trim().to_string(),
            pathname: parts[6].trim().to_string(),
        });
    }
    list
}

#[cfg(not(windows))]
fn frpc_services() -> Vec<FrpcService> {
    Vec::new()
}

fn cmdline_config(cmd: &str) -> Option<String> {
    let mut tokens: Vec<String> = Vec::new();
    let mut cur = String::new();
    let mut quoted = false;
    for ch in cmd.chars() {
        match ch {
            '"' => quoted = !quoted,
            c if c.is_whitespace() && !quoted => {
                if !cur.is_empty() {
                    tokens.push(std::mem::take(&mut cur));
                }
            }
            c => cur.push(c),
        }
    }
    if !cur.is_empty() {
        tokens.push(cur);
    }
    for (i, token) in tokens.iter().enumerate() {
        if token == "-c" || token == "--config" {
            if let Some(next) = tokens.get(i + 1) {
                return Some(next.clone());
            }
        }
        if let Some(rest) = token.strip_prefix("--config=") {
            if !rest.is_empty() {
                return Some(rest.to_string());
            }
        }
    }
    None
}

/// 读 frpc 配置并尽量返回绝对路径。
/// 绝对路径直接读；相对路径先按服务的工作目录（AppDirectory）拼，
/// 再沿本程序 exe 的上级目录逐级尝试。
fn load_frpc_config(path: &str, base_dir: Option<&str>) -> Option<(String, String)> {
    let p = Path::new(path);
    if let Ok(text) = std::fs::read_to_string(p) {
        let abs = std::fs::canonicalize(p)
            .map(|x| {
                let s = x.to_string_lossy().to_string();
                s.strip_prefix(r"\\?\").map(str::to_string).unwrap_or(s)
            })
            .unwrap_or_else(|_| path.to_string());
        return Some((text, abs));
    }
    if !p.is_relative() {
        return None;
    }
    if let Some(base) = base_dir {
        let joined = Path::new(base).join(p);
        if let Ok(text) = std::fs::read_to_string(&joined) {
            return Some((text, joined.to_string_lossy().to_string()));
        }
    }
    let mut dir = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf));
    for _ in 0..4 {
        let Some(d) = dir else { break };
        let joined = d.join(p);
        if let Ok(text) = std::fs::read_to_string(&joined) {
            return Some((text, joined.to_string_lossy().to_string()));
        }
        dir = d.parent().map(Path::to_path_buf);
    }
    None
}

fn external_from(
    pid: u32,
    cmd: &str,
    base_dir: Option<&str>,
    service: Option<String>,
) -> Option<ExternalFrpc> {
    let config_path = cmdline_config(cmd)?;
    let (text, resolved) = load_frpc_config(&config_path, base_dir)?;
    let root: toml::Value = text.parse().ok()?;
    let common = root.get("common");
    let server_addr = root
        .get("serverAddr")
        .and_then(toml::Value::as_str)
        .or_else(|| common.and_then(|c| c.get("server_addr")).and_then(toml::Value::as_str))
        .unwrap_or_default()
        .trim()
        .to_string();
    if server_addr.is_empty() {
        return None;
    }
    let server_port = root
        .get("serverPort")
        .and_then(toml::Value::as_integer)
        .or_else(|| common.and_then(|c| c.get("server_port")).and_then(toml::Value::as_integer))
        .unwrap_or(7000);
    if !(1..=65535).contains(&server_port) {
        return None;
    }
    let mut proxy_names = Vec::new();
    if let Some(list) = root.get("proxies").and_then(toml::Value::as_array) {
        for p in list {
            if let Some(name) = p.get("name").and_then(toml::Value::as_str) {
                proxy_names.push(name.trim().to_string());
            }
        }
    }
    let admin_port = root
        .get("webServer")
        .and_then(|w| w.get("port"))
        .and_then(toml::Value::as_integer)
        .or_else(|| root.get("web").and_then(|w| w.get("port")).and_then(toml::Value::as_integer))
        .filter(|p| (1..=65535).contains(p))
        .map(|p| p as u16);
    Some(ExternalFrpc {
        pid,
        config_path: resolved,
        server_addr,
        server_port: server_port as u16,
        proxy_names,
        admin_port,
        service,
    })
}

fn resolve_target(host: &str, port: u16) -> Result<Vec<std::net::SocketAddr>, String> {
    (host, port)
        .to_socket_addrs()
        .map(|iter| iter.collect())
        .map_err(|e| format!("解析 {host} 失败：{e}"))
}

fn backup_dir(id: &str) -> Result<PathBuf, String> {
    Ok(paths::project_dir(id)?.join("backups"))
}

fn safe_backup_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name.ends_with(".toml")
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
}

fn list_backups(dir: &Path) -> Vec<BackupFile> {
    let mut out: Vec<BackupFile> = Vec::new();
    let Ok(entries) = std::fs::read_dir(dir) else {
        return out;
    };
    for entry in entries.flatten() {
        let file = entry.file_name().to_string_lossy().to_string();
        if !safe_backup_name(&file) {
            continue;
        }
        let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
        let time = file
            .trim_start_matches("frpc-")
            .trim_end_matches(".toml")
            .parse::<u64>()
            .unwrap_or(0);
        if time == 0 {
            continue;
        }
        out.push(BackupFile { file, time, size });
    }
    out.sort_by(|a, b| b.time.cmp(&a.time));
    out
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 极简 base64（仅用于面板 Basic Auth，避免为一个编码引入依赖）
fn b64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = ((b[0] as u32) << 16) | ((b[1] as u32) << 8) | b[2] as u32;
        out.push(TABLE[(n >> 18) as usize & 63] as char);
        out.push(TABLE[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { TABLE[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[n as usize & 63] as char } else { '=' });
    }
    out
}

/// 找出监听指定端口的进程名（尽力而为，找不到就返回 None）
fn port_owner(port: u16) -> Option<String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let out = std::process::Command::new("netstat")
            .args(["-ano", "-p", "TCP"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .ok()?;
        let text = String::from_utf8_lossy(&out.stdout);
        let pid = text.lines().find_map(|line| {
            let cols: Vec<&str> = line.split_whitespace().collect();
            if cols.len() < 5 || cols[3] != "LISTENING" {
                return None;
            }
            let local = cols[1];
            let local_port = local.rsplit(':').next()?.parse::<u16>().ok()?;
            if local_port == port {
                cols[4].parse::<u32>().ok()
            } else {
                None
            }
        })?;
        let list = std::process::Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/FO", "CSV", "/NH"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .ok()?;
        let line = String::from_utf8_lossy(&list.stdout).lines().next()?.to_string();
        let name = line.trim().trim_start_matches('"').split('"').next().unwrap_or("").to_string();
        if name.is_empty() {
            return Some(format!("PID {pid}"));
        }
        return Some(format!("{name}（PID {pid}）"));
    }
    #[cfg(target_os = "macos")]
    {
        let out = std::process::Command::new("lsof")
            .args(["-nP", &format!("-iTCP:{port}"), "-sTCP:LISTEN", "-Fpc"])
            .output()
            .ok()?;
        let text = String::from_utf8_lossy(&out.stdout);
        let mut pid = String::new();
        let mut name = String::new();
        for line in text.lines() {
            if let Some(p) = line.strip_prefix('p') {
                pid = p.to_string();
            } else if let Some(c) = line.strip_prefix('c') {
                name = c.to_string();
            }
        }
        if name.is_empty() {
            return None;
        }
        return Some(if pid.is_empty() { name } else { format!("{name}（PID {pid}）") });
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let out = std::process::Command::new("ss").args(["-ltnp"]).output().ok()?;
        let text = String::from_utf8_lossy(&out.stdout);
        for line in text.lines() {
            if !line.contains(&format!(":{port} ")) {
                continue;
            }
            let Some(users) = line.split("users:(").nth(1) else {
                continue;
            };
            let name = users.split('"').nth(1).unwrap_or("");
            let pid = users
                .split("pid=")
                .nth(1)
                .and_then(|s| s.split(',').next())
                .unwrap_or("");
            if !name.is_empty() {
                return Some(if pid.is_empty() {
                    name.to_string()
                } else {
                    format!("{name}（PID {pid}）")
                });
            }
        }
        return None;
    }
    #[allow(unreachable_code)]
    {
        let _ = port;
        None
    }
}

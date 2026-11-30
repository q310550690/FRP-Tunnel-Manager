//! 辅助能力：连通性诊断、端口占用检测、frps 面板代理流量、配置快照备份。
//! 全部只依赖标准库 + 已有的 ureq，不引入新 crate。
use crate::paths;
use serde::Serialize;
use std::io::Read;
use std::net::{TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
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
pub fn tcp_probe(host: String, port: u16, timeout_ms: u64) -> ProbeResult {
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
pub fn tls_probe(host: String, port: u16, timeout_ms: u64) -> TlsProbe {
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
pub fn dns_resolve(host: String) -> DnsResult {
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
pub fn port_check(ip: String, port: u16) -> PortCheck {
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
pub fn frps_proxy_stats(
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

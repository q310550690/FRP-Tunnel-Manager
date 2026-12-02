// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
pub mod frpc_import;
pub mod paths;
pub mod proc;
pub mod svc;
pub mod tools;
pub mod update;
pub mod versions;

#[cfg(windows)]
pub mod svc_host;

use std::collections::HashMap;
use tauri::Manager;

#[tauri::command]
async fn is_elevated() -> bool {
    tauri::async_runtime::spawn_blocking(is_elevated_sync)
        .await
        .unwrap_or(false)
}

fn is_elevated_sync() -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use std::process::Command;
        return matches!(
            Command::new("fltmc").creation_flags(0x0800_0000).output(),
            Ok(o) if o.status.success()
        );
    }
    // macOS 的 LaunchAgent、Linux 的 systemd 用户单元都以当前登录用户身份运行，
    // 不需要提权；前端只在「非管理员」时提示，这里恒为 true 可让「服务」相关 UI 正常工作。
    #[cfg(not(windows))]
    {
        true
    }
}

#[tauri::command]
fn relaunch_elevated(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = &app;
        return Err("当前平台不需要管理员权限：服务以当前用户身份运行（macOS 用 launchd，Linux 用 systemd 用户单元）。".into());
    }
    #[cfg(windows)]
    {
        let exe = std::env::current_exe().map_err(|e| format!("定位程序路径失败：{e}"))?;
        let script = format!("Start-Process -FilePath '{}' -Verb RunAs", exe.display());
        let mut cmd = std::process::Command::new("powershell.exe");
        cmd.args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", &script]);
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
        cmd.spawn().map_err(|e| format!("启动管理员实例失败：{e}"))?;
        app.exit(0);
        Ok(())
    }
}

#[tauri::command]

fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

/// 通过 Rust 侧发起 GET（用于拉 GitHub Releases；支持 HTTP 代理）
#[tauri::command]
fn http_get_text(url: String, proxy: Option<String>) -> Result<String, String> {
    let mut agent = ureq::AgentBuilder::new().timeout(std::time::Duration::from_secs(20));
    if let Some(p) = proxy.as_deref().map(str::trim).filter(|p| !p.is_empty()) {
        let parsed = ureq::Proxy::new(p).map_err(|e| format!("代理地址无效：{e}"))?;
        agent = agent.proxy(parsed);
    }
    let resp = agent
        .build()
        .get(&url)
        .set("User-Agent", "FRP-Tunnel-Manager")
        .set("Accept", "application/vnd.github+json")
        .call()
        .map_err(|e| format!("请求失败：{e}"))?;
    resp.into_string().map_err(|e| format!("读取响应失败：{e}"))
}

/// 便携存储：<exe 所在目录>/config/store.json
fn store_path() -> Result<std::path::PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| format!("定位程序目录失败：{e}"))?;
    let dir = exe.parent().ok_or("定位程序目录失败")?.join("config");
    Ok(dir.join("store.json"))
}

/// 读取本地数据；文件不存在时返回空字符串
#[tauri::command]
fn read_store() -> Result<String, String> {
    let p = store_path()?;
    match std::fs::read_to_string(&p) {
        Ok(t) => Ok(t),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(format!("读取 {} 失败：{e}", p.display())),
    }
}

/// 原子写入本地数据，返回实际落盘路径
#[tauri::command]
fn write_store(json: String) -> Result<String, String> {
    let p = store_path()?;
    if let Some(dir) = p.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("创建目录失败：{e}"))?;
    }
    let tmp = p.with_extension("json.tmp");
    std::fs::write(&tmp, json.as_bytes()).map_err(|e| format!("写入失败：{e}"))?;
    std::fs::rename(&tmp, &p).map_err(|e| format!("保存失败：{e}"))?;
    Ok(p.display().to_string())
}

/// 配置文件读写上限，避免误选超大文件把界面卡死
const CONFIG_FILE_LIMIT: u64 = 8 * 1024 * 1024;

/// 导出配置到用户选择的 JSON 文件（路径来自系统保存对话框）
#[tauri::command]
fn config_write_file(path: String, content: String) -> Result<(), String> {
    if content.len() as u64 > CONFIG_FILE_LIMIT {
        return Err("配置文件超过 8 MB，已取消保存".into());
    }
    let p = std::path::Path::new(&path);
    if p.as_os_str().is_empty() {
        return Err("保存路径为空".into());
    }
    if let Some(dir) = p.parent() {
        if !dir.as_os_str().is_empty() {
            std::fs::create_dir_all(dir).map_err(|e| format!("创建目录失败：{e}"))?;
        }
    }
    std::fs::write(p, content.as_bytes()).map_err(|e| format!("写入配置失败：{e}"))
}

/// 读取用户选择的 JSON 配置文件（路径来自系统打开对话框）
#[tauri::command]
fn config_read_file(path: String) -> Result<String, String> {
    let p = std::path::Path::new(&path);
    let meta = std::fs::metadata(p).map_err(|e| format!("读取配置失败：{e}"))?;
    if !meta.is_file() {
        return Err("选择的不是文件".into());
    }
    if meta.len() > CONFIG_FILE_LIMIT {
        return Err("配置文件超过 8 MB，已取消读取".into());
    }
    std::fs::read_to_string(p).map_err(|e| format!("读取配置失败：{e}"))
}

#[cfg(windows)]
mod rdp {
    use super::HashMap;
    use winreg::enums::*;
    use winreg::RegKey;

    const ROOT: &str = r"SOFTWARE\\Policies\\Microsoft\\Windows NT\\Terminal Services";

    const KEYS: [&str; 12] = [
        "bEnumerateHWBeforeSW",
        "AVCHardwareEncodePreferred",
        "AVC444ModePreferred",
        "fEnableWddmDriver",
        "MaxCompressionLevel",
        "GraphicsProfile",
        "ImageQuality",
        "SelectTransport",
        "SelectNetworkDetect",
        "fNoRemoteDesktopWallpaper",
        "fEnableRemoteFXAdvancedRemoteApp",
        "UseShellAppRuntimeRemoteApp",
    ];

    /// 读取当前生效的远程桌面组策略（只返回已配置的键）
    #[tauri::command]
    pub fn rdp_policy_get() -> Result<HashMap<String, i64>, String> {
        let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
        let key = match hklm.open_subkey_with_flags(ROOT, KEY_READ) {
            Ok(k) => k,
            Err(_) => return Ok(HashMap::new()),
        };
        let mut out = HashMap::new();
        for name in KEYS {
            if let Ok(v) = key.get_value::<u32, _>(name) {
                out.insert(name.to_string(), v as i64);
            }
        }
        Ok(out)
    }

    /// 写入一条策略；value=None 表示删除该值（恢复「未配置」）
    #[tauri::command]
    pub fn rdp_policy_set(name: String, value: Option<i64>) -> Result<(), String> {
        if !KEYS.contains(&name.as_str()) {
            return Err(format!("未知的策略名：{name}"));
        }
        let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
        let key = match hklm.open_subkey_with_flags(ROOT, KEY_WRITE | KEY_READ) {
            Ok(k) => k,
            Err(_) => hklm
                .create_subkey(ROOT)
                .map(|(k, _)| k)
                .map_err(|e| format!("打开注册表失败（需要管理员权限）：{e}"))?,
        };
        match value {
            Some(v) => key
                .set_value(&name, &(v as u32))
                .map_err(|e| format!("写入失败（需要管理员权限）：{e}")),
            None => {
                let _ = key.delete_value(&name);
                Ok(())
            }
        }
    }
}

#[cfg(not(windows))]
mod rdp {
    use super::HashMap;

    #[tauri::command]
    pub fn rdp_policy_get() -> Result<HashMap<String, i64>, String> {
        Ok(HashMap::new())
    }

    #[tauri::command]
    pub fn rdp_policy_set(_name: String, _value: Option<i64>) -> Result<(), String> {
        Err("仅支持 Windows".into())
    }
}

/// CLI 自检：`--verify-service <out.json>`
/// 走一遍完整服务生命周期（查询→安装→查询→停止→卸载→查询），每步结果写进 JSON 报告。
/// 需要管理员权限；不创建任何窗口，供无 CDP/无界面时验证 M3 成功路径。
pub fn verify_service(out_path: &str) {
    fn push(steps: &mut Vec<serde_json::Value>, name: &str, ok: bool, output: &str) {
        steps.push(serde_json::json!({ "name": name, "ok": ok, "output": output }));
    }
    fn push_res(
        steps: &mut Vec<serde_json::Value>,
        name: &str,
        r: &Result<svc::SvcResult, String>,
    ) -> bool {
        let (ok, out) = match r {
            Ok(s) => (s.ok, s.output.clone()),
            Err(e) => (false, e.clone()),
        };
        push(steps, name, ok, &out);
        ok
    }
    fn write_report(out_path: &str, ok: bool, service: &str, steps: &[serde_json::Value]) {
        let report = serde_json::json!({ "ok": ok, "service": service, "steps": steps });
        let text = serde_json::to_string_pretty(&report).unwrap_or_else(|_| "{}".into());
        let _ = std::fs::write(out_path, &text);
        println!("{text}");
    }

    let mut steps: Vec<serde_json::Value> = Vec::new();
    let mut ok = true;

    // 选一个已生成 frpc.toml 的项目
    let picked: Option<(String, String, String)> = (|| {
        let store = paths::config_dir().ok()?.join("store.json");
        let text = std::fs::read_to_string(store).ok()?;
        let v: serde_json::Value = serde_json::from_str(&text).ok()?;
        let arr = v.get("projects")?.as_array()?;
        for p in arr {
            let id = p.get("id")?.as_str()?.to_string();
            if !paths::project_toml(&id).map(|t| t.exists()).unwrap_or(false) {
                continue;
            }
            let name = p.get("serviceName")?.as_str()?.to_string();
            let ver = p.get("version")?.as_str().unwrap_or("").to_string();
            return Some((id, name, ver));
        }
        None
    })();
    let (id, name, version) = match picked {
        Some(x) => x,
        None => {
            push(
                &mut steps,
                "find-project",
                false,
                "store.json 里没有已生成 frpc.toml 的项目",
            );
            write_report(out_path, false, "-", &steps);
            return;
        }
    };

    let elevated = is_elevated_sync();
    push(
        &mut steps,
        "is-elevated",
        elevated,
        if cfg!(windows) {
            if elevated { "管理员" } else { "非管理员" }
        } else {
            "用户级服务（launchd / systemd），无需管理员权限"
        },
    );
    if !elevated {
        ok = false;
    }

    let q0 = svc::service_query(name.clone(), Some(id.clone()));
    push_res(&mut steps, "query-before", &q0);

    let inst = svc::service_install(
        name.clone(),
        name.clone(),
        format!("FRP Tunnel · {id}"),
        id.clone(),
        version.clone(),
    );
    if !push_res(&mut steps, "install", &inst) {
        ok = false;
    }

    // frpc 被拉起需要一点时间：launchd 有 ThrottleInterval，systemd 有 RestartSec
    std::thread::sleep(std::time::Duration::from_millis(2500));
    let q1 = svc::service_query(name.clone(), Some(id.clone()));
    let exists = matches!(&q1, Ok(s) if s.ok);
    push_res(&mut steps, "query-after-install", &q1);
    if !exists {
        ok = false;
    }
    let running = matches!(&q1, Ok(s) if s.ok && svc::query_running(&s.output));
    push(
        &mut steps,
        "running-after-install",
        running,
        if running {
            "托管进程已进入运行状态"
        } else {
            "托管进程未进入运行状态"
        },
    );
    if !running {
        ok = false;
    }

    let stop = svc::service_control(name.clone(), "stop".into(), Some(id.clone()));
    match &stop {
        Ok(s) => push(&mut steps, "stop", true, &s.output),
        Err(e) if svc::already_stopped(e) => push(&mut steps, "stop", true, "服务已是停止状态，跳过"),
        Err(e) => push(&mut steps, "stop", false, e),
    }
    std::thread::sleep(std::time::Duration::from_millis(800));

    let un = svc::service_uninstall(name.clone(), Some(id.clone()));
    if !push_res(&mut steps, "uninstall", &un) {
        ok = false;
    }
    std::thread::sleep(std::time::Duration::from_millis(600));

    let q2 = svc::service_query(name.clone(), Some(id.clone()));
    let gone = matches!(&q2, Ok(s) if !s.ok && s.output == "not-installed");
    match &q2 {
        Ok(s) => push(&mut steps, "query-after-uninstall", gone, &s.output),
        Err(e) => push(&mut steps, "query-after-uninstall", false, e),
    }
    if !gone {
        ok = false;
    }

    write_report(out_path, ok, &name, &steps);
}

/// 读取 store.json 里记住的窗口尺寸/位置/界面缩放并应用（物理像素）。
/// 读不到或数值无效时保持 tauri.conf.json 里的默认尺寸，由系统居中。
/// 界面缩放在显示窗口之前就设好，避免启动时先按 100% 画一帧再跳变。
fn apply_saved_window(win: &tauri::WebviewWindow) {
    let Ok(dir) = paths::config_dir() else { return };
    let Ok(text) = std::fs::read_to_string(dir.join("store.json")) else { return };
    let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) else { return };

    let scale = v
        .get("uiScale")
        .and_then(|x| x.as_f64())
        .filter(|s| (1.0..=1.5).contains(s))
        .unwrap_or(1.0);
    let _ = win.set_zoom(scale);

    let Some(ws) = v.get("windowState").filter(|x| !x.is_null()) else { return };
    let num = |k: &str| ws.get(k).and_then(|x| x.as_f64()).unwrap_or(0.0);
    let (x, y, w, h) = (num("x"), num("y"), num("w"), num("h"));
    let maximized = ws.get("maximized").and_then(|b| b.as_bool()).unwrap_or(false);

    if w >= 800.0 && h >= 500.0 {
        let _ = win.set_size(tauri::PhysicalSize::new(w as u32, h as u32));
    }
    if x.abs() < 20000.0 && y.abs() < 20000.0 {
        let _ = win.set_position(tauri::PhysicalPosition::new(x as i32, y as i32));
    }
    if maximized {
        let _ = win.maximize();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 单实例只在发行版启用：开发版要和已安装的版本同时跑，否则调试时会被直接唤醒退出。
    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default();
    #[cfg(not(debug_assertions))]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
        }));
    }
    let app = builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .manage(proc::Procs::default())
        .setup(|app| {
            // 如果上次是在应用内升级、且安装程序清空了程序目录，这里把快照还原回来。
            // 放到后台线程，避免拷贝大目录时阻塞窗口创建（表现为「启动未响应」）。
            std::thread::spawn(update::restore_after_upgrade);

            // 窗口在配置里是 visible:false（避免先按默认尺寸显示、再跳到记忆尺寸）。
            // 这里不依赖前端 JS：Rust 侧直接读 store.json 的记忆尺寸/位置，设好再显示，
            // 用户点图标后立刻看到窗口与启动页，而不是黑屏等 WebView2 起来。
            if let Some(win) = app.get_webview_window("main") {
                apply_saved_window(&win);
                let _ = win.show();
                let _ = win.set_focus();
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            greet,
            is_elevated,
            relaunch_elevated,
            http_get_text,
            read_store,
            write_store,
            config_write_file,
            config_read_file,
            update::update_download,
            update::update_file_size,
            update::update_install,
            frpc_import::project_import_toml,
            rdp::rdp_policy_get,
            rdp::rdp_policy_set,
            versions::version_install,
            versions::version_list_local,
            versions::version_remove,
            versions::version_scan_external,
            versions::version_probe_file,
            versions::version_take_over,
            versions::version_import_package,
            proc::project_write_toml,
            proc::project_delete,
            proc::proc_start,
            proc::proc_stop,
            proc::proc_info,
            proc::proc_logs,
            proc::project_read_log,
            proc::project_clear_log,
            proc::project_log_text,
            proc::frpc_status,
            tools::tcp_probe,
            tools::tls_probe,
            tools::find_external_frpc,
            tools::dns_resolve,
            tools::port_check,
            tools::frps_proxy_stats,
            tools::backup_save,
            tools::backup_list,
            tools::backup_read,
            tools::toml_validate,
            tools::project_dir_path,
            tools::paths_info,
            tools::scan_local_toml,
            tools::scan_toml_dir,
            svc::platform_info,
            svc::service_install,
            svc::service_uninstall,
            svc::service_control,
            svc::service_restart,
            svc::service_query,
            svc::service_state
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|handle, event| {
        if let tauri::RunEvent::Exit = event {
            let procs = handle.state::<proc::Procs>();
            proc::stop_all(&handle, &procs);
        }
    });
}

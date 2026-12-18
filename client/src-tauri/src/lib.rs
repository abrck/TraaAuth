#[cfg(desktop)]
mod remote;
#[cfg(desktop)]
mod runtime;
#[cfg(desktop)]
mod sources;

#[cfg(desktop)]
use tauri::{AppHandle, Manager};

#[cfg(desktop)]
#[tauri::command]
fn open_manual(app: AppHandle) -> bool {
    let Ok(dir) = app.path().resource_dir() else {
        return false;
    };
    let manual = dir.join("help.html");
    manual.is_file()
        && std::process::Command::new(if cfg!(target_os = "macos") {
            "open"
        } else if cfg!(target_os = "linux") {
            "xdg-open"
        } else {
            "explorer.exe"
        })
            .arg(manual)
            .spawn()
            .is_ok()
}

#[cfg(desktop)]
pub fn run() {
    let commands: fn(tauri::ipc::Invoke<tauri::Wry>) -> bool = tauri::generate_handler![
        remote::host_fingerprint,
        remote::connected_targets,
        remote::open_server,
        remote::server_resource,
        remote::database_schema,
        remote::server_logs,
        remote::disconnect_server,
        remote::create_software,
        remote::open_software,
        open_manual,
        sources::load_sources,
        sources::load_assets,
        sources::import_resource,
        sources::create_source,
        sources::move_source,
        sources::delete_source,
        sources::save_source,
        runtime::call_lua
    ];
    tauri::Builder::default()
        .setup(sources::setup)
        .manage(runtime::Runtime::default())
        .manage(remote::Remote::default())
        .register_asynchronous_uri_scheme_protocol("traaremote", remote::serve)
        .invoke_handler(move |invoke| {
            if invoke.message.webview_ref().label() != "main" {
                invoke.resolver.reject("服务器页面不能调用本地命令");
                return true;
            }
            commands(invoke)
        })
        .run(tauri::generate_context!())
        .expect("failed to run TraaAuth");
}

// 移动端直接使用部署的在线工作台，不向远程网页提供桌面命令。
#[cfg(mobile)]
#[tauri::mobile_entry_point]
pub fn run() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("failed to run TraaAuth");
}

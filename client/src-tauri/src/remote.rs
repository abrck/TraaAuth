use http_body_util::{BodyExt, Full, Limited};
use hyper::{body::Bytes, client::conn::http1};
use hyper_util::rt::TokioIo;
use russh::{
    client,
    keys::{self, HashAlg, PrivateKeyWithHashAlg, PublicKeyOrCertificate},
};
use serde::Deserialize;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};
use tauri::{
    AppHandle, Manager, UriSchemeContext, UriSchemeResponder, WebviewUrl, WebviewWindowBuilder,
    WindowEvent, Wry,
    http::{Request, Response},
};
use tokio::time::timeout;

const SOCKET: &str = "/run/traaauth/manager.sock";
const WAIT: Duration = Duration::from_secs(15);
type Session = Arc<client::Handle<HostKey>>;

#[derive(Default)]
pub struct Remote(Mutex<HashMap<String, Session>>);

#[derive(Deserialize)]
pub struct Target {
    id: String,
    name: Option<String>,
    host: String,
    port: u16,
    user: String,
    fingerprint: Option<String>,
}

#[derive(Deserialize)]
#[serde(tag = "method", rename_all = "lowercase")]
pub enum Login {
    Password { password: String },
    Key { key: String, passphrase: String },
}

struct HostKey {
    expected: Option<String>,
    observed: Arc<OnceLock<String>>,
}

impl client::Handler for HostKey {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        key: &PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        let fingerprint = key.public_key().fingerprint(HashAlg::Sha256).to_string();
        let pinned = self.observed.get_or_init(|| fingerprint.clone());
        Ok(*pinned == fingerprint && self.expected.as_ref().is_none_or(|value| value == pinned))
    }
}

async fn handshake(target: &Target) -> Result<(client::Handle<HostKey>, String), String> {
    if target.host.is_empty() || target.port == 0 || target.user.is_empty() {
        return Err("请填写主机、端口和用户名".into());
    }
    let observed = Arc::new(OnceLock::new());
    let handler = HostKey {
        expected: target.fingerprint.clone(),
        observed: observed.clone(),
    };
    let config = client::Config {
        keepalive_interval: Some(Duration::from_secs(30)),
        ..Default::default()
    };
    let connection = client::connect(
        Arc::new(config),
        (target.host.as_str(), target.port),
        handler,
    )
    .await
    .map_err(|_| {
        if observed.get().is_some() {
            "主机指纹不匹配，连接已停止。请核实服务器身份"
        } else {
            "无法建立 SSH 连接，请检查地址和端口"
        }
    })?;
    let fingerprint = observed.get().ok_or("无法读取主机指纹")?.clone();
    Ok((connection, fingerprint))
}

#[tauri::command]
pub async fn host_fingerprint(target: Target) -> Result<String, String> {
    let (_, fingerprint) = timeout(WAIT, handshake(&target))
        .await
        .map_err(|_| "SSH 连接超时")??;
    Ok(fingerprint)
}

async fn authenticate(target: &Target, login: Login) -> Result<Session, String> {
    if target.fingerprint.is_none() {
        return Err("请先核对主机指纹".into());
    }
    let (mut connection, _) = handshake(target).await?;
    let result = match login {
        Login::Password { password } => {
            connection
                .authenticate_password(&target.user, password)
                .await
        }
        Login::Key { key, passphrase } => {
            let passphrase = (!passphrase.is_empty()).then_some(passphrase.as_str());
            let private =
                keys::decode_secret_key(&key, passphrase).map_err(|_| "私钥格式或口令错误")?;
            let hash = connection
                .best_supported_rsa_hash()
                .await
                .map_err(|_| "无法协商签名算法")?
                .flatten();
            connection
                .authenticate_publickey(
                    &target.user,
                    PrivateKeyWithHashAlg::new(Arc::new(private), hash),
                )
                .await
        }
    }
    .map_err(|_| "SSH 身份验证中断")?;
    if !result.success() {
        return Err("登录失败，请检查用户名、认证方式和凭据".into());
    }
    let session = Arc::new(connection);
    let response = forward(&session, Request::new(Vec::new()), None).await?;
    if !response.status().is_success() || !response.headers().contains_key("x-traaauth-ui") {
        return Err("未找到 TraaAuth 服务端页面，请检查服务端前端构建".into());
    }
    Ok(session)
}

fn valid_id(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, c)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                c == b'-'
            } else {
                c.is_ascii_hexdigit()
            }
        })
}

fn session_for(app: &AppHandle, id: &str) -> Result<Session, String> {
    app.state::<Remote>()
        .0
        .lock()
        .unwrap()
        .get(id)
        .filter(|session| !session.is_closed())
        .cloned()
        .ok_or_else(|| "请重新连接服务器".into())
}

async fn manage(
    session: &Session,
    message: serde_json::Value,
    scope: Option<&str>,
) -> Result<serde_json::Value, String> {
    let body = message.to_string().into_bytes();
    if body.len() > 512 * 1024 {
        return Err("请求超过 512 KiB，保存时包含原文、新内容和请求格式".into());
    }
    let request = Request::builder()
        .method("POST")
        .uri("/api/manage")
        .body(body)
        .map_err(|_| "请求格式无效")?;
    let response = timeout(WAIT, forward(session, request, scope))
        .await
        .map_err(|_| "服务器响应超时")??;
    let mut reply: serde_json::Value =
        serde_json::from_slice(response.body()).map_err(|_| "无法读取服务器响应")?;
    if scope == Some("maintenance")
        && response.status().as_u16() == 404
        && reply["error"] == "软件不存在或已删除"
    {
        return Err("请先更新服务端以支持服务器资源".into());
    }
    if !response.status().is_success() {
        return Err(reply["error"].as_str().unwrap_or("管理请求失败").into());
    }
    if reply["protocol"] != "traaauth/1" {
        return Err("服务端版本不兼容".into());
    }
    Ok(reply["data"].take())
}

#[tauri::command]
pub fn connected_targets(app: AppHandle) -> Vec<String> {
    app.state::<Remote>()
        .0
        .lock()
        .unwrap()
        .iter()
        .filter(|(id, session)| valid_id(id) && !session.is_closed())
        .map(|(id, _)| id.clone())
        .collect()
}

#[tauri::command]
pub fn disconnect_server(app: AppHandle, id: String) -> Result<(), String> {
    let state = app.state::<Remote>();
    let mut sessions = state.0.lock().unwrap();
    let prefix = format!("software-{id}-");
    if sessions.keys().any(|key| key.starts_with(&prefix)) {
        return Err("请先关闭该服务器的软件窗口".into());
    }
    sessions.remove(&id);
    Ok(())
}

#[tauri::command]
pub async fn open_server(
    app: AppHandle,
    target: Target,
    login: Option<Login>,
) -> Result<serde_json::Value, String> {
    if !valid_id(&target.id) {
        return Err("目标标识无效".into());
    }
    let session = match session_for(&app, &target.id) {
        Ok(session) => session,
        Err(_) => {
            let login = login.ok_or("请重新输入登录凭据")?;
            timeout(WAIT, authenticate(&target, login))
                .await
                .map_err(|_| "连接服务器超时")??
        }
    };
    let list = manage(&session, serde_json::json!({"op":"list"}), None).await?;
    app.state::<Remote>()
        .0
        .lock()
        .unwrap()
        .insert(target.id, session);
    Ok(list["apps"].clone())
}

#[tauri::command]
pub async fn database_schema(app: AppHandle, id: String) -> Result<serde_json::Value, String> {
    if !valid_id(&id) {
        return Err("目标标识无效".into());
    }
    let session = session_for(&app, &id)?;
    manage(&session, serde_json::json!({"op":"database_schema"}), None)
        .await
        .map_err(|reason| match reason.as_str() {
            "缺少软件 ID" => "该服务器尚不支持数据库结构，请管理员更新服务端核心并重新部署".into(),
            _ => reason,
        })
}

#[tauri::command]
pub async fn server_logs(
    app: AppHandle,
    id: String,
    started: u64,
    after: u64,
) -> Result<serde_json::Value, String> {
    if !valid_id(&id) {
        return Err("目标标识无效".into());
    }
    let session = session_for(&app, &id)?;
    let request = serde_json::json!({"op":"server_logs", "started":started, "after":after});
    manage(&session, request, None).await.map_err(|reason| {
        match reason.as_str() {
            "缺少软件 ID" => "当前核心不支持服务器日志，请管理员更新并重新部署",
            "请从服务器工作台查看日志" => "没有服务器日志读取权限",
            _ => "读取失败，请检查服务状态和管理连接",
        }
        .into()
    })
}

#[tauri::command]
pub async fn server_resource(
    app: AppHandle,
    id: String,
    request: serde_json::Value,
) -> Result<serde_json::Value, String> {
    if !valid_id(&id) {
        return Err("目标标识无效".into());
    }
    let op = request["op"].as_str().unwrap_or_default();
    if !matches!(
        op,
        "workspace"
            | "read_resource"
            | "save_source"
            | "create_source"
            | "move_source"
            | "delete_source"
    ) {
        return Err("不支持的服务器资源操作".into());
    }
    let session = session_for(&app, &id)?;
    let listing = op == "workspace";
    let result = manage(&session, request, Some("maintenance")).await?;
    if listing && result["maintenance"] != true {
        return Err("请先更新服务端以支持服务器资源".into());
    }
    Ok(result)
}

#[tauri::command]
pub async fn create_software(
    app: AppHandle,
    id: String,
    name: String,
    settings: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let session = session_for(&app, &id)?;
    manage(
        &session,
        serde_json::json!({"op":"create", "name":name, "settings":settings}),
        None,
    )
    .await
}

#[tauri::command]
pub async fn open_software(app: AppHandle, target: Target, software: String) -> Result<(), String> {
    if !valid_id(&target.id) || !valid_id(&software) {
        return Err("软件标识无效".into());
    }
    let label = format!("software-{}-{software}", target.id);
    if let Some(window) = app.get_webview_window(&label) {
        let _ = window.unminimize();
        return window.set_focus().map_err(|e| e.to_string());
    }
    let session = session_for(&app, &target.id)?;
    let listing = manage(&session, serde_json::json!({"op":"list"}), Some(&software)).await?;
    if listing["software"] != software || listing["apps"][0]["id"] != software {
        return Err("请先更新服务器以支持独立软件窗口".into());
    }
    let name = listing["apps"][0]["name"].as_str().ok_or("软件不存在")?;
    let state = app.state::<Remote>();
    state.0.lock().unwrap().insert(label.clone(), session);
    // 软件使用不同的浏览器源。作用域由窗口标签绑定，页面不能自行切换。
    let host = format!("{}.{}.localhost", software, target.id);
    let mapped_host = format!("traaremote.{host}");
    let url = WebviewUrl::CustomProtocol(format!("traaremote://{host}/").parse().unwrap());
    let address = format!("{}@{}:{}", target.user, target.host, target.port);
    let server = match target.name.as_deref().map(str::trim) {
        Some(alias) if !alias.is_empty() => format!("{alias} · {address}"),
        _ => address,
    };
    let title = format!("{name} · {server} · TraaAuth");
    let display = format!("{}:{}", target.host, target.port);
    let window = WebviewWindowBuilder::new(&app, &label, url)
        .title(&title)
        .initialization_script(format!("{}({})", include_str!("titlebar.js"), serde_json::json!(display)))
        .on_document_title_changed(move |view, page| {
            // 旧项目未必带窗口按钮，只有页面挂载了完整标题栏才收起系统外框。
            let target = view.clone();
            let _ = view.eval_with_callback(
                "!!document.querySelector('header[data-window-bar] [data-window-action=close]')",
                move |ready| { let _ = target.set_decorations(ready != "true"); },
            );
            let _ = view.set_title(&if page.starts_with('●') { format!("● {title}") } else { title.clone() });
        })
        .inner_size(1100.0, 720.0)
        .min_inner_size(480.0, 320.0)
        // Windows 上由 WebView2 把标签拖放交给工作台，与主窗口一致。
        .disable_drag_drop_handler()
        .incognito(true)
        .on_navigation(move |url| match url.scheme() {
            "traaremote" => url.host_str() == Some(&host),
            "http" | "https" => url.host_str() == Some(&mapped_host) && url.port().is_none(),
            _ => false,
        })
        .build()
        .map_err(|err| {
            state.0.lock().unwrap().remove(&label);
            format!("无法打开软件窗口：{err}")
        })?;
    window.on_window_event(move |event| match event {
        WindowEvent::Resized(_) => {
            if let Some(view) = app.get_webview_window(&label) {
                let maximized = view.is_maximized().unwrap_or(false);
                let _ = view.eval(format!("document.documentElement?.toggleAttribute('data-maximized', {maximized}); window.dispatchEvent(new Event('traa-frame-resized'))"));
            }
        }
        WindowEvent::CloseRequested { api, .. } => {
            // 原生关闭不会触发 WebView 的 beforeunload。沿用工作台已有的草稿保护。
            let Some(view) = app.get_webview_window(&label) else { return };
            let closing = view.clone();
            let check = "window.dispatchEvent(new Event('beforeunload', { cancelable: true })) || window.confirm('放弃未保存的更改并关闭软件窗口？')";
            if view.eval_with_callback(check, move |allowed| {
                if allowed == "true" {
                    let _ = closing.destroy();
                }
            }).is_ok() {
                api.prevent_close();
            }
        }
        WindowEvent::Destroyed => {
            app.state::<Remote>().0.lock().unwrap().remove(&label);
        }
        _ => {}
    });
    Ok(())
}

// 每个窗口只能经自己的 SSH 会话访问固定的服务套接字。
async fn forward(
    session: &Session,
    req: Request<Vec<u8>>,
    scope: Option<&str>,
) -> Result<Response<Vec<u8>>, String> {
    let channel = session
        .channel_open_direct_streamlocal(SOCKET)
        .await
        .map_err(|_| "无法打开 TraaAuth 套接字，请检查服务状态、账户权限和 SSH 转发设置")?;
    let (mut sender, connection) = http1::handshake(TokioIo::new(channel.into_stream()))
        .await
        .map_err(|_| "服务端 HTTP 连接失败")?;
    tauri::async_runtime::spawn(async move {
        let _ = connection.await;
    });
    let mut builder = Request::builder();
    if let Some(id) = scope {
        builder = builder.header("x-traaauth-software", id);
    }
    let request = builder
        .method(req.method())
        .uri(req.uri().path())
        .header("host", "localhost")
        .header("content-type", "application/json")
        .header("connection", "close")
        .body(Full::new(Bytes::from(req.into_body())))
        .map_err(|_| "请求格式无效")?;
    let response = sender
        .send_request(request)
        .await
        .map_err(|_| "服务器未返回页面")?;
    let (mut parts, body) = response.into_parts();
    let bytes = Limited::new(body, 16 * 1024 * 1024)
        .collect()
        .await
        .map_err(|_| "服务器响应过大或不完整")?;
    for header in [
        "connection",
        "transfer-encoding",
        "content-length",
        "set-cookie",
        "location",
    ] {
        parts.headers.remove(header);
    }
    Ok(Response::from_parts(parts, bytes.to_bytes().to_vec()))
}

pub fn serve(
    context: UriSchemeContext<'_, Wry>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let label = context.webview_label();
    let scope = label
        .strip_prefix("software-")
        .and_then(|rest| rest.get(37..))
        .filter(|id| valid_id(id))
        .map(str::to_string);
    // 通知本身不携带动作和目标。由宿主取出本窗口的单次手势，关闭仍走草稿保护。
    if scope.is_some() && request.method() == "POST" && request.uri().path() == "/_window-gesture" {
        if let Some(view) = context.app_handle().get_webview_window(label) {
            let target = view.clone();
            let _ = view.eval_with_callback("window.traaFrame.take()", move |value| {
                let _ = match value.as_str() {
                    r#""minimize""# => target.minimize(),
                    r#""maximize""# if target.is_maximized().unwrap_or(false) => target.unmaximize(),
                    r#""maximize""# => target.maximize(),
                    r#""close""# => target.close(),
                    r#""drag""# => target.start_dragging(),
                    _ => return,
                };
            });
        }
        responder.respond(Response::builder().status(204).body(Vec::new()).unwrap());
        return;
    }
    let session = context
        .app_handle()
        .state::<Remote>()
        .0
        .lock()
        .unwrap()
        .get(context.webview_label())
        .cloned();
    tauri::async_runtime::spawn(async move {
        let response = match (session, scope) {
            (Some(session), Some(id)) => timeout(WAIT, forward(&session, request, Some(&id)))
                .await
                .ok()
                .and_then(Result::ok),
            _ => None,
        };
        responder.respond(response.unwrap_or_else(|| {
            Response::builder()
                .status(503)
                .header("content-type", "text/plain; charset=utf-8")
                .body(
                    "服务器连接已中断，请关闭此窗口并重新连接"
                        .as_bytes()
                        .to_vec(),
                )
                .unwrap()
        }));
    });
}

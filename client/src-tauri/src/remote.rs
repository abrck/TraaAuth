use http_body_util::{BodyExt, Full, Limited};
use hyper::{body::Bytes, client::conn::http1};
use hyper_util::rt::TokioIo;
use rustls::pki_types::ServerName;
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
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio::time::timeout;
use tokio_rustls::TlsConnector;

const WAIT: Duration = Duration::from_secs(15);

#[derive(Default)]
pub struct Remote(Mutex<HashMap<String, Session>>);

#[derive(Clone, Deserialize)]
pub struct Target {
    id: String,
    name: Option<String>,
    host: String,
    port: u16,
}

#[derive(Deserialize)]
pub struct Login {
    token: String,
}

// 每次请求独立建连，会话只保存目标与令牌，断开即从表里移除。
#[derive(Clone)]
struct Session {
    target: Target,
    token: String,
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
        .cloned()
        .ok_or_else(|| "请重新连接服务器".into())
}

// 按解析后的地址判断回环，主机名一律走 TLS，避免以 "127." 开头的域名被误判。
fn is_loopback(host: &str) -> bool {
    match host.parse::<std::net::IpAddr>() {
        Ok(ip) => ip.is_loopback(),
        Err(_) => host.eq_ignore_ascii_case("localhost"),
    }
}

fn connector() -> Result<&'static TlsConnector, String> {
    static CONNECTOR: OnceLock<Result<TlsConnector, String>> = OnceLock::new();
    match CONNECTOR.get_or_init(|| {
        let mut roots = rustls::RootCertStore::empty();
        let loaded = rustls_native_certs::load_native_certs();
        for cert in loaded.certs {
            let _ = roots.add(cert);
        }
        let config = rustls::ClientConfig::builder_with_provider(Arc::new(
            rustls::crypto::aws_lc_rs::default_provider(),
        ))
        .with_safe_default_protocol_versions()
        .map_err(|_| "TLS 配置无效".to_string())?
        .with_root_certificates(roots)
        .with_no_client_auth();
        Ok(TlsConnector::from(Arc::new(config)))
    }) {
        Ok(connector) => Ok(connector),
        Err(reason) => Err(reason.clone()),
    }
}

// 本机回环直连明文接口，远程地址必须经 TLS 代理。
async fn forward(
    session: &Session,
    req: Request<Vec<u8>>,
    scope: Option<&str>,
) -> Result<Response<Vec<u8>>, String> {
    let stream = TcpStream::connect((session.target.host.as_str(), session.target.port))
        .await
        .map_err(|_| "无法连接服务器，请检查地址和端口")?;
    if is_loopback(&session.target.host) {
        return http(session, stream, req, scope).await;
    }
    let name = ServerName::try_from(session.target.host.clone()).map_err(|_| "服务器地址无效")?;
    let tls = connector()?.connect(name, stream).await.map_err(|_| {
        "TLS 证书验证失败，请确认管理地址使用受信任的证书（远程管理需经 HTTPS 代理）"
    })?;
    http(session, tls, req, scope).await
}

async fn http<I>(
    session: &Session,
    io: I,
    req: Request<Vec<u8>>,
    scope: Option<&str>,
) -> Result<Response<Vec<u8>>, String>
where
    I: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let (mut sender, connection) = http1::handshake(TokioIo::new(io))
        .await
        .map_err(|_| "服务器未响应 HTTP 连接")?;
    tauri::async_runtime::spawn(async move {
        let _ = connection.await;
    });
    let mut builder = Request::builder()
        .header("host", &session.target.host)
        .header("authorization", format!("Bearer {}", session.token));
    if let Some(id) = scope {
        builder = builder.header("x-traaauth-software", id);
    }
    let request = builder
        .method(req.method())
        .uri(req.uri().path_and_query().map(|path| path.as_str()).unwrap_or(req.uri().path()))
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
    if !response.status().is_success() {
        return Err(reply["error"].as_str().unwrap_or("管理请求失败").into());
    }
    if reply["protocol"] != "traaauth/1" {
        return Err("服务端版本不兼容".into());
    }
    Ok(reply["data"].take())
}

// 令牌失效时丢弃会话，任何命令失败后界面重新询问凭据。
async fn manage_for(
    app: &AppHandle,
    id: &str,
    message: serde_json::Value,
    scope: Option<&str>,
) -> Result<serde_json::Value, String> {
    let session = session_for(app, id)?;
    match manage(&session, message, scope).await {
        Err(reason) if reason == "管理令牌无效" => {
            app.state::<Remote>().0.lock().unwrap().remove(id);
            Err(reason)
        }
        result => result,
    }
}

#[tauri::command]
pub fn connected_targets(app: AppHandle) -> Vec<String> {
    app.state::<Remote>()
        .0
        .lock()
        .unwrap()
        .iter()
        .filter(|(id, _)| valid_id(id))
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
            let token = login.ok_or("请重新输入管理令牌")?.token;
            Session { target, token }
        }
    };
    let id = session.target.id.clone();
    let list = match manage(&session, serde_json::json!({"op":"list"}), None).await {
        Ok(list) => list,
        Err(reason) => {
            // 令牌失效时丢弃会话，让界面重新询问凭据。
            if reason == "管理令牌无效" {
                app.state::<Remote>().0.lock().unwrap().remove(&id);
            }
            return Err(reason);
        }
    };
    app.state::<Remote>()
        .0
        .lock()
        .unwrap()
        .insert(id, session);
    Ok(list["apps"].clone())
}

#[tauri::command]
pub async fn database_schema(app: AppHandle, id: String) -> Result<serde_json::Value, String> {
    if !valid_id(&id) {
        return Err("目标标识无效".into());
    }
    manage_for(&app, &id, serde_json::json!({"op":"database_schema"}), None)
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
    let request = serde_json::json!({"op":"server_logs", "started":started, "after":after});
    manage_for(&app, &id, request, None).await.map_err(|reason| {
        match reason.as_str() {
            "缺少软件 ID" => "当前核心不支持服务器日志，请管理员更新并重新部署",
            "请从服务器工作台查看日志" => "没有服务器日志读取权限",
            "管理令牌无效" => "管理令牌无效，请重新连接服务器",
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
    let listing = op == "workspace";
    let result = manage_for(&app, &id, request, Some("maintenance")).await?;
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
    manage_for(
        &app,
        &id,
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
    let listing =
        manage_for(&app, &target.id, serde_json::json!({"op":"list"}), Some(&software)).await?;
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
    let address = if target.host.contains(':') {
        format!("[{}]:{}", target.host, target.port)
    } else {
        format!("{}:{}", target.host, target.port)
    };
    let server = match target.name.as_deref().map(str::trim) {
        Some(alias) if !alias.is_empty() => format!("{alias} · {address}"),
        _ => address.clone(),
    };
    let title = format!("{name} · {server} · TraaAuth");
    let display = address;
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

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    const ID: &str = "00000000-0000-0000-0000-000000000001";
    const SOFTWARE: &str = "00000000-0000-0000-0000-000000000002";

    async fn serve_once(reply: &'static str) -> (Session, tokio::task::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let captured = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 4096];
            let n = socket.read(&mut buf).await.unwrap();
            socket.write_all(reply.as_bytes()).await.unwrap();
            String::from_utf8_lossy(&buf[..n]).into_owned()
        });
        let session = Session {
            target: Target { id: ID.into(), name: None, host: "127.0.0.1".into(), port },
            token: "test-token".into(),
        };
        (session, captured)
    }

    #[tokio::test]
    async fn loopback_classification_follows_resolved_address() {
        for host in ["127.0.0.1", "127.8.9.10", "localhost", "::1"] {
            assert!(is_loopback(host), "{host}");
        }
        for host in ["127.0.0.1.example.com", "example.com", "192.168.1.1", "10.0.0.1"] {
            assert!(!is_loopback(host), "{host}");
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn loopback_request_carries_token_and_scope() {
        let body = "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 44\r\nconnection: close\r\n\r\n{\"protocol\":\"traaauth/1\",\"data\":{\"apps\":[]}}";
        let (session, received) = serve_once(body).await;
        let request = Request::builder().method("POST").uri("/api/manage").body(Vec::new()).unwrap();
        let response = tokio::time::timeout(
            Duration::from_secs(5),
            forward(&session, request, Some(SOFTWARE)),
        )
        .await
        .expect("forward 超时")
        .unwrap();
        assert_eq!(response.status().as_u16(), 200);
        let received = received.await.unwrap();
        assert!(received.starts_with("POST /api/manage HTTP/1.1"));
        assert!(received.contains("authorization: Bearer test-token"));
        assert!(received.contains(&format!("x-traaauth-software: {SOFTWARE}")));
        assert!(received.contains("content-type: application/json"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn manage_surfaces_server_error_message() {
        let body = "HTTP/1.1 401 Unauthorized\r\ncontent-type: application/json\r\ncontent-length: 30\r\nconnection: close\r\n\r\n{\"error\":\"管理令牌无效\"}";
        let (session, _) = serve_once(body).await;
        let error = tokio::time::timeout(
            Duration::from_secs(5),
            manage(&session, serde_json::json!({"op":"list"}), None),
        )
        .await
        .expect("manage 超时")
        .unwrap_err();
        assert_eq!(error, "管理令牌无效");
    }
}

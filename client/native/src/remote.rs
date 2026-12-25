use http::{HeaderValue, Request, Uri, header};
use http_body_util::{BodyExt, Full, Limited};
use hyper::{body::Bytes, client::conn::http1};
use hyper_util::rt::TokioIo;
use rustls::{ClientConfig, RootCertStore, pki_types::ServerName};
use serde_json::Value;
use std::{
    net::IpAddr,
    sync::{Arc, OnceLock},
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncWrite},
    net::TcpStream,
    runtime::Builder,
    time::timeout,
};
use tokio_rustls::TlsConnector;

#[derive(Clone)]
pub struct Remote {
    endpoint: Uri,
    auth: HeaderValue,
}

fn tls_config() -> Result<Arc<ClientConfig>, String> {
    static CONFIG: OnceLock<Result<Arc<ClientConfig>, String>> = OnceLock::new();
    CONFIG
        .get_or_init(|| {
            let mut roots = RootCertStore::empty();
            roots.add_parsable_certificates(rustls_native_certs::load_native_certs().certs);
            if roots.is_empty() {
                return Err("系统中没有可用的受信任证书".into());
            }
            ClientConfig::builder_with_provider(Arc::new(
                rustls::crypto::aws_lc_rs::default_provider(),
            ))
            .with_safe_default_protocol_versions()
            .map(|builder| Arc::new(builder.with_root_certificates(roots).with_no_client_auth()))
            .map_err(|e| e.to_string())
        })
        .clone()
}

impl Remote {
    pub(super) fn local_management_port(&self) -> Option<u16> {
        (self.endpoint.scheme_str() == Some("http")).then(|| self.endpoint.port_u16().unwrap_or(80))
    }

    pub fn new(url: &str, token: &str) -> Result<Self, String> {
        let url = url.trim().trim_end_matches('/');
        if url.is_empty() {
            return Err("请填写 SSH 转发地址、本机地址或 HTTPS 管理地址".into());
        }
        let url = if url.contains("://") {
            url.to_owned()
        } else {
            let host = url.split(':').next().unwrap_or_default();
            let local = host.eq_ignore_ascii_case("localhost")
                || url.starts_with("[::1]")
                || host.parse::<IpAddr>().is_ok_and(|v| v.is_loopback());
            format!("{}://{url}", if local { "http" } else { "https" })
        };
        let endpoint: Uri = url.parse().map_err(|_| "服务器地址无效")?;
        let authority = endpoint.authority().ok_or("缺少主机名")?;
        let host = authority.host().trim_matches(['[', ']']);
        if authority
            .as_str()
            .strip_prefix(authority.host())
            .is_some_and(|suffix| {
                suffix.starts_with(':') && endpoint.port_u16().is_none_or(|port| port == 0)
            })
        {
            return Err("管理端口应为 1 到 65535 之间的数字".into());
        }
        if authority.as_str().contains('@')
            || host.is_empty()
            || endpoint.query().is_some()
            || !matches!(endpoint.path(), "/" | "/api/manage")
        {
            return Err("请填写服务器地址和端口，不要携带凭据或其他路径".into());
        }
        match endpoint.scheme_str() {
            Some("https") => (),
            Some("http")
                if host.eq_ignore_ascii_case("localhost")
                    || host.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback()) => {}
            _ => return Err("远程管理必须使用 HTTPS".into()),
        }
        if token.is_empty() {
            return Err("请填写安装时生成的管理令牌".into());
        }
        if !token.bytes().all(|b| b.is_ascii_graphic()) {
            return Err("请填写有效的管理令牌".into());
        }
        let mut auth =
            HeaderValue::from_str(&format!("Bearer {token}")).map_err(|_| "管理令牌无效")?;
        auth.set_sensitive(true);
        Ok(Self { endpoint, auth })
    }

    /// 仅在线程池的阻塞任务中调用。每次只发送一次，连接中断不重放写操作。
    pub fn call(&self, action: &str, args: Value) -> Result<Value, String> {
        self.request(action, args, false)
    }

    pub fn maintenance(&self, action: &str, args: Value) -> Result<Value, String> {
        if !matches!(
            action,
            "workspace"
                | "read_resource"
                | "create_source"
                | "save_source"
                | "move_source"
                | "delete_source"
        ) || args.get("id").is_some()
        {
            return Err("此操作不属于服务器资源维护".into());
        }
        self.request(action, args, true)
    }

    fn request(&self, action: &str, mut args: Value, maintenance: bool) -> Result<Value, String> {
        let obj = args.as_object_mut().ok_or("管理参数应为对象")?;
        obj.insert("op".into(), Value::from(action));
        let mut req = Request::post("/api/manage")
            .header(
                header::HOST,
                self.endpoint.authority().ok_or("服务器地址无效")?.as_str(),
            )
            .header(header::AUTHORIZATION, self.auth.clone())
            .header(header::CONTENT_TYPE, "application/json");
        if maintenance {
            req = req.header("x-traaauth-software", "maintenance");
        } else if let Some(id) = obj.get("id") {
            let id = id
                .as_str()
                .filter(|id| !id.is_empty() && *id != "maintenance")
                .ok_or("软件 ID 无效")?;
            req = req.header("x-traaauth-software", id);
        }
        let bytes = serde_json::to_vec(&args).map_err(|e| e.to_string())?;
        if bytes.len() > 512 * 1024 {
            return Err("管理请求超过 512 KiB，请缩减文件或分批提交".into());
        }
        let req = req
            .body(Full::new(Bytes::from(bytes)))
            .map_err(|_| "管理请求格式无效")?;
        let rt = Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|e| e.to_string())?;
        let action = if action == "list" {
            "读取软件列表"
        } else {
            action
        };
        rt.block_on(async {
            timeout(Duration::from_secs(20), self.send(req))
                .await
                .map_err(|_| format!("{action} 请求超时，请刷新确认操作结果"))?
                .map_err(|e| format!("{action} 失败，{e}"))
        })
    }

    async fn send(&self, req: Request<Full<Bytes>>) -> Result<Value, String> {
        let secure = self.endpoint.scheme_str() == Some("https");
        let host = self
            .endpoint
            .host()
            .ok_or("缺少主机名")?
            .trim_matches(['[', ']']);
        let port = self
            .endpoint
            .port_u16()
            .unwrap_or(if secure { 443 } else { 80 });
        let address = if host.eq_ignore_ascii_case("localhost") {
            "127.0.0.1"
        } else {
            host
        };
        let stream = TcpStream::connect((address, port)).await.map_err(|e| {
            if address.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback()) {
                format!("无法连接本机端口 {port}。请确认 SSH 转发窗口仍在运行，或检查本机服务。{e}")
            } else {
                format!("无法连接服务器，请核对管理地址和端口。{e}")
            }
        })?;
        if secure {
            let name = ServerName::try_from(host.to_owned()).map_err(|_| "TLS 主机名无效")?;
            let stream = TlsConnector::from(tls_config()?)
                .connect(name, stream)
                .await
                .map_err(|e| format!("HTTPS 握手失败，请检查管理域名和证书。{e}"))?;
            exchange(stream, req).await
        } else {
            exchange(stream, req).await
        }
    }
}

async fn exchange<T: AsyncRead + AsyncWrite + Unpin + Send + 'static>(
    stream: T,
    req: Request<Full<Bytes>>,
) -> Result<Value, String> {
    let (mut sender, conn) = http1::handshake(TokioIo::new(stream))
        .await
        .map_err(|e| e.to_string())?;
    tokio::spawn(conn);
    let response = sender.send_request(req).await.map_err(|e| e.to_string())?;
    let status = response.status();
    if status == http::StatusCode::UNAUTHORIZED {
        return Err("管理令牌被拒绝，请核对当前服务器的管理令牌（HTTP 401）".into());
    }
    let body = Limited::new(response.into_body(), 32 * 1024 * 1024)
        .collect()
        .await
        .map_err(|e| format!("无法读取管理响应，{e}"))?
        .to_bytes();
    let doc: Value =
        serde_json::from_slice(&body).map_err(|_| format!("HTTP {status}，管理响应不是 JSON"))?;
    if !status.is_success() {
        return Err(format!(
            "HTTP {status}，{}",
            doc["error"].as_str().unwrap_or("服务器拒绝了操作")
        ));
    }
    decode(doc)
}

fn decode(mut doc: Value) -> Result<Value, String> {
    if doc["protocol"] != "traaauth/1" {
        return Err("管理协议版本不匹配".into());
    }
    doc.as_object_mut()
        .and_then(|m| m.remove("data"))
        .ok_or_else(|| "管理响应缺少 data".into())
}

#[cfg(test)]
pub fn verify_live() -> (Remote, String, Value, Value) {
    use crate::workspace::Workspace;
    use serde_json::json;

    let port: u16 = std::env::var("TRAAUTH_TEST_PORT")
        .expect("请用 tests/live.sh 启动")
        .parse()
        .expect("测试端口无效");
    let token = std::env::var("TRAAUTH_TEST_TOKEN").expect("缺少临时管理令牌");
    let url = format!("http://127.0.0.1:{port}");
    let api = Remote::new(&url, &token).expect("构建管理连接");
    let list = api.call("list", json!({})).expect("管理接口不可用");
    assert!(
        list["apps"].as_array().is_some_and(Vec::is_empty),
        "联调只允许使用临时空库"
    );
    let denied = Remote::new(&url, "invalid").expect("测试连接");
    let reason = denied.call("list", json!({})).expect_err("应拒绝错误令牌");
    assert!(reason.contains("管理令牌被拒绝") && !reason.contains("invalid"));
    let a = api
        .call("create", json!({"name":"临时软件一"}))
        .expect("创建软件一");
    let b = api
        .call("create", json!({"name":"临时软件二"}))
        .expect("创建软件二");
    let first = a["id"].as_str().expect("软件一缺少 ID");
    let second = b["id"].as_str().expect("软件二缺少 ID");
    let files = Workspace::Cloud(api.clone(), first.to_owned());
    crate::workspace::verify_transfers(&files).expect("验证空目录、分块与覆盖冲突");
    let (entries, pages) = files.snapshot().expect("读取软件工作区");
    assert!(entries.iter().any(|p| p == "backend/main.lua"));
    let entry = "frontend/native/App.json";
    let text = files.read(entry).expect("读取界面入口");
    assert_eq!(pages.get(entry), Some(&text));
    let path = files.create("", "notes", true).expect("创建目录");
    let note = files.create(&path, "note.txt", false).expect("创建文本");
    files.save(&note, "", "first").expect("保存文本");
    assert!(files.save(&note, "", "stale").is_err());
    assert_eq!(files.read(&note).expect("重新读取"), "first");
    assert!(
        api.call(
            "read_resource",
            json!({"id": second,"path": format!("/resources/{first}/{note}")})
        )
        .is_err()
    );
    let other = Workspace::Cloud(api.clone(), second.to_owned());
    assert!(!other.entries().expect("读取软件二").contains(&note));
    files
        .change(&note, Some("renamed.txt"))
        .expect("云端重命名");
    assert_eq!(
        files.read("notes/renamed.txt").expect("改名后读取"),
        "first"
    );
    files
        .change("notes/renamed.txt", None)
        .expect("删除云端文件");
    files.change(&path, None).expect("删除云端目录");
    assert!(!files.entries().expect("验证删除").contains(&path));
    let maintenance = Workspace::Maintenance(api.clone());
    let entries = maintenance.entries().expect("读取独立维护范围");
    assert!(entries.iter().any(|p| p == "native/App.json"));
    assert!(!entries.iter().any(|p| p.starts_with("resources/")));
    println!("资源空目录、分块导入导出、移动、冲突和维护范围通过");
    (api, url, a, b)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn remote_management_is_secure() {
        for url in [
            "http://192.0.2.1",
            "http://localhost.example",
            "https://user@example.org",
            "https://example.org/?key=x",
            "",
            "127.0.0.1:0",
            "127.0.0.1:65536",
            "https://example.org:abc",
        ] {
            assert!(Remote::new(url, "test").is_err());
        }
        let tunnel = Remote::new("127.0.0.1:18080", "test").expect("SSH 转发");
        assert_eq!(tunnel.endpoint.scheme_str(), Some("http"));
        assert_eq!(tunnel.local_management_port(), Some(18080));
        assert!(tunnel.auth.is_sensitive());
        assert!(Remote::new("127.0.0.1:18080", "").is_err());
        assert!(Remote::new("http://[::1]:8080", "test").is_ok());
        assert!(Remote::new("127.0.0.1:8080", "test").is_ok());
        assert!(Remote::new("https://example.org", "test").is_ok());
    }

    #[test]
    fn validates_envelope_preserving_false() {
        assert!(decode(json!({"protocol":"traaauth/1"})).is_err());
        assert!(decode(json!({"data":false})).is_err());
        assert_eq!(
            decode(json!({"protocol":"traaauth/1","data":false})),
            Ok(Value::Bool(false))
        );
    }
}

use http::{HeaderValue, Request, Uri, header};
use http_body_util::{BodyExt, Full, Limited};
use hyper::{body::Bytes, client::conn::http1};
use hyper_util::rt::TokioIo;
use rustls::{ClientConfig, RootCertStore, pki_types::ServerName};
use serde_json::Value;
use std::{
    net::IpAddr,
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};
use tokio::{net::TcpStream, runtime::Builder, time::timeout};
use tokio_rustls::TlsConnector;

// 同一登录会话共用一个 HTTP/1.1 连接。连接任务挂在共享运行时上，随 Remote 克隆共享。
struct Pool {
    conn: Mutex<Option<http1::SendRequest<Full<Bytes>>>>,
}

impl Pool {
    fn take(&self) -> Option<http1::SendRequest<Full<Bytes>>> {
        let mut slot = self.conn.lock().ok()?;
        let conn = slot.take()?;
        if conn.is_closed() {
            return None;
        }
        Some(conn)
    }

    fn put(&self, conn: http1::SendRequest<Full<Bytes>>) {
        if conn.is_closed() {
            return;
        }
        if let Ok(mut slot) = self.conn.lock()
            && slot.is_none()
        {
            *slot = Some(conn);
        }
    }
}

#[derive(Clone)]
pub struct Remote {
    endpoint: Uri,
    auth: Arc<Mutex<Option<HeaderValue>>>,
    pool: Arc<Pool>,
}

impl PartialEq for Remote {
    fn eq(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.auth, &other.auth)
    }
}
impl Eq for Remote {}

// 全进程共用一个网络运行时；每次管理请求不再新建线程池和 IO 驱动。
fn runtime() -> Result<&'static tokio::runtime::Runtime, String> {
    static RUNTIME: OnceLock<Result<tokio::runtime::Runtime, String>> = OnceLock::new();
    RUNTIME
        .get_or_init(|| {
            Builder::new_multi_thread()
                .worker_threads(1)
                .enable_all()
                .thread_name("traaauth-net")
                .build()
                .map_err(|e| e.to_string())
        })
        .as_ref()
        .map_err(Clone::clone)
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

    fn endpoint(url: &str) -> Result<Uri, String> {
        let url = url.trim().trim_end_matches('/');
        if url.is_empty() {
            return Err("请填写管理地址".into());
        }
        if url.contains('#') {
            return Err("请填写服务器地址和端口，不要携带凭据或其他路径".into());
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
        let endpoint: Uri = url.parse().map_err(|_| {
            if url.is_ascii() {
                "服务器地址无效"
            } else {
                "服务器地址请填写英文域名或 punycode（xn-- 开头）地址"
            }
        })?;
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
            || endpoint.path() != "/"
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
        Ok(endpoint)
    }

    pub fn origin(url: &str) -> Result<String, String> {
        let endpoint = Self::endpoint(url)?;
        let scheme = endpoint.scheme_str().ok_or("缺少协议")?;
        let host = endpoint.host().ok_or("缺少主机名")?.to_ascii_lowercase();
        let mut origin = format!("{scheme}://{host}");
        if let Some(port) = endpoint.port_u16()
            && port != if scheme == "https" { 443 } else { 80 }
        {
            origin.push_str(&format!(":{port}"));
        }
        Ok(origin)
    }

    // 此请求不持有管理凭据，不跟随重定向，也没有可选的请求路径。
    pub fn login(url: &str) -> Result<crate::catalog::Login, String> {
        let endpoint = Self::endpoint(url)?;
        let req = Request::get("/api/login")
            .header(
                header::HOST,
                endpoint.authority().ok_or("缺少管理地址")?.as_str(),
            )
            .body(Full::new(Bytes::new()))
            .map_err(|e| e.to_string())?;
        crate::catalog::login(Self::send(&endpoint, req, "连接", None)?)
    }

    pub fn new(url: &str, token: &str) -> Result<Self, String> {
        let endpoint = Self::endpoint(url)?;
        if token.is_empty() {
            return Err("请填写管理令牌".into());
        }
        if !token.bytes().all(|b| b.is_ascii_graphic()) {
            return Err("请填写有效的管理令牌".into());
        }
        let mut auth =
            HeaderValue::from_str(&format!("Bearer {token}")).map_err(|_| "管理令牌无效")?;
        auth.set_sensitive(true);
        Ok(Self {
            endpoint,
            auth: Arc::new(Mutex::new(Some(auth))),
            pool: Arc::new(Pool {
                conn: Mutex::new(None),
            }),
        })
    }

    pub fn signed_in(&self) -> bool {
        self.auth.lock().is_ok_and(|auth| auth.is_some())
    }

    pub fn revoke(&self) {
        if let Ok(mut auth) = self.auth.lock() {
            auth.take();
        }
    }

    pub fn renew(&self, verified: &Self) -> Result<(), String> {
        if self.endpoint != verified.endpoint {
            return Err("登录目标已改变".into());
        }
        let new = verified.credential()?;
        *self.auth.lock().map_err(|_| "无法更新当前凭据")? = Some(new);
        Ok(())
    }

    fn credential(&self) -> Result<HeaderValue, String> {
        self.auth
            .lock()
            .map_err(|_| "无法读取凭据")?
            .clone()
            .ok_or_else(|| "请重新验证管理令牌".into())
    }

    /// 仅在线程池的阻塞任务中调用。每次只发送一次，连接中断不重放写操作。
    pub fn call(&self, action: &str, args: Value) -> Result<Value, String> {
        self.request(action, args, None)
    }

    pub fn list_apps(&self, id: Option<&Value>) -> Result<Vec<Value>, String> {
        let args = match id {
            Some(id) => serde_json::json!({"id":id}),
            None => serde_json::json!({}),
        };
        parse_apps(self.call("list", args)?, id)
    }

    pub fn maintenance(&self, action: &str, args: Value) -> Result<Value, String> {
        if !matches!(
            action,
            "runtime_config"
                | "read_resource"
                | "create_source"
                | "save_source"
                | "move_source"
                | "delete_source"
        ) || args.get("id").is_some()
        {
            return Err("此操作不属于服务器资源维护".into());
        }
        self.request(action, args, Some("maintenance"))
    }

    pub fn workbench(&self, action: &str, args: Value) -> Result<Value, String> {
        if args.get("id").is_some() {
            return Err("主工作台不接受软件 ID".into());
        }
        self.request(action, args, Some("workbench"))
    }

    fn request(
        &self,
        action: &str,
        mut args: Value,
        scope: Option<&'static str>,
    ) -> Result<Value, String> {
        let obj = args.as_object_mut().ok_or("管理参数应为对象")?;
        obj.insert("op".into(), Value::from(action));
        let credential = self.credential()?;
        let mut req = Request::post("/api/manage")
            .header(
                header::HOST,
                self.endpoint.authority().ok_or("服务器地址无效")?.as_str(),
            )
            .header(header::AUTHORIZATION, credential.clone())
            .header(header::CONTENT_TYPE, "application/json");
        if let Some(scope) = scope {
            req = req.header("x-traaauth-software", scope);
        } else if let Some(id) = obj.get("id") {
            let id = id
                .as_str()
                .filter(|id| !id.is_empty() && !matches!(*id, "maintenance" | "workbench"))
                .ok_or("软件 ID 无效")?;
            req = req.header("x-traaauth-software", id);
        }
        let bytes = serde_json::to_vec(&args).map_err(|e| e.to_string())?;
        if bytes.len() > MAX_REQUEST_BYTES {
            return Err("管理请求超过 512 KiB，请缩减文件或分批提交".into());
        }
        let req = req
            .body(Full::new(Bytes::from(bytes)))
            .map_err(|_| "管理请求格式无效")?;
        Self::send(&self.endpoint, req, action, Some((self, &credential)))
    }

    fn send(
        endpoint: &Uri,
        req: Request<Full<Bytes>>,
        action: &str,
        auth: Option<(&Self, &HeaderValue)>,
    ) -> Result<Value, String> {
        let action = action_label(action);
        let mutating = auth.is_some();
        runtime()?.block_on(async {
            timeout(Duration::from_secs(20), Self::transmit(endpoint, req, auth))
                .await
                .map_err(|_| timeout_message(action, mutating))?
                .map_err(|e| format!("{action}失败，{e}"))
        })
    }

    async fn transmit(
        endpoint: &Uri,
        req: Request<Full<Bytes>>,
        auth: Option<(&Self, &HeaderValue)>,
    ) -> Result<Value, String> {
        let pool = auth.map(|(remote, _)| &*remote.pool);
        // 先取空闲的同源连接；连接被服务器关闭或正被其他窗口使用时另开一条。
        let mut sender = match pool.and_then(Pool::take) {
            Some(mut sender) => match sender.ready().await {
                // 空闲连接已被服务器关闭时还没发出请求，直接换新连接，不构成重放。
                Ok(()) => sender,
                Err(_) => Self::connect(endpoint).await?,
            },
            None => Self::connect(endpoint).await?,
        };
        let (result, keep) = exchange(&mut sender, req, auth).await;
        if keep && let Some(pool) = pool {
            pool.put(sender);
        }
        result
    }

    async fn connect(endpoint: &Uri) -> Result<http1::SendRequest<Full<Bytes>>, String> {
        let secure = endpoint.scheme_str() == Some("https");
        let host = endpoint
            .host()
            .ok_or("缺少主机名")?
            .trim_matches(['[', ']']);
        let port = endpoint.port_u16().unwrap_or(if secure { 443 } else { 80 });
        let address = if host.eq_ignore_ascii_case("localhost") {
            "127.0.0.1"
        } else {
            host
        };
        let stream = TcpStream::connect((address, port)).await.map_err(|e| {
            if address.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback()) {
                if e.kind() == std::io::ErrorKind::ConnectionRefused {
                    format!("请检查本机服务或 SSH 转发端口 {port}")
                } else {
                    format!("无法连接本机端口 {port}，请检查转发或本机服务。{e}")
                }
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
            let (sender, conn) = http1::handshake(TokioIo::new(stream))
                .await
                .map_err(|e| e.to_string())?;
            tokio::spawn(async move {
                drop(conn.await);
            });
            Ok(sender)
        } else {
            let (sender, conn) = http1::handshake(TokioIo::new(stream))
                .await
                .map_err(|e| e.to_string())?;
            tokio::spawn(async move {
                drop(conn.await);
            });
            Ok(sender)
        }
    }
}

pub(crate) const MAX_REQUEST_BYTES: usize = 512 * 1024;

// 与 request 同一口径：插入 op 后按实际序列化字节数判断请求是否超限。
pub(crate) fn request_fits(action: &str, args: &Value) -> bool {
    let mut body = args.clone();
    let Some(object) = body.as_object_mut() else {
        return false;
    };
    object.insert("op".into(), Value::from(action));
    serde_json::to_vec(&body).is_ok_and(|bytes| bytes.len() <= MAX_REQUEST_BYTES)
}

// 用户界面不展示内部操作名；未列出的业务操作使用通用标签。
fn action_label(action: &str) -> &str {
    match action {
        "连接" => "连接",
        "list" => "读取软件列表",
        "runtime_config" => "加载工作台",
        "read_resource" => "读取资源",
        "create_source" => "创建资源",
        "save_source" => "保存资源",
        "move_source" => "移动资源",
        "delete_source" => "删除资源",
        "import_resource" => "导入文件",
        "create" => "创建软件",
        "delete" => "删除软件",
        "edit" => "修改软件",
        "enable" => "修改软件状态",
        "invoke" => "执行操作",
        "run" => "运行业务模块",
        "actions" => "读取管理动作",
        "signing_key" => "读取签名公钥",
        "diagnostics_list" => "读取运行诊断",
        "database_schema" => "读取数据库结构",
        "server_logs" => "读取运行日志",
        "data_list" | "data_read" => "读取业务数据",
        "data_create" => "新建业务数据",
        "data_save" => "保存业务数据",
        "data_delete" => "删除业务数据",
        _ => "操作",
    }
}

// 只有写操作超时后需要人工确认结果；登录描述是只读请求，可直接重试。
fn timeout_message(action: &str, mutating: bool) -> String {
    let hint = if mutating {
        "请刷新确认操作结果"
    } else {
        "请检查网络和管理地址后重试"
    };
    format!("{action}请求超时，{hint}")
}

// 返回结果和连接是否可复用；未读完响应体或连接被要求关闭时不能放回连接池。
async fn exchange(
    sender: &mut http1::SendRequest<Full<Bytes>>,
    req: Request<Full<Bytes>>,
    auth: Option<(&Remote, &HeaderValue)>,
) -> (Result<Value, String>, bool) {
    if let Err(e) = sender.ready().await {
        return (Err(e.to_string()), false);
    }
    let response = match sender.send_request(req).await {
        Ok(response) => response,
        Err(e) => return (Err(e.to_string()), false),
    };
    let status = response.status();
    // 多个 Connection 头合并判断；无法解析的头按关闭处理。
    let connection_open = response
        .headers()
        .get_all(header::CONNECTION)
        .iter()
        .all(|value| {
            value.to_str().is_ok_and(|value| {
                !value
                    .split(',')
                    .any(|token| token.trim().eq_ignore_ascii_case("close"))
            })
        });
    let reusable = response.version() == http::Version::HTTP_11 && connection_open;
    if status == http::StatusCode::UNAUTHORIZED
        && let Some((remote, sent)) = auth
    {
        // 旧请求的 401 只清除发它时的凭据，也不得再触发重新验证，避免把刚验证成功的窗口踢回登录页。
        let rejected = remote
            .auth
            .lock()
            .is_ok_and(|mut current| retire_rejected(&mut current, sent));
        return (
            Err(if rejected {
                "管理令牌被拒绝（HTTP 401）".into()
            } else {
                "请求已过期，请重试".into()
            }),
            false,
        );
    }
    if auth.is_none() && !status.is_success() {
        return (
            Err(format!(
                "HTTP {status}，无法加载登录界面，请检查服务端部署和管理地址"
            )),
            false,
        );
    }
    let limit = if auth.is_some() {
        32 * 1024 * 1024
    } else {
        32 * 1024
    };
    let body = match Limited::new(response.into_body(), limit).collect().await {
        Ok(body) => body.to_bytes(),
        Err(e) => return (Err(format!("无法读取管理响应，{e}")), false),
    };
    let doc: Value = match serde_json::from_slice(&body) {
        Ok(doc) => doc,
        Err(_) => return (Err(format!("HTTP {status}，管理响应不是 JSON")), reusable),
    };
    if !status.is_success() {
        return (
            Err(format!(
                "HTTP {status}，{}",
                doc["error"].as_str().unwrap_or("服务器拒绝了操作")
            )),
            reusable,
        );
    }
    (decode(doc), reusable)
}

// 只有当前凭据正是被拒绝的那个才作废；返回是否命中。
fn retire_rejected(current: &mut Option<HeaderValue>, sent: &HeaderValue) -> bool {
    if current.as_ref() != Some(sent) {
        return false;
    }
    current.take();
    true
}

pub(crate) fn check_summary(app: &Value, id: &Value) -> Result<(), String> {
    if &app["id"] != id
        || id.as_str().is_none_or(str::is_empty)
        || !app["revision"].is_u64()
        || !app["name"].is_string()
        || !app["enabled"].is_boolean()
        || !app["settings"].is_object()
    {
        return Err("服务器返回的软件信息不完整或与当前软件不符，请刷新".into());
    }
    Ok(())
}

fn parse_apps(mut result: Value, id: Option<&Value>) -> Result<Vec<Value>, String> {
    if result.get("software") != id {
        return Err("软件列表与请求范围不一致，请刷新".into());
    }
    // get_mut 对非对象返回 None；响应根为非对象 JSON 时 IndexMut 会 panic。
    let Some(apps) = result.get_mut("apps").map(Value::take) else {
        return Err("软件列表格式不正确".into());
    };
    let Value::Array(apps) = apps else {
        return Err("软件列表格式不正确".into());
    };
    if id.is_some() && apps.len() != 1 {
        return Err("请确认当前软件仍然存在并刷新".into());
    }
    let mut ids = std::collections::HashSet::new();
    for app in &apps {
        check_summary(app, id.unwrap_or(&app["id"]))?;
        if !ids.insert(&app["id"]) {
            return Err("软件列表包含重复的 ID，请刷新".into());
        }
    }
    Ok(apps)
}

fn decode(mut doc: Value) -> Result<Value, String> {
    if doc["protocol"] != "traaauth/2" {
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
    let connection = crate::workspace::Connection {
        url: url.clone(),
        api: api.clone(),
    };
    let files = Workspace::Cloud(connection.clone(), first.to_owned());
    crate::workspace::verify_transfers(&files).expect("验证空目录、分块与覆盖冲突");
    let desktop = Workspace::Workbench(connection.clone());
    let snapshot = desktop.snapshot(None).expect("读取主工作台");
    let main_files = snapshot.files.expect("主工作台资源");
    let main_catalog = main_files.catalog.expect("主工作台运行配置");
    assert_eq!(main_catalog.home, "software");
    assert_eq!(main_catalog.pages.len(), 7);
    assert!(
        snapshot
            .commands
            .expect("主工作台命令")
            .expect("解析命令")
            .items
            .iter()
            .any(|c| c.id == "refresh")
    );
    crate::workspace::verify_transfers(&desktop).expect("主工作台传输");
    let workspace = files
        .snapshot(None)
        .expect("读取软件工作区")
        .files
        .expect("软件资源");
    assert!(
        files
            .snapshot(Some(workspace.catalog.as_ref().expect("软件运行配置")))
            .expect("同版本快照")
            .files
            .is_none()
    );
    let (entries, catalog) = (workspace.entries, workspace.catalog.expect("软件运行配置"));
    assert!(entries.iter().any(|p| p == "backend/main.lua"));
    let text = files.read("ui/App.json").expect("读取界面入口");
    assert_eq!(catalog.pages.len(), 11);
    assert!(
        catalog
            .pages
            .iter()
            .any(|page| page.path == "ui/Overview.json")
    );
    assert!(text.contains("Overview.json"));
    let actions = api
        .call("actions", json!({"id": first, "revision": a["revision"]}))
        .expect("读取管理动作");
    for name in [
        "dashboard",
        "integration",
        "import_text",
        "import_text_preview",
    ] {
        assert!(
            actions["manage"]
                .as_array()
                .is_some_and(|list| list.iter().any(|item| item == name)),
            "缺少管理动作 {name}"
        );
    }
    println!("主工作台和软件窗口仅加载原生配置，显式编辑时按文件取得原文");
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
    let other = Workspace::Cloud(connection.clone(), second.to_owned());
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
    let maintenance = Workspace::Maintenance(connection);
    let files = maintenance
        .snapshot(None)
        .expect("读取独立维护范围")
        .files
        .expect("维护资源");
    let access = files.access.expect("维护范围");
    assert!(access.writable("templates/ui/App.json") && !access.movable("templates/ui/App.json"));
    assert!(!access.writable("sdk/lua/login.lua"));
    let entries = files.entries;
    assert!(entries.iter().any(|p| p == "templates/ui/App.json"));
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
        assert!(tunnel.credential().expect("令牌").is_sensitive());
        let other = Remote::new("127.0.0.1:18081", "test").expect("测试地址有效");
        let child = tunnel.clone();
        tunnel.revoke();
        assert!(!child.signed_in() && other.signed_in());
        assert!(tunnel.renew(&other).is_err());
        assert_eq!(
            Remote::origin("EXAMPLE.org:443").expect("测试地址有效"),
            "https://example.org"
        );
        assert_eq!(
            Remote::origin("[::1]:8080").expect("测试地址有效"),
            "http://[::1]:8080"
        );
        assert!(Remote::origin("example.org/api/manage").is_err());
        assert!(Remote::origin("example.org#token").is_err());
        assert!(Remote::new("127.0.0.1:18080", "").is_err());
        assert!(Remote::new("http://[::1]:8080", "test").is_ok());
        assert!(Remote::new("127.0.0.1:8080", "test").is_ok());
        assert!(Remote::new("https://example.org", "test").is_ok());
    }

    #[test]
    fn software_list_matches_requested_scope() {
        let app = json!({"id":"a","revision":1,"name":"A","enabled":false,"settings":{}});
        let request = json!("a");
        let id = Some(&request);
        let page = json!({"software":"a","apps":[app]});
        assert_eq!(parse_apps(page.clone(), id), Ok(vec![app.clone()]));
        assert!(parse_apps(page, None).is_err());
        assert!(parse_apps(json!({"apps":[app]}), id).is_err());
        assert!(parse_apps(json!({"software":"a","apps":[]}), id).is_err());
        assert!(parse_apps(json!({"software":"a","apps":[app,app]}), id).is_err());
        assert!(parse_apps(json!({"apps":[app,app]}), None).is_err());
        assert_eq!(parse_apps(json!({"apps":[]}), None), Ok(vec![]));
        assert!(parse_apps(json!([]), None).is_err());
        assert!(parse_apps(json!("x"), None).is_err());
        assert!(parse_apps(json!(0), None).is_err());
        assert!(parse_apps(json!(false), None).is_err());
    }

    #[test]
    fn validates_envelope_preserving_false() {
        assert!(decode(json!({"protocol":"traaauth/2"})).is_err());
        assert!(decode(json!({"data":false})).is_err());
        assert_eq!(
            decode(json!({"protocol":"traaauth/2","data":false})),
            Ok(Value::Bool(false))
        );
    }

    #[test]
    fn failure_messages_are_specific_and_hide_internal_operations() {
        assert_eq!(
            Remote::origin("").expect_err("空地址应被拒绝"),
            "请填写管理地址"
        );
        assert_eq!(
            Remote::origin("   ").expect_err("空白地址应被拒绝"),
            "请填写管理地址"
        );
        let error = Remote::origin("example.org#token").expect_err("片段应被拒绝");
        assert!(error.contains("不要携带凭据或其他路径"), "{error}");
        let error = Remote::origin("例子.测试").expect_err("非 ASCII 域名应被拒绝");
        assert!(
            error.contains("英文域名") && error.contains("punycode"),
            "{error}"
        );
        let large = "x".repeat(260 * 1024);
        assert!(!request_fits(
            "save_source",
            &json!({"path": "/resources/a/x.txt", "expected": large, "source": large})
        ));
        let small = "x".repeat(1024);
        assert!(request_fits(
            "save_source",
            &json!({"path": "/resources/a/x.txt", "expected": small, "source": small})
        ));
        let crlf = "a\r\n".repeat(60 * 1024);
        assert!(!request_fits(
            "save_source",
            &json!({"path": "/resources/a/x.txt", "expected": crlf, "source": crlf})
        ));
        for op in [
            "list",
            "runtime_config",
            "read_resource",
            "create_source",
            "save_source",
            "move_source",
            "delete_source",
            "import_resource",
            "create",
            "delete",
            "edit",
            "enable",
            "invoke",
            "run",
            "actions",
            "signing_key",
            "diagnostics_list",
            "database_schema",
            "server_logs",
            "data_list",
            "data_read",
            "data_create",
            "data_save",
            "data_delete",
        ] {
            let label = action_label(op);
            assert_ne!(label, "操作", "{op}");
            assert!(
                !label.chars().any(|c| c.is_ascii_alphanumeric() || c == '_'),
                "{op} -> {label}"
            );
        }
        assert_eq!(action_label("custom_business_op"), "操作");
        assert_eq!(action_label("连接"), "连接");
        assert_eq!(
            timeout_message("读取软件列表", true),
            "读取软件列表请求超时，请刷新确认操作结果"
        );
        assert_eq!(
            timeout_message("连接", false),
            "连接请求超时，请检查网络和管理地址后重试"
        );
    }

    fn reply(body: &str, keep_alive: bool) -> String {
        format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: {}\r\nContent-Length: {}\r\n\r\n{body}",
            if keep_alive { "keep-alive" } else { "close" },
            body.len()
        )
    }

    // 最小 HTTP/1.1 服务器：按请求数统计接受的连接，用于验证连接复用和断开重连。
    fn serve(
        response: String,
        keep_alive: bool,
        accepted: Arc<std::sync::atomic::AtomicUsize>,
    ) -> u16 {
        use std::{
            io::{Read, Write},
            sync::atomic::Ordering,
        };
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("监听测试端口");
        let port = listener.local_addr().expect("测试端口").port();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { break };
                accepted.fetch_add(1, Ordering::SeqCst);
                let response = response.clone();
                std::thread::spawn(move || {
                    let mut pending = Vec::new();
                    let mut buffer = [0u8; 2048];
                    loop {
                        let header_end = loop {
                            if let Some(pos) = pending.windows(4).position(|w| w == b"\r\n\r\n") {
                                break pos + 4;
                            }
                            let Ok(n) = stream.read(&mut buffer) else {
                                return;
                            };
                            if n == 0 {
                                return;
                            }
                            pending.extend_from_slice(&buffer[..n]);
                        };
                        let headers =
                            String::from_utf8_lossy(&pending[..header_end]).to_ascii_lowercase();
                        let length: usize = headers
                            .lines()
                            .find_map(|line| line.strip_prefix("content-length:"))
                            .and_then(|value| value.trim().parse().ok())
                            .unwrap_or(0);
                        while pending.len() < header_end + length {
                            let Ok(n) = stream.read(&mut buffer) else {
                                return;
                            };
                            if n == 0 {
                                return;
                            }
                            pending.extend_from_slice(&buffer[..n]);
                        }
                        pending.drain(..header_end + length);
                        if stream.write_all(response.as_bytes()).is_err() || !keep_alive {
                            return;
                        }
                    }
                });
            }
        });
        port
    }

    #[test]
    fn management_reuses_the_pooled_connection() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let accepted = Arc::new(AtomicUsize::new(0));
        let body = r#"{"protocol":"traaauth/2","data":{"apps":[]}}"#;
        let port = serve(reply(body, true), true, accepted.clone());
        let remote = Remote::new(&format!("127.0.0.1:{port}"), "test-token").expect("构建管理连接");
        for _ in 0..3 {
            assert_eq!(
                remote.list_apps(None).expect("读取软件列表"),
                Vec::<Value>::new()
            );
        }
        assert_eq!(accepted.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn management_reconnects_when_server_closes_connection() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let accepted = Arc::new(AtomicUsize::new(0));
        let body = r#"{"protocol":"traaauth/2","data":{"apps":[]}}"#;
        let port = serve(reply(body, false), false, accepted.clone());
        let remote = Remote::new(&format!("127.0.0.1:{port}"), "test-token").expect("构建管理连接");
        for _ in 0..2 {
            assert_eq!(
                remote.list_apps(None).expect("读取软件列表"),
                Vec::<Value>::new()
            );
        }
        assert_eq!(accepted.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn closes_connection_when_any_connection_header_says_close() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let accepted = Arc::new(AtomicUsize::new(0));
        let body = r#"{"protocol":"traaauth/2","data":{"apps":[]}}"#;
        let response = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: keep-alive\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        );
        let port = serve(response, true, accepted.clone());
        let remote = Remote::new(&format!("127.0.0.1:{port}"), "test-token").expect("构建管理连接");
        for _ in 0..2 {
            assert_eq!(
                remote.list_apps(None).expect("读取软件列表"),
                Vec::<Value>::new()
            );
        }
        assert_eq!(accepted.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn rejected_token_is_revoked_after_401() {
        let body = r#"{"error":"管理令牌无效"}"#;
        let response = format!(
            "HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        );
        let port = serve(
            response,
            false,
            Arc::new(std::sync::atomic::AtomicUsize::new(0)),
        );
        let remote = Remote::new(&format!("127.0.0.1:{port}"), "test-token").expect("构建管理连接");
        let error = remote.list_apps(None).expect_err("应拒绝错误令牌");
        assert!(error.contains("401"), "{error}");
        assert!(!remote.signed_in());
        let error = remote.list_apps(None).expect_err("凭据已清除");
        assert!(error.contains("重新验证"), "{error}");
    }

    #[test]
    fn stale_401_keeps_the_new_credential() {
        let old = HeaderValue::from_static("Bearer old");
        let new = HeaderValue::from_static("Bearer new");
        let mut current = Some(new.clone());
        assert!(!retire_rejected(&mut current, &old));
        assert_eq!(current, Some(new));
        let mut current = None;
        assert!(!retire_rejected(&mut current, &old));
        assert!(current.is_none());
        let mut current = Some(old.clone());
        assert!(retire_rejected(&mut current, &old));
        assert!(current.is_none());
    }
}

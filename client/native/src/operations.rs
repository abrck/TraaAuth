use super::*;
pub(crate) mod cards;
pub(crate) mod forms;
mod licenses;
use licenses::card_value;
mod linked;
pub(crate) mod overview;
mod server_tools;
use gpui_kit::component::checkbox::Checkbox;
use gpui_kit::component::{
    Disableable, Sizable,
    date_picker::{DatePicker, DatePickerState, DateTime},
    form::{field, v_form},
    menu::{DropdownMenu, PopupMenu, PopupMenuItem},
    table::{Table, TableBody, TableCell, TableHead, TableHeader, TableRow},
    tag::Tag,
    time_field::TimePrecision,
    toolbar::Toolbar,
};
pub(crate) use linked::validate_row_actions;
use studio::Connection;
pub(super) struct Request {
    pub label: String,
    op: String,
    params: Value,
}
fn literal(v: &Value) -> String {
    match v {
        Value::Null => "—".into(),
        Value::String(s) => s.clone(),
        Value::Bool(b) => if *b { "是" } else { "否" }.into(),
        other => other.to_string(),
    }
}
fn write_csv<const N: usize>(
    path: &std::path::Path,
    header: [&str; N],
    rows: &[[String; N]],
) -> Result<usize, String> {
    let mut file = tempfile::NamedTempFile::new_in(path.parent().ok_or("请选择导出目录")?)
        .map_err(|e| e.to_string())?;
    {
        let mut writer = csv::Writer::from_writer(&mut file);
        writer.write_record(header).map_err(|e| e.to_string())?;
        for row in rows {
            writer.write_record(row).map_err(|e| e.to_string())?;
        }
        writer.flush().map_err(|e| e.to_string())?;
    }
    file.persist_noclobber(path).map_err(|e| e.to_string())?;
    Ok(rows.len())
}

fn record_value(kind: &str, record: &Value, path: &str) -> String {
    let value = record.pointer(path).unwrap_or(&Value::Null);
    if path == "/status" && kind == "sessions" {
        return match value.as_str() {
            Some("online") => "在线".into(),
            Some("offline") => "离线".into(),
            Some("expired") => "已过期".into(),
            Some("timeout") => "已超时".into(),
            Some("disconnected") => "已断开".into(),
            Some("logout") => "已退出".into(),
            _ => literal(value),
        };
    }
    if path == "/online" && value.is_boolean() {
        return if value == true { "在线" } else { "离线" }.to_owned();
    }
    if kind == "licenses" || (path == "/key" && kind != "data") {
        return card_value(record, path);
    }
    if matches!(
        path,
        "/time" | "/started" | "/touched" | "/ended" | "/first"
    ) && let Some(seconds) = value.as_f64()
        && let Ok(time) = jiff::Timestamp::from_second(seconds as i64)
    {
        return time
            .to_zoned_datetime(jiff::tz::TimeZone::UTC)
            .strftime("%Y-%m-%d %H:%M")
            .to_string();
    }
    literal(value)
}

// 时间和长标识需要额外一列，表头与单元格共用相同跨度。
fn column_span(page: &str, path: &str) -> usize {
    match path {
        "/id" if page != "sessions" => 2,
        "/time" | "/touched" | "/started" | "/first" | "/session_id" | "/path" | "/message"
        | "/preview" => 2,
        _ => 1,
    }
}
fn columns_for(kind: &str, block: &Value) -> Vec<(String, String)> {
    if let Some(columns) = block["columns"].as_array() {
        let configured: Vec<_> = columns
            .iter()
            .filter_map(|pair| {
                let path = pair[1].as_str().filter(|path| path.starts_with('/'))?;
                Some((pair[0].as_str()?.to_owned(), path.to_owned()))
            })
            .collect();
        if !configured.is_empty() {
            return configured;
        }
    }
    let defaults: &[(&str, &str)] = match kind {
        "diagnostics" => &[
            ("时间", "/time"),
            ("操作", "/action"),
            ("文件", "/path"),
            ("行", "/line"),
            ("次数", "/count"),
            ("诊断信息", "/message"),
        ],
        "data" => &[("数据键", "/key"), ("类型", "/type"), ("预览", "/preview")],
        "sessions" => &[
            ("状态", "/status"),
            ("关联卡密", "/key"),
            ("设备", "/device"),
            ("IP 地址", "/ip"),
            ("最近活动", "/touched"),
            ("登录时间", "/started"),
            ("会话 ID", "/id"),
        ],
        "audit" => &[
            ("时间", "/time"),
            ("操作", "/action"),
            ("关联卡密", "/key"),
            ("设备", "/device"),
            ("会话 ID", "/session_id"),
            ("来源", "/ip"),
        ],
        "devices" => &[
            ("设备", "/device"),
            ("状态", "/online"),
            ("关联卡密", "/key"),
            ("最近 IP", "/ip"),
            ("使用次数", "/uses"),
            ("最近使用", "/touched"),
        ],
        _ => &[
            ("卡密", "/key"),
            ("状态", "/status"),
            ("到期时间", "/expires"),
        ],
    };
    defaults
        .iter()
        .map(|&(name, path)| (name.to_owned(), path.to_owned()))
        .collect()
}

impl Studio {
    pub fn connect(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let url = self.get("address", cx).trim().to_string();
        match Remote::new(&url, self.get("token", cx).trim()) {
            Ok(api) => self.load_apps(Connection { url, api }, w, cx),
            Err(e) => {
                self.message = e;
                cx.notify()
            }
        }
    }
    pub fn load_apps(&mut self, conn: Connection, w: &mut Window, cx: &mut Context<Self>) {
        let api = conn.api.clone();
        self.run_named(
            if self
                .current
                .as_ref()
                .is_some_and(|active| active.url == conn.url)
            {
                "正在刷新软件列表"
            } else {
                "正在连接服务器"
            },
            w,
            cx,
            move || {
                let result = api.call("list", json!({}))?;
                let apps = result["apps"].as_array().ok_or("软件列表格式不正确")?;
                for app in apps {
                    linked::check_summary(app, &app["id"])?;
                }
                Ok(apps.clone())
            },
            move |s, apps, w, cx| {
                s.set("token", String::new(), w, cx);
                let url = conn.url.clone();
                if s.current.as_ref().is_none_or(|old| old.url != url) {
                    s.reset_server_tools(w, cx);
                    s.confirm = None;
                    s.output.clear();
                    s.set("apps_filter", String::new(), w, cx);
                    s.set("name", String::new(), w, cx);
                }
                {
                    let mut d = s.desk.borrow_mut();
                    d.sessions.insert(url.clone(), conn.api.clone());
                    d.history.servers.retain(|u| u != &url);
                    d.history.servers.insert(0, url.clone());
                }
                persist(&s.desk, cx);
                if let Some((server, id)) = s.pending_app.take()
                    && server == url
                    && let Some(item) = apps.iter().find(|a| a["id"] == id)
                {
                    open(
                        s.desk.clone(),
                        Destination::App(url, conn.api.clone(), item.clone()),
                        cx,
                    )
                }
                s.apps = apps;
                s.current = Some(conn);
                if s.server_form == Some("connect") {
                    s.server_form = None;
                } else if s.server_form == Some("create") && s.active == "servers" {
                    s.inputs["name"].update(cx, |v, cx| v.focus(w, cx));
                }
            },
        )
    }
    pub fn query(
        &mut self,
        kind: &str,
        after: Option<Value>,
        reset: bool,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if kind == "software" {
            self.fetch_overview(self.overview.range, w, cx);
            return;
        }
        let Some(conn) = self.current.clone() else {
            return;
        };
        self.confirm = None;
        let mut input = json!({});
        let link = self.related.get(kind).map(|(id, _)| id.clone());
        let (op, action, loading) = match kind {
            "licenses" => {
                input["search"] = json!(self.get("search", cx));
                input["status"] = json!(self.status_filter);
                let duration = self.get("duration", cx);
                if !duration.trim().is_empty() {
                    let Ok(hours) = duration.trim().parse::<u64>() else {
                        self.message = "有效时长请填写非负整数".into();
                        cx.notify();
                        return;
                    };
                    input["duration"] = json!(hours);
                }
                if let Some(start) = self
                    .created_since
                    .as_ref()
                    .and_then(|picker| picker.read(cx).date_time().start())
                {
                    let Ok(stamp) = jiff::tz::TimeZone::UTC.to_timestamp(start) else {
                        self.message = "创建时间超出范围".into();
                        cx.notify();
                        return;
                    };
                    if stamp.as_second() < 0 {
                        self.message = "创建时间不能早于 1970-01-01 UTC".into();
                        cx.notify();
                        return;
                    }
                    input["since"] = json!(stamp.as_second());
                }
                ("invoke", "licenses", "正在查询卡密")
            }
            "sessions" | "audit" => {
                input["mode"] = json!(kind);
                (
                    "invoke",
                    "activity",
                    if kind == "sessions" {
                        "正在加载会话"
                    } else {
                        "正在加载审计记录"
                    },
                )
            }
            "devices" => ("invoke", "devices", "正在加载设备"),
            "data" => {
                input["prefix"] = json!(self.data_prefix);
                ("data_list", "", "正在加载业务数据")
            }
            "diagnostics" => ("diagnostics_list", "", "正在加载运行诊断"),
            "modules" => ("actions", "", "正在加载业务模块"),
            _ => return,
        };
        if let Some(cursor) = &after {
            input["after"] = cursor.clone()
        }
        let params = json!({"id":self.app["id"],"revision":self.app["revision"],"action":action,"input":input});
        let page = kind.to_string();
        let check_page = page.clone();
        self.run_named(
            loading,
            w,
            cx,
            move || {
                let result = conn.api.call(op, params.clone())?;
                if let Some(id) = link {
                    return linked::related_records(&conn.api, &check_page, params, result, &id);
                }
                linked::check_result(&check_page, &result, &params)?;
                Ok(result)
            },
            move |s, result, w, cx| {
                if reset && page == "licenses" {
                    s.selected.clear();
                }
                let r = s.records.entry(page).or_default();
                if reset {
                    r.previous.clear()
                } else if r.cursor != after {
                    if r.previous.last() == Some(&after) {
                        r.previous.pop();
                    } else {
                        r.previous.push(r.cursor.take());
                    }
                }
                r.cursor = after;
                r.result = result;
                s.load_visible(w, cx);
            },
        )
    }

    pub(super) fn prepare(
        &mut self,
        label: &str,
        action: &str,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.prepare_target(label, action, None, w, cx);
    }
    fn prepare_target(
        &mut self,
        label: &str,
        action: &str,
        target: Option<&str>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.busy() {
            return;
        }
        if self.prepare_cards(label, action, w, cx) {
            return;
        }
        self.confirm = None;
        if matches!(action, "client_call" | "client_send" | "disconnect")
            && !self.session_available(cx)
        {
            self.message = "请选择在线会话，或刷新会话列表".into();
            cx.notify();
            return;
        }
        let mut params = json!({"id":self.app["id"],"revision":self.app["revision"]});
        let mut op = action;
        let build = || -> Result<Value, String> {
            let args = |field: &str| {
                serde_json::from_str::<Value>(&self.get(field, cx))
                    .map_err(|e| format!("JSON 参数无效，{e}"))
            };
            let mut input = json!({});
            match action {
                "create" => params = json!({"name":self.get("name",cx)}),
                "edit" => {
                    params["name"] = json!(self.get("title", cx));
                    params["settings"] = self.edited_settings(cx)?;
                }
                "enable" => params["enabled"] = json!(self.app["enabled"] != true),
                "delete" | "signing_key" => {}
                "run" => params["input"] = json!(self.get("run", cx)),
                "data_create" | "data_read" | "data_delete" | "data_save" => {
                    input["key"] = json!(self.get("data", cx));
                    if matches!(action, "data_delete" | "data_save")
                        && !self
                            .records
                            .get("data_read")
                            .is_some_and(|r| r.result["key"] == input["key"])
                    {
                        return Err("请先读取要修改的数据，再保存或删除".into());
                    }
                    input["source"] = json!(self.get("source", cx));
                    if let Some(record) = self.records.get("data_read")
                        && record.result["key"] == input["key"]
                    {
                        input["expected"] = record.result["source"].clone()
                    }
                    params["input"] = input;
                }
                _ => {
                    op = "invoke";
                    let mut name = action.to_string();
                    match action {
                        "client_result" => input = json!({"id":self.get("receipt",cx)}),
                        "client_call" | "client_send" => {
                            input = json!({"session_id":self.get("session_id",cx),"method":self.get("session_method",cx),"params":args("session_args")?})
                        }
                        "disconnect" => input = json!({"id":self.get("session_id",cx)}),
                        "invoke" => {
                            name = self.get("method", cx);
                            if !self.registered(&name) {
                                return Err("请填写该软件已注册的管理操作".into());
                            }
                            input = args("args")?;
                        }
                        "ban" | "unban" | "freeze" | "thaw" | "unbind" | "reset_first"
                        | "revoke" => {
                            input["ids"] = if let Some(id) = target {
                                json!([id])
                            } else if self.selected.is_empty() {
                                return Err("请先选择卡密".into());
                            } else {
                                json!(self.selected.keys().collect::<Vec<_>>())
                            };
                        }
                        _ => input = args("args")?,
                    }
                    params["action"] = json!(name);
                    params["input"] = input;
                }
            }
            Ok(params)
        };
        match build() {
            Ok(params) => {
                let title = if action == "edit"
                    && forms::ends_sessions(&self.app["settings"], &params["settings"])
                {
                    "修改验证设置会断开当前会话，确认保存？".to_owned()
                } else if action == "delete" {
                    format!(
                        "删除软件「{}」及其业务数据？此操作无法撤销。",
                        literal(&self.app["name"])
                    )
                } else if action == "enable" && params["enabled"] == false {
                    "停用后将断开当前会话，确认停用？".into()
                } else if action == "unbind" {
                    let n = params["input"]["ids"].as_array().map_or(0, Vec::len);
                    format!(
                        "解除 {n} 张卡密的全部设备绑定并结束它们的会话？{}",
                        self.unbind_warning()
                    )
                } else if let Some(ids) = params["input"]["ids"].as_array() {
                    format!("{label} {} 张卡密？", ids.len())
                } else {
                    match action {
                        "data_save" | "data_delete" | "data_create" => {
                            format!("确认{label}「{}」？", literal(&params["input"]["key"]))
                        }
                        "disconnect" => {
                            format!("确认断开会话 {}？", literal(&params["input"]["id"]))
                        }
                        "client_call" | "client_send" => format!(
                            "向会话 {} 提交「{}」？",
                            literal(&params["input"]["session_id"]),
                            literal(&params["input"]["method"])
                        ),
                        _ => format!("确认{label}？"),
                    }
                };
                self.confirm = Some(Request {
                    label: title,
                    op: op.into(),
                    params,
                });
                if matches!(
                    action,
                    "create" | "signing_key" | "client_result" | "data_read"
                ) {
                    self.execute(w, cx)
                }
            }
            Err(e) => self.message = e,
        }
        cx.notify()
    }
    pub fn execute(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let Some(conn) = self.current.clone() else {
            self.message = "请先连接服务器".into();
            cx.notify();
            return;
        };
        if self.busy() {
            return;
        }
        let Some(req) = self.confirm.take() else {
            return;
        };
        if req.op == "export_all_json" {
            self.export_details(true, w, cx);
            cx.notify();
            return;
        }
        if self.execute_cards(&req, w, cx) {
            return;
        }
        let Request { op, mut params, .. } = req;
        let api = conn.api;
        let kind = op.clone();
        let action = params["action"].as_str().unwrap_or_default().to_owned();
        self.run_named(
            match kind.as_str() {
                "create" => "正在创建软件",
                "edit" | "enable" => "正在更新软件",
                "delete" => "正在删除软件",
                "data_read" => "正在读取数据",
                "data_create" | "data_save" | "data_delete" => "正在更新业务数据",
                "signing_key" => "正在读取签名公钥",
                _ => match action.as_str() {
                    "client_result" => "正在查询回执",
                    "client_call" | "client_send" => "正在发送终端请求",
                    "disconnect" => "正在断开会话",
                    "issue_many" => "正在生成卡密",
                    "import_cards" => "正在导入卡密",
                    _ => "正在执行业务操作",
                },
            },
            w,
            cx,
            move || {
                if op == "invoke"
                    && matches!(
                        params["action"].as_str(),
                        Some(
                            "ban"
                                | "unban"
                                | "freeze"
                                | "thaw"
                                | "unbind"
                                | "reset_first"
                                | "revoke"
                        )
                    )
                    && let Some(ids) = params["input"]["ids"].as_array().cloned()
                {
                    let mut done = vec![];
                    for chunk in ids.chunks(20) {
                        params["input"]["ids"] = json!(chunk);
                        if let Err(e) = api.call(&op, params.clone()).and_then(|result| {
                            result["changed"]
                                .as_u64()
                                .filter(|n| *n <= chunk.len() as u64)
                                .ok_or_else(|| "批量处理结果数量无效，请核对后重试".to_owned())
                        }) {
                            return Ok((json!({"失败":e,"已确认":done.len(),"本批待核对":chunk.len(),"未提交":ids.len()-done.len()-chunk.len()}), done));
                        }
                        done.extend_from_slice(chunk);
                    }
                    return Ok((json!({"已处理":done.len()}), done));
                }
                let changed = matches!(op.as_str(), "edit" | "enable");
                let expected = params["id"].clone();
                let data_key = params["input"]["key"].clone();
                let result = api.call(&op, params)?;
                if op == "signing_key" {
                    return Ok((json!(overview::signing_key(&result)?), vec![]));
                }
                if op.starts_with("data_")
                    && (result["key"] != data_key
                        || if op == "data_delete" {
                            result["deleted"] != true
                        } else {
                            !result["source"].is_string()
                        })
                {
                    return Err("数据响应与请求不匹配，请刷新核对".into());
                }
                if changed {
                    linked::check_summary(&result, &expected)?;
                } else if op == "create" {
                    linked::check_summary(&result, &result["id"])
                        .map_err(|_| "创建结果不完整，请刷新列表核对后再试")?;
                }
                Ok((result, vec![]))
            },
            move |s, (result, done), w, cx| {
                for id in done {
                    if let Some(k) = id.as_str() {
                        s.selected.remove(k);
                    }
                }
                if kind == "signing_key" {
                    s.output.clear();
                    s.overview.public_key = result.as_str().map(str::to_owned);
                    return;
                }
                s.output = literal(&result);
                match kind.as_str() {
                    "create" => {
                        s.server_form = None;
                        s.set("name", String::new(), w, cx);
                        s.set("apps_filter", String::new(), w, cx);
                        s.output.clear();
                        s.message = format!("已创建「{}」，可从首行转到软件", literal(&result["name"]));
                        s.apps.retain(|app| app["id"] != result["id"]);
                        s.apps.insert(0, result);
                    }
                    "edit" | "enable" => {
                        s.apply_summary(result, w, cx);
                        if kind == "edit" {
                            s.sync_settings(w, cx);
                        }
                        s.invalidate_management("");
                        s.load_visible(w, cx);
                        s.output.clear();
                        s.message = "软件信息已更新".into();
                    }
                    "delete" => {
                        s.forget_software(cx);
                        w.remove_window();
                    }
                    "data_read" | "data_save" | "data_create" => {
                        s.set("source", literal(&result["source"]), w, cx);
                        s.records.entry("data_read".into()).or_default().result = result;
                        if kind != "data_read" {
                            s.query("data", None, true, w, cx)
                        }
                    }
                    "data_delete" => {
                        s.records.remove("data_read");
                        s.set("source", "{}".into(), w, cx);
                        s.query("data", None, true, w, cx);
                    }
                    "invoke" => {
                        if action == "client_call"
                            && let Some(id) = result["id"].as_str()
                        {
                            s.set("receipt", id.to_string(), w, cx)
                        }
                        match action.as_str() {
                            "disconnect" => {
                                s.invalidate_management("sessions");
                                s.refresh_page("sessions", w, cx)
                            }
                            "ban" | "unban" | "freeze" | "thaw" | "unbind" | "reset_first"
                            | "revoke" | "edit_license" | "issue" | "issue_many"
                            | "import_cards" => {
                                let page = if action == "unbind" && s.active == "devices" {
                                    "devices"
                                } else {
                                    "licenses"
                                };
                                s.invalidate_management(page);
                                s.refresh_page(page, w, cx)
                            }
                            "client_call" | "client_send" | "client_result" | "import_preview"
                            | "preview_license" => {}
                            _ => {
                                s.invalidate_management("");
                                s.load_visible(w, cx);
                            }
                        }
                    }
                    _ => {}
                }
            },
        )
    }
    fn export(&mut self, cards: Vec<(String, String)>, w: &mut Window, cx: &mut Context<Self>) {
        if cards.is_empty() {
            self.message = "没有选中的卡密".into();
            cx.notify();
            return;
        }
        let rows = cards
            .into_iter()
            .map(|(id, key)| {
                let key = if key.starts_with(['=', '+', '-', '@']) {
                    format!("'{key}")
                } else {
                    key
                };
                [id, key]
            })
            .collect();
        self.export_csv("licenses.csv", ["id", "key"], rows, "张卡密", w, cx);
    }

    fn export_csv<const N: usize>(
        &mut self,
        name: &str,
        header: [&'static str; N],
        rows: Vec<[String; N]>,
        unit: &'static str,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let picker = cx.prompt_for_new_path(&data_dir(), Some(name));
        cx.spawn_in(w, async move |weak, cx| {
            let choice = picker
                .await
                .map_err(|e| e.to_string())
                .and_then(|r| r.map_err(|e| e.to_string()));
            if let Some(view) = weak.upgrade()
                && let Err(e) = cx.update(|w, cx| {
                    view.update(cx, |s, cx| match choice {
                        Ok(Some(path)) => s.run_named(
                            "正在导出 CSV",
                            w,
                            cx,
                            move || write_csv(&path, header, &rows),
                            move |s, n, _, _| s.message = format!("已导出 {n} {unit}"),
                        ),
                        Ok(None) => {}
                        Err(e) => {
                            s.message = e;
                            cx.notify()
                        }
                    })
                })
            {
                eprintln!("导出窗口已关闭，{e}")
            }
        })
        .detach();
    }
    fn fields(&self, items: &[(&'static str, &'static str)]) -> AnyElement {
        v_form()
            .small()
            .columns(items.len())
            .children(items.iter().map(|&(key, title)| {
                let field = field().label(title);
                let field = match key {
                    "address" => field.description(
                        "默认使用 SSH 转发。本机直连用 127.0.0.1:8080，远程直连用 HTTPS",
                    ),
                    "token" => field.description("粘贴安装时生成的令牌，客户端不会保存到磁盘"),
                    "server_note" => field.description("仅保存在本机，留空删除。请勿填写凭据"),
                    _ => field,
                };
                field.child(
                    Input::new(&self.inputs[key])
                        .small()
                        .aria_label(title)
                        .disabled(self.busy()),
                )
            }))
            .into_any_element()
    }
    fn session_available(&self, cx: &App) -> bool {
        let id = self.get("session_id", cx);
        !id.is_empty()
            && self
                .records
                .get("sessions")
                .and_then(|r| r.result["items"].as_array())
                .is_some_and(|rows| rows.iter().any(|r| r["id"] == id && r["online"] == true))
    }
    fn actions(
        &self,
        items: &[(&'static str, &'static str)],
        cx: &mut Context<Self>,
    ) -> AnyElement {
        Toolbar::new(SharedString::from(format!("actions-{}", items[0].0)))
            .small()
            .flex_wrap()
            .contents(items.iter().map(|&(id, title)| {
                Button::new(id)
                    .small()
                    .disabled(
                        self.busy()
                            || (matches!(id, "client_call" | "client_send" | "disconnect")
                                && !self.session_available(cx)),
                    )
                    .when(matches!(id, "data_delete" | "disconnect"), |b| b.danger())
                    .when(
                        matches!(
                            id,
                            "issue_many"
                                | "invoke"
                                | "client_call"
                                | "data_read"
                                | "edit_license"
                                | "import_cards"
                        ),
                        |v| v.primary(),
                    )
                    .label(title)
                    .on_click(cx.listener(move |s, _, w, cx| s.prepare(title, id, w, cx)))
                    .into_any_element()
            }))
            .into_any_element()
    }
    pub(super) fn save_server_note(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let Some(conn) = &self.current else { return };
        if self.busy() || self.server_form != Some("note") {
            return;
        }
        let note = self.get("server_note", cx);
        let note = note.trim();
        if note.chars().count() > 24 || note.chars().any(char::is_control) {
            self.message = "备注限 24 个字符，不能包含控制字符".into();
            cx.notify();
            return;
        }
        {
            let mut desk = self.desk.borrow_mut();
            if note.is_empty() {
                desk.history.server_notes.remove(&conn.url);
            } else {
                desk.history
                    .server_notes
                    .insert(conn.url.clone(), note.to_owned());
            }
        }
        persist(&self.desk, cx);
        self.cancel_server_form(w, cx);
    }
    fn servers(&self, cx: &mut Context<Self>) -> AnyElement {
        if self.current.is_some()
            && let Some(tool) = self.server_panel
        {
            return self.server_tool(tool, cx);
        }
        let mut body = GroupBox::new().id("server-content").min_w_0();
        if self.current.is_none() || self.server_form == Some("connect") {
            let mut actions = Toolbar::new("access").small().flex_wrap().content(
                Button::new("connect")
                    .small()
                    .primary()
                    .label("连接服务器")
                    .disabled(self.busy())
                    .on_click(cx.listener(|s, _, w, cx| s.connect(w, cx))),
            );
            if self.current.is_some() {
                actions = actions.child(
                    Button::new("cancel-connect")
                        .label("取消")
                        .disabled(self.busy())
                        .on_click(cx.listener(|s, _, w, cx| s.cancel_server_form(w, cx))),
                );
            }
            body = body.child(
                GroupBox::new()
                    .id("credentials")
                    .child(self.fields(&[("address", "服务器地址"), ("token", "管理令牌")]))
                    .child(actions),
            );
        }
        let Some(conn) = &self.current else {
            return body.into_any_element();
        };
        let active = conn.clone();
        let query = self.get("apps_filter", cx).to_lowercase();
        let mut apps = TableBody::new();
        let mut count = 0;
        for app in &self.apps {
            let name = literal(&app["name"]);
            let id = literal(&app["id"]);
            let status = match app["enabled"].as_bool() {
                Some(true) => "已启用",
                Some(false) => "已停用",
                None => "未知",
            };
            if !matches_keywords(&query, [name.as_str(), id.as_str(), status]) {
                continue;
            }
            count += 1;
            let dest = Destination::App(conn.url.clone(), conn.api.clone(), app.clone());
            apps = apps.child(
                TableRow::new()
                    .id(SharedString::from(id.clone()))
                    .child(TableCell::new().child(Label::new(name).selectable(true).truncate()))
                    .child(
                        TableCell::new()
                            .col_span(2)
                            .child(Label::new(id.clone()).selectable(true).truncate()),
                    )
                    .child(
                        TableCell::new().child(
                            if app["enabled"] == true {
                                Tag::success()
                            } else {
                                Tag::secondary()
                            }
                            .small()
                            .child(status),
                        ),
                    )
                    .child(
                        TableCell::new().child(
                            Button::new(SharedString::from(id))
                                .xsmall()
                                .ghost()
                                .icon(IconName::ExternalLink)
                                .label("转到软件")
                                .on_click(cx.listener(move |s, _, _, cx| {
                                    open(s.desk.clone(), dest.clone(), cx)
                                })),
                        ),
                    ),
            );
        }
        body = body
            .child(
                Toolbar::new("connection")
                    .small()
                    .flex_wrap()
                    .content(Tag::success().small().child("已连接"))
                    .content(
                        Label::new(self.desk.borrow().history.server_label(&conn.url))
                            .selectable(true)
                            .truncate(),
                    )
                    .content(h_flex().flex_1())
                    .content(self.server_actions(cx))
                    .child(
                        Button::new("switch-server")
                            .label("切换服务器")
                            .disabled(self.busy())
                            .on_click(cx.listener(|s, _, w, cx| {
                                s.confirm = None;
                                s.server_form = Some("connect");
                                s.inputs["address"].update(cx, |v, cx| v.focus(w, cx));
                                cx.notify()
                            })),
                    )
                    .child(
                        Button::new("disconnect")
                            .label("断开连接")
                            .disabled(self.busy())
                            .on_click(cx.listener(|s, _, w, cx| {
                                if let Some(conn) = s.current.take() {
                                    s.desk.borrow_mut().sessions.remove(&conn.url);
                                }
                                s.reset_server_tools(w, cx);
                                s.apps.clear();
                                s.server_form = None;
                                s.pending_app = None;
                                s.confirm = None;
                                s.output.clear();
                                for field in ["name", "token", "apps_filter"] {
                                    s.set(field, String::new(), w, cx);
                                }
                                cx.notify()
                            })),
                    ),
            )
            .child(
                Toolbar::new("app-tools")
                    .small()
                    .flex_wrap()
                    .content(Label::new("搜索软件"))
                    .content(
                        h_flex().flex_1().child(
                            Input::new(&self.inputs["apps_filter"])
                                .small()
                                .aria_label("搜索软件名称、ID 或状态")
                                .cleanable(true),
                        ),
                    )
                    .content(Label::new("").secondary(if query.trim().is_empty() {
                        format!("{} 款软件", self.apps.len())
                    } else {
                        format!("匹配 {count} / {} 款", self.apps.len())
                    }))
                    .child(
                        Button::new("refresh-apps")
                            .icon(IconName::RefreshCw)
                            .accessibility_label("刷新软件")
                            .tooltip("刷新软件")
                            .disabled(self.busy())
                            .on_click(
                                cx.listener(move |s, _, w, cx| s.load_apps(active.clone(), w, cx)),
                            ),
                    )
                    .when(self.server_form != Some("create"), |bar| {
                        bar.content(
                            Button::new("new-app")
                                .small()
                                .primary()
                                .icon(IconName::Plus)
                                .label("新建软件")
                                .disabled(self.busy() || self.server_form.is_some())
                                .on_click(cx.listener(|s, _, w, cx| {
                                    s.confirm = None;
                                    s.server_form = Some("create");
                                    s.inputs["name"].update(cx, |v, cx| v.focus(w, cx));
                                    cx.notify()
                                })),
                        )
                    }),
            );
        if self.server_form == Some("note") {
            body = body.child(
                Toolbar::new("server-note-form")
                    .small()
                    .flex_wrap()
                    .content(
                        h_flex()
                            .flex_1()
                            .child(self.fields(&[("server_note", "服务器备注")])),
                    )
                    .content(
                        Button::new("save-server-note")
                            .primary()
                            .small()
                            .label("保存备注")
                            .disabled(self.busy())
                            .on_click(cx.listener(|s, _, w, cx| s.save_server_note(w, cx))),
                    )
                    .child(
                        Button::new("cancel-server-note")
                            .label("取消")
                            .on_click(cx.listener(|s, _, w, cx| s.cancel_server_form(w, cx))),
                    ),
            );
        } else if self.server_form == Some("create") {
            body = body.child(
                Toolbar::new("new-software")
                    .small()
                    .flex_wrap()
                    .content(Label::new("软件名称"))
                    .content(
                        h_flex().flex_1().child(
                            Input::new(&self.inputs["name"])
                                .small()
                                .aria_label("软件名称")
                                .cleanable(true)
                                .disabled(self.busy()),
                        ),
                    )
                    .content(
                        Button::new("create")
                            .small()
                            .primary()
                            .label("创建软件")
                            .disabled(self.busy())
                            .on_click(
                                cx.listener(|s, _, w, cx| s.prepare("创建软件", "create", w, cx)),
                            ),
                    )
                    .child(
                        Button::new("cancel-create-app")
                            .label("取消")
                            .disabled(self.busy())
                            .on_click(cx.listener(|s, _, w, cx| s.cancel_server_form(w, cx))),
                    ),
            );
        }
        if count > 0 {
            body = body.child(
                h_flex()
                    .w_full()
                    .min_w_0()
                    .child(
                        Table::new()
                            .small()
                            .w_auto()
                            .min_w_full()
                            .flex_shrink_0()
                            .id("software-list")
                            .accessibility_label("软件列表")
                            .child(
                                TableHeader::new().child(
                                    TableRow::new()
                                        .child(TableHead::new().child("软件名称"))
                                        .child(TableHead::new().col_span(2).child("软件 ID"))
                                        .child(TableHead::new().child("状态"))
                                        .child(TableHead::new().child("操作")),
                                ),
                            )
                            .child(apps),
                    )
                    .overflow_x_scrollbar()
                    .id("software-scroll"),
            );
        } else if !self.busy() {
            body = body.child(
                Empty::new()
                    .header(EmptyHeader::new().title(EmptyTitle::new().child(
                        if self.apps.is_empty() {
                            "此服务器还没有软件"
                        } else {
                            "没有匹配的软件"
                        },
                    )))
                    .when(!self.apps.is_empty(), |v| {
                        v.content(
                            EmptyContent::new().child(
                                Button::new("clear-app-query")
                                    .small()
                                    .label("清除搜索")
                                    .on_click(cx.listener(|s, _, w, cx| {
                                        s.set("apps_filter", String::new(), w, cx)
                                    })),
                            ),
                        )
                    }),
            );
        }
        body.into_any_element()
    }
    pub fn block(
        &self,
        page_id: &str,
        b: &Value,
        compact: bool,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let kind = b["kind"].as_str().unwrap_or_default();
        let mut body = v_flex();
        let result = self
            .records
            .get(kind)
            .map(|r| &r.result)
            .unwrap_or(&Value::Null);
        match kind {
            "servers" => return self.servers(cx),
            "link" => {
                let page = literal(&b["page"]);
                body = body.child(
                    Button::new(SharedString::from(page.clone()))
                        .label(literal(&b["label"]))
                        .on_click(cx.listener(move |s, _, w, cx| s.navigate(page.clone(), w, cx))),
                )
            }
            "group" | "row" => {
                if let Some((trend, status)) = overview::chart_pair(b) {
                    if !compact {
                        return self.chart_row(page_id, trend, status, cx);
                    }
                    return GroupBox::new()
                        .id("stacked-charts")
                        .child(self.block(page_id, trend, true, cx))
                        .child(self.block(page_id, status, true, cx))
                        .into_any_element();
                }
                let blocks = b["blocks"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|child| self.block(page_id, child, compact, cx));
                if kind == "row" {
                    return h_flex().flex_wrap().children(blocks).into_any_element();
                }
                return GroupBox::new()
                    .title(b["title"].as_str().unwrap_or_default().to_owned())
                    .children(blocks)
                    .into_any_element();
            }
            "image" => {
                let path = literal(&b["path"]);
                let description = b["description"].as_str().unwrap_or(&path).to_owned();
                if let Some(image) = self.images.get(&path) {
                    body = body
                        .child(img(image.clone()).object_fit(ObjectFit::Contain))
                        .child(Label::new(description))
                } else {
                    body = body.child(Label::new(description));
                }
            }
            "software" => {
                body = body.child(
                    Toolbar::new("identity")
                        .small()
                        .flex_wrap()
                        .content(Label::new(literal(&self.app["name"])).selectable(true))
                        .when_some(self.app["enabled"].as_bool(), |bar, enabled| {
                            bar.content(if enabled {
                                Tag::success().small().child("已启用")
                            } else {
                                Tag::secondary().small().child("已停用")
                            })
                        })
                        .content(
                            Label::new("")
                                .secondary(literal(&self.app["id"]))
                                .selectable(true),
                        )
                        .content(h_flex().flex_1())
                        .child(
                            Button::new("refresh-overview")
                                .icon(IconName::RefreshCw)
                                .accessibility_label("刷新概览")
                                .tooltip("刷新概览")
                                .disabled(self.busy())
                                .on_click(cx.listener(|s, _, w, cx| {
                                    s.query("software", None, true, w, cx)
                                })),
                        )
                        .child(
                            Button::new("signing_key")
                                .icon(IconName::Eye)
                                .label(if self.overview.public_key.is_some() {
                                    "收起接入信息"
                                } else {
                                    "查看签名公钥"
                                })
                                .disabled(self.busy())
                                .on_click(cx.listener(|s, _, w, cx| {
                                    if s.overview.public_key.take().is_some() {
                                        cx.notify();
                                    } else {
                                        s.prepare("查看签名公钥", "signing_key", w, cx)
                                    }
                                })),
                        ),
                );
                if let Some(key) = &self.overview.public_key {
                    body = body.child(self.sdk_panel(key, cx));
                }
            }
            "trend" | "metrics" | "distribution" | "details" => {
                return self.statistics(page_id, b, compact, cx);
            }
            "settings" => return self.settings_view(cx),
            "modules" => {
                let mut registered = Toolbar::new("registered-actions").small().flex_wrap();
                if let Some(names) = result["manage"].as_array() {
                    if names.is_empty() {
                        registered = registered.content(Label::new("尚未注册管理操作"));
                    }
                    for name in names.iter().filter_map(Value::as_str) {
                        let method = name.to_owned();
                        registered = registered.child(
                            Button::new(SharedString::from(format!("method-{name}")))
                                .ghost()
                                .label(method.clone())
                                .tooltip("填入操作名称")
                                .on_click(cx.listener(move |s, _, w, cx| {
                                    s.set("method", method.clone(), w, cx);
                                    s.inputs["args"].update(cx, |v, cx| v.focus(w, cx));
                                })),
                        );
                    }
                }
                return GroupBox::new()
                    .id("module-tools")
                    .child(
                        GroupBox::new()
                            .id("runtime")
                            .title("业务入口")
                            .child(self.fields(&[("run", "运行参数")]))
                            .child(self.actions(&[("run", "运行")], cx)),
                    )
                    .child(
                        GroupBox::new()
                            .id("methods")
                            .title("管理操作")
                            .child(registered)
                            .child(self.fields(&[("method", "操作名称"), ("args", "参数 JSON")]))
                            .child(self.actions(&[("invoke", "执行操作")], cx)),
                    )
                    .into_any_element();
            }
            "action" | "form" => return self.form_view(page_id, b, cx),
            "licenses" | "devices" | "audit" | "sessions" | "data" | "diagnostics" => {
                return self.rows(kind, b, cx);
            }
            _ => body = body.child(Label::new(literal(&b["text"]))),
        }
        body.into_any_element()
    }

    fn rows(&self, kind: &str, b: &Value, cx: &mut Context<Self>) -> AnyElement {
        let mut body = GroupBox::new().id(SharedString::from(format!("{kind}-records")));
        let r = self.records.get(kind);
        let result = r.map(|r| &r.result).unwrap_or(&Value::Null);
        let rows = result[if kind == "data" { "rows" } else { "items" }]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_default();
        if kind == "licenses" {
            return self.license_rows(b, rows, cx);
        }
        let (page, title) = match kind {
            "sessions" => ("sessions", "会话"),
            "devices" => ("devices", "设备"),
            "audit" => ("audit", "审计记录"),
            "data" => ("data", "业务数据"),
            "diagnostics" => ("diagnostics", "运行诊断"),
            _ => unreachable!("已注册的列表组件"),
        };
        let field = format!("{page}_filter");
        let query = self.get(&field, cx).to_lowercase();
        let columns = columns_for(page, b);
        let mut header = TableRow::new();
        for (label, path) in &columns {
            header = header.child(
                TableHead::new()
                    .col_span(column_span(page, path))
                    .child(Label::new(label.clone()).truncate()),
            );
        }
        let selectable = match page {
            "sessions" => Some(("id", "session_id", "选择会话")),
            "data" => Some(("key", "data", "选择数据")),
            _ => None,
        };
        if selectable.is_some() || matches!(page, "devices" | "diagnostics") {
            header = header.child(TableHead::new().child("操作"));
        }
        let mut table = TableBody::new().when(page == "sessions", |body| body.w_0().min_w_full());
        let mut count = 0;
        for row in rows {
            let cells: Vec<_> = columns
                .iter()
                .map(|(_, path)| record_value(page, row, path))
                .collect();
            if !matches_keywords(&query, &cells) {
                continue;
            }
            count += 1;
            let mut line = TableRow::new();
            for (cell, (_, path)) in cells.into_iter().zip(&columns) {
                line = line.child(
                    TableCell::new().col_span(column_span(page, path)).child(
                        match (page, path.as_str()) {
                            ("sessions", "/status") | ("devices", "/online") => {
                                let tag = if row["online"] == true {
                                    Tag::success()
                                } else {
                                    Tag::secondary()
                                };
                                tag.outline().child(cell).into_any_element()
                            }
                            _ => Label::new(cell)
                                .selectable(true)
                                .whitespace_normal()
                                .overflow_hidden()
                                .into_any_element(),
                        },
                    ),
                );
            }
            if let Some((key, input, label)) = selectable
                && let Some(id) = row[key].as_str()
            {
                let id = id.to_owned();
                let session = page == "sessions";
                let mut buttons = h_flex().child(
                    Button::new(SharedString::from(format!("select-{id}")))
                        .xsmall()
                        .label(if session {
                            "选择会话"
                        } else {
                            "选择数据"
                        })
                        .accessibility_label(format!("{label} {id}"))
                        .disabled(self.busy() || (page == "sessions" && row["online"] != true))
                        .on_click(cx.listener(move |s, _, w, cx| {
                            s.set(input, id.clone(), w, cx);
                            if session {
                                s.session_tools_open = true;
                                s.inputs["session_method"].update(cx, |v, cx| v.focus(w, cx));
                            } else {
                                s.data_editor_open = true;
                                s.inputs["data"].update(cx, |v, cx| v.focus(w, cx));
                            }
                            s.confirm = None;
                            cx.notify();
                        })),
                );
                let actions = self.bound_actions(b, row);
                if !actions.is_empty() {
                    let weak = cx.weak_entity();
                    buttons = buttons.child(
                        Button::new(SharedString::from(format!("session-actions-{}", row[key])))
                            .xsmall()
                            .ghost()
                            .icon(IconName::Ellipsis)
                            .accessibility_label("更多会话操作")
                            .tooltip("更多会话操作")
                            .disabled(self.busy())
                            .dropdown_menu(move |menu, _, _| {
                                linked::row_menu(menu, &weak, &actions)
                            }),
                    );
                }
                line = line.child(TableCell::new().child(buttons));
            } else if page == "devices" {
                let device = row.clone();
                line = line.child(
                    TableCell::new().child(
                        Button::new(SharedString::from(format!(
                            "unbind-{}-{}",
                            row["license"], row["device"]
                        )))
                        .xsmall()
                        .label("解绑设备")
                        .disabled(self.busy())
                        .on_click(cx.listener(move |s, _, _, cx| s.unbind_device(&device, cx))),
                    ),
                );
            } else if page == "diagnostics" {
                let mut cell = TableCell::new();
                if let Some(path) = row["path"].as_str().filter(|p| self.files.contains(p)) {
                    let path = path.to_owned();
                    let pos = row["line"].as_u64().and_then(|n| u32::try_from(n).ok());
                    cell = cell.child(
                        Button::new(SharedString::from(format!("source-{}", row["serial"])))
                            .xsmall()
                            .label("打开源码")
                            .disabled(self.busy())
                            .on_click(
                                cx.listener(move |s, _, w, cx| s.edit_at(path.clone(), pos, w, cx)),
                            ),
                    );
                }
                line = line.child(cell);
            }
            table = table.child(line);
        }
        let mut nav = Toolbar::new(SharedString::from(format!("{page}-tools")))
            .small()
            .flex_wrap()
            .content(Label::new("筛选本页"))
            .content(
                h_flex().flex_1().child(
                    Input::new(&self.inputs[field.as_str()])
                        .small()
                        .aria_label(format!("筛选本页{title}"))
                        .cleanable(true),
                ),
            )
            .child(
                Button::new("query")
                    .icon(IconName::RefreshCw)
                    .label("刷新")
                    .disabled(self.busy())
                    .on_click(cx.listener(move |s, _, w, cx| s.refresh_page(page, w, cx))),
            );
        if matches!(page, "sessions" | "data") {
            let session = page == "sessions";
            let open = if session {
                self.session_tools_open
            } else {
                self.data_editor_open
            };
            nav = nav.content(
                Button::new(SharedString::from(format!("{page}-controls")))
                    .small()
                    .selected(open)
                    .icon(if open {
                        IconName::ChevronUp
                    } else {
                        IconName::ChevronDown
                    })
                    .label(if session {
                        "会话操作"
                    } else {
                        "读写数据"
                    })
                    .on_click(cx.listener(move |s, _, w, cx| {
                        let input = if session {
                            s.session_tools_open = !open;
                            "session_id"
                        } else {
                            s.data_editor_open = !open;
                            "data"
                        };
                        s.confirm = None;
                        if !open {
                            s.inputs[input].update(cx, |v, cx| v.focus(w, cx));
                        } else {
                            s.inputs[if session {
                                "sessions_filter"
                            } else {
                                "data_filter"
                            }]
                            .update(cx, |v, cx| v.focus(w, cx));
                        }
                        cx.notify()
                    })),
            );
        }
        if let Some((_, key)) = self.related.get(page) {
            nav = nav.content(Label::new(format!("关联卡密 {key}"))).child(
                Button::new("clear-related")
                    .label("查看全部")
                    .disabled(self.busy())
                    .on_click(cx.listener(move |s, _, w, cx| s.show_related(page, None, w, cx))),
            );
        }
        if let Some(r) = r {
            nav = nav.content(Label::new(if query.trim().is_empty() {
                format!("本页 {count} 条")
            } else {
                format!("匹配 {count} / {} 条", rows.len())
            }));
            let previous = r.previous.last().cloned();
            let next = result
                .get("after")
                .filter(|value| !value.is_null())
                .cloned();
            if previous.is_some() || next.is_some() {
                nav = nav
                    .child(
                        Button::new("prev")
                            .icon(IconName::ChevronLeft)
                            .accessibility_label("上一页")
                            .tooltip("上一页")
                            .disabled(self.busy() || previous.is_none())
                            .on_click(cx.listener(move |s, _, w, cx| {
                                if let Some(cursor) = &previous {
                                    s.query(page, cursor.clone(), false, w, cx);
                                }
                            })),
                    )
                    .content(Label::new(format!("第 {} 页", r.previous.len() + 1)))
                    .child(
                        Button::new("next")
                            .icon(IconName::ChevronRight)
                            .accessibility_label("下一页")
                            .tooltip("下一页")
                            .disabled(self.busy() || next.is_none())
                            .on_click(cx.listener(move |s, _, w, cx| {
                                if next.is_some() {
                                    s.query(page, next.clone(), false, w, cx);
                                }
                            })),
                    );
            }
        }
        if page == "data" {
            body = body.child(
                Toolbar::new("data-prefix")
                    .small()
                    .flex_wrap()
                    .content(Label::new("数据键前缀"))
                    .content(
                        h_flex().flex_1().child(
                            Input::new(&self.inputs["prefix"])
                                .aria_label("数据键前缀")
                                .small()
                                .cleanable(true),
                        ),
                    )
                    .child(
                        Button::new("prefix-search")
                            .label("查询")
                            .disabled(self.busy())
                            .on_click(cx.listener(|s, _, w, cx| s.search_data(w, cx))),
                    )
                    .when(!self.data_prefix.is_empty(), |bar| {
                        bar.child(
                            Button::new("prefix-reset")
                                .label("全部数据")
                                .disabled(self.busy())
                                .on_click(cx.listener(|s, _, w, cx| {
                                    s.set("prefix", String::new(), w, cx);
                                    s.search_data(w, cx)
                                })),
                        )
                    }),
            );
        }
        body = body.child(nav);
        if page == "sessions" && self.session_tools_open {
            body = body.child(
                GroupBox::new()
                    .id("session-actions")
                    .fill()
                    .child(self.fields(&[
                        ("session_id", "会话 ID"),
                        ("session_method", "终端函数"),
                        ("session_args", "参数 JSON"),
                    ]))
                    .child(
                        Toolbar::new("call-options")
                            .small()
                            .flex_wrap()
                            .content(self.actions(
                                &[("client_call", "调用终端"), ("client_send", "发送通知")],
                                cx,
                            ))
                            .content(Label::new("调用 ID"))
                            .content(
                                h_flex().flex_1().child(
                                    Input::new(&self.inputs["receipt"])
                                        .small()
                                        .aria_label("调用 ID")
                                        .disabled(self.busy()),
                                ),
                            )
                            .content(self.actions(
                                &[("client_result", "查询回执"), ("disconnect", "断开会话")],
                                cx,
                            )),
                    ),
            );
        }
        if page == "data" && self.data_editor_open {
            body = body.child(
                GroupBox::new()
                    .id("data-editor")
                    .fill()
                    .child(self.fields(&[("data", "数据键"), ("source", "数据 JSON")]))
                    .child(self.actions(
                        &[
                            ("data_read", "读取"),
                            ("data_create", "创建"),
                            ("data_save", "保存数据"),
                            ("data_delete", "删除数据"),
                        ],
                        cx,
                    )),
            );
        }
        if count > 0 {
            body = body.child(
                h_flex()
                    .min_w_0()
                    .w_full()
                    .child(
                        Table::new()
                            .small()
                            .w_auto()
                            .min_w_full()
                            .flex_shrink_0()
                            .id(SharedString::from(format!("{page}-list")))
                            .accessibility_label(title)
                            .child(TableHeader::new().child(header))
                            .child(table),
                    )
                    .overflow_x_scrollbar()
                    .id(SharedString::from(format!("scroll-{page}"))),
            );
        } else if r.is_some() && !self.busy() {
            body = body.child(
                Empty::new()
                    .header(
                        EmptyHeader::new().title(EmptyTitle::new().child(if rows.is_empty() {
                            if self.related.contains_key(page) {
                                format!("该卡密暂无{title}")
                            } else if r.is_some_and(|page| {
                                !page.previous.is_empty() || !page.result["after"].is_null()
                            }) {
                                format!("本页暂无{title}")
                            } else if page == "diagnostics" {
                                "暂无运行诊断记录".to_string()
                            } else {
                                format!("暂无{title}")
                            }
                        } else {
                            "本页没有匹配的记录".to_owned()
                        })),
                    )
                    .when(!query.is_empty(), |v| {
                        v.content(
                            EmptyContent::new().child(
                                Button::new("clear-page-filter")
                                    .small()
                                    .label("清除筛选")
                                    .on_click(cx.listener(move |s, _, w, cx| {
                                        let name = format!("{page}_filter");
                                        s.inputs[name.as_str()]
                                            .update(cx, |t, cx| t.set_value("", w, cx));
                                    })),
                            ),
                        )
                    }),
            );
        }
        body.into_any_element()
    }
}

#[cfg(test)]
impl Studio {
    pub(super) fn probe_action(&mut self, op: &str, w: &mut Window, cx: &mut Context<Self>) {
        self.prepare(op, op, w, cx);
        if op == "import_preview" {
            assert!(self.busy(), "{}", self.message);
            return;
        }
        assert!(self.confirm.is_some(), "{}", self.message);
        self.execute(w, cx);
    }
    pub(super) fn probe_single(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let (id, key) = self.selected.first_key_value().expect("已选择的卡密");
        let target = (id.clone(), key.clone());
        self.start_card_edit(Some(target.clone()), w, cx);
        self.prepare("编辑", "edit_license", w, cx);
        let input = &self.confirm.take().expect("单卡编辑确认").params["input"];
        assert_eq!(input["ids"], json!([target.0]));
        self.prepare("预览", "preview_license", w, cx);
    }
    pub(super) fn probe_link(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let row = &self.records["licenses"].result["items"][0];
        self.show_related(
            "audit",
            Some((literal(&row["id"]), literal(&row["key"]))),
            w,
            cx,
        )
    }
    pub(super) fn probe_import(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let response = serde_json::from_str::<Value>(&self.output).expect("preview");
        let original = self.get("import_args", cx);
        self.set("import_args", "[]".into(), w, cx);
        self.prepare("import", "import_cards", w, cx);
        assert!(self.confirm.is_none());
        self.set("import_args", original, w, cx);
        self.prepare("import", "import_cards", w, cx);
        assert_eq!(response["plan"], "1");
        assert_eq!(
            self.confirm.as_ref().expect("导入确认").params["input"]["plan"],
            response["plan"]
        );
        self.execute(w, cx);
        println!("导入已携带预览计划");
    }
    pub(super) fn probe_select_page(&mut self) {
        let rows = self.records["licenses"].result["items"]
            .as_array()
            .expect("rows");
        let cards: Vec<_> = rows
            .iter()
            .map(|r| (literal(&r["id"]), literal(&r["key"])))
            .collect();
        licenses::set_page_selection(self, &cards, true);
    }
}

#[cfg(test)]
mod license_tests {
    use super::{card_value, columns_for, matches_keywords, record_value};
    use serde_json::json;
    #[test]
    fn filters_match_words_across_displayed_fields() {
        let fields = ["Alpha 客户端", "ID-42", "已启用"];
        assert!(matches_keywords("  id-42  客户端 alpha ", fields));
        assert!(matches_keywords(" ", fields));
        assert!(!matches_keywords("alpha 停用", fields));
    }

    #[test]
    fn columns_respect_order_and_mask_only_license_keys() {
        let columns = columns_for(
            "licenses",
            &json!({
                "columns":[["状态", "/status"], ["备注", "/note"], ["凭据", "/key"]]
            }),
        );
        let row = json!({"status":"active", "note":"测试", "key":"SAMPLE-1842"});
        let cells: Vec<_> = columns
            .iter()
            .map(|(_, path)| record_value("licenses", &row, path))
            .collect();
        assert_eq!(cells, ["使用中", "测试", "••••  1842"]);
        assert!(!matches_keywords("sample", &cells));
        assert_eq!(record_value("devices", &row, "/key"), "••••  1842");
        assert_eq!(record_value("data", &row, "/key"), "SAMPLE-1842");
        assert_eq!(
            record_value("sessions", &json!({"key":"短键"}), "/key"),
            "••••"
        );
        assert_eq!(columns_for("licenses", &json!({"columns":[]}))[0].1, "/key");
    }

    #[test]
    fn format_cards_for_table() {
        let card = json!({"status":"active","key":"NO-SECRET-1842","activated":1797811200.5,"bound":2,"sessions":0});
        assert_eq!(card_value(&card, "/key"), "••••  1842");
        assert_eq!(card_value(&card, "/status"), "使用中");
        assert_eq!(card_value(&card, "/activated"), "2026-12-21");
        assert_eq!(card_value(&card, "/expires"), "—");
        assert_eq!(card_value(&card, "/bound"), "2 台");
        assert_eq!(card_value(&card, "/sessions"), "0 个");
    }
}

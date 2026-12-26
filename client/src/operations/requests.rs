use super::*;

impl Studio {
    pub(crate) fn prepare(
        &mut self,
        label: &str,
        action: &str,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.prepare_target(label, action, None, w, cx);
    }
    pub(super) fn prepare_target(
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
                            } else if self.cards.selected.is_empty() {
                                return Err("请先选择卡密".into());
                            } else {
                                json!(self.cards.selected.keys().collect::<Vec<_>>())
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
        let Some(conn) = self.source.connection().cloned() else {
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
                    return Ok((json!(integration::signing_key(&result)?), vec![]));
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
                    crate::remote::check_summary(&result, &expected)?;
                } else if op == "create" {
                    crate::remote::check_summary(&result, &result["id"])
                        .map_err(|_| "创建结果不完整，请刷新列表核对后再试")?;
                }
                Ok((result, vec![]))
            },
            move |s, (result, done), w, cx| {
                for id in done {
                    if let Some(k) = id.as_str() {
                        s.cards.selected.remove(k);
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
}

use super::*;
use std::collections::{BTreeMap, HashSet};

mod batch;
mod panel;
use batch::{CardApi, ExportScope, ImportSource, Preview};
pub(crate) const INPUTS: &[(&str, &str)] = &[
    ("issue_key", ""),
    ("issue_prefix", ""),
    ("issue_length", "16"),
    ("issue_devices", "1"),
    ("issue_sessions", "1"),
    ("issue_unbinds", "1"),
    ("issue_note", ""),
    ("edit_hours", "24"),
    ("edit_devices", ""),
    ("edit_sessions", ""),
    ("edit_unbinds", ""),
    ("edit_note", ""),
    ("import_hours", "24"),
    ("import_devices", ""),
    ("import_sessions", ""),
    ("import_unbinds", ""),
    ("import_note", ""),
];

const CHARSETS: &[(&str, &str)] = &[
    ("alnum", "字母和数字"),
    ("upper", "大写字母和数字"),
    ("lower", "小写字母和数字"),
    ("letters", "仅字母"),
    ("digits", "仅数字"),
];
const ADJUSTMENTS: &[(&str, &str)] = &[
    ("add", "续期"),
    ("subtract", "减时"),
    ("set", "重设时长"),
    ("keep", "保留时长"),
];

#[derive(Default)]
pub(crate) struct Cards {
    pub(crate) selected: BTreeMap<String, String>,
    pub(super) status_filter: String,
    pub(super) created_since: Option<Entity<DatePickerState>>,
    pub(crate) panel: Option<&'static str>,
    charset: usize,
    permanent: bool,
    import_permanent: bool,
    include_expired: bool,
    infer: bool,
    adjust: usize,
    clear_note: bool,
    target: Option<(String, String)>,
    file: Option<PathBuf>,
    preview: Option<Preview>,
    generated: Vec<(String, String)>,
}

fn submit_directly(action: &str, input: &Value) -> bool {
    matches!(action, "preview_license" | "import_preview")
        || (action == "issue_many" && input["count"] == 1 && input["hours"].is_u64())
}

fn positive(text: &str, label: &str, max: u64) -> Result<u64, String> {
    text.trim()
        .parse::<u64>()
        .ok()
        .filter(|n| (1..=max).contains(n))
        .ok_or_else(|| format!("{label}需为 1–{max} 的整数"))
}

impl Studio {
    fn card_api(&self) -> Result<CardApi, String> {
        Ok(CardApi {
            api: self
                .source
                .connection()
                .ok_or("请先连接服务器")?
                .api
                .clone(),
            id: self.app["id"].clone(),
            revision: self.app["revision"].clone(),
        })
    }
    fn card_properties(&self, group: &str, cx: &App) -> Result<Value, String> {
        let mut input = json!({});
        for (key, name, label) in [
            ("devices", "max_devices", "设备上限"),
            ("sessions", "max_sessions", "会话上限"),
            ("unbinds", "unbinds", "解绑次数"),
        ] {
            let raw = self.get(&format!("{group}_{key}"), cx);
            if !raw.trim().is_empty() {
                let value = raw
                    .trim()
                    .parse::<u64>()
                    .map_err(|_| format!("{label}请填写非负整数"))?;
                input[name] = json!(value);
            }
        }
        let note = self.get(&format!("{group}_note"), cx);
        if group == "edit" && self.cards.clear_note {
            input["note"] = json!("");
        } else if !note.is_empty() {
            input["note"] = json!(note);
        }
        Ok(input)
    }
    fn import_source(&self, cx: &App) -> Result<ImportSource, String> {
        let mut defaults = self.card_properties("import", cx)?;
        if !self.cards.import_permanent {
            defaults["hours"] = json!(positive(&self.get("import_hours", cx), "有效小时", 876000)?);
        }
        defaults["include_expired"] = json!(self.cards.include_expired);
        defaults["infer"] = json!(self.cards.infer);
        let file = self.cards.file.clone();
        let text = if file.is_none() {
            self.get("import_args", cx)
        } else {
            String::new()
        };
        Ok(ImportSource {
            file,
            text,
            defaults,
            revision: self.app["revision"].clone(),
        })
    }

    pub(super) fn start_card_edit(
        &mut self,
        target: Option<(String, String)>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.cards.target = target;
        self.cards.adjust = 0;
        self.cards.clear_note = false;
        self.confirm = None;
        self.output.clear();
        self.cards.panel = Some("renew");
        for key in ["edit_devices", "edit_sessions", "edit_unbinds", "edit_note"] {
            self.set(key, String::new(), w, cx);
        }
        self.set("edit_hours", "24".to_owned(), w, cx);
        self.inputs["edit_hours"].update(cx, |t, cx| t.focus(w, cx));
        cx.notify();
    }

    fn cards_request(&self, label: &str, action: &str, cx: &App) -> Result<Request, String> {
        let (input, title) = match action {
            "issue_many" => {
                let count = positive(&self.get("count", cx), "发卡数量", 10000)?;
                let mut input = self.card_properties("issue", cx)?;
                input["count"] = json!(count);
                let key = self.get("issue_key", cx);
                if !key.is_empty() {
                    if count != 1 {
                        return Err("指定卡密时数量请填 1".into());
                    }
                    input["key"] = json!(key);
                } else {
                    input["length"] =
                        json!(positive(&self.get("issue_length", cx), "卡密长度", 64)?);
                    input["prefix"] = json!(self.get("issue_prefix", cx));
                    input["charset"] = json!(CHARSETS[self.cards.charset].0);
                }
                let duration = if self.cards.permanent {
                    "永久".into()
                } else {
                    let hours = positive(&self.get("hours", cx), "有效小时", 876000)?;
                    input["hours"] = json!(hours);
                    format!("{hours} 小时")
                };
                (input, format!("生成 {count} 张卡密，有效期为{duration}？"))
            }
            "edit_license" | "preview_license" => {
                let mut input = self.card_properties("edit", cx)?;
                let (adjust, verb) = ADJUSTMENTS[self.cards.adjust];
                if adjust == "keep" && input == json!({}) {
                    return Err("请选择要修改的卡密属性".into());
                }
                input["adjust"] = json!(adjust);
                let mut title = verb.to_owned();
                if adjust != "keep" {
                    let amount = positive(&self.get("edit_hours", cx), "调整小时", 876000)?;
                    input["amount"] = json!(amount);
                    title = format!("{verb} {amount} 小时");
                }
                let first = self
                    .cards
                    .target
                    .as_ref()
                    .map(|(id, _)| id)
                    .or_else(|| self.cards.selected.keys().next())
                    .ok_or("请先选择卡密")?;
                let count = if self.cards.target.is_some() {
                    1
                } else {
                    self.cards.selected.len()
                };
                if action == "preview_license" {
                    input["id"] = json!(first);
                } else if self.cards.target.is_some() {
                    input["ids"] = json!([first]);
                } else {
                    input["ids"] = json!(self.cards.selected.keys().collect::<Vec<_>>());
                }
                let mut confirm = format!("确认编辑 {count} 张卡密，{title}？");
                if adjust == "add" {
                    confirm.push_str("过期卡从原到期时间续算。");
                }
                if matches!(adjust, "set" | "subtract")
                    || ["max_devices", "max_sessions", "unbinds"]
                        .iter()
                        .any(|k| input.get(*k).is_some())
                {
                    confirm.push_str("修改限额、缩短或重设时长会结束当前会话。");
                }
                (input, confirm)
            }
            "import_preview" => (json!({}), label.to_owned()),
            "import_cards" => {
                let preview = self.cards.preview.as_ref().ok_or("请先预览导入")?;
                if self.import_source(cx)? != preview.source {
                    return Err("导入内容或条件已变更，请重新预览".into());
                }
                if preview.count == 0 {
                    return Err("没有可导入的新卡密".into());
                }
                (
                    json!({"plan":preview.plan}),
                    format!(
                        "确认导入 {} 张、跳过 {} 张？",
                        preview.count, preview.skipped
                    ),
                )
            }
            _ => return Err("不支持的卡密操作".into()),
        };
        Ok(Request {
            label: title,
            op: format!("cards/{action}"),
            params: json!({"id":self.app["id"],"revision":self.app["revision"],"input":input}),
        })
    }

    pub(super) fn prepare_cards(
        &mut self,
        label: &str,
        action: &str,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        if !matches!(
            action,
            "issue_many" | "edit_license" | "preview_license" | "import_preview" | "import_cards"
        ) {
            return false;
        }
        self.confirm = None;
        self.output.clear();
        match self.cards_request(label, action, cx) {
            Ok(req) if submit_directly(action, &req.params["input"]) => {
                self.execute_cards(&req, w, cx);
            }
            Ok(req) => {
                self.message.clear();
                self.confirm = Some(req);
            }
            Err(e) => self.message = e,
        }
        cx.notify();
        true
    }

    pub(super) fn execute_cards(
        &mut self,
        req: &Request,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let Some(action) = req.op.strip_prefix("cards/") else {
            return false;
        };
        if let Err(e) = self.run_cards(action, req, w, cx) {
            self.message = e;
            cx.notify();
        }
        true
    }

    fn run_cards(
        &mut self,
        action: &str,
        req: &Request,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<(), String> {
        let api = self.card_api()?;
        if req.params != self.cards_request("", action, cx)?.params {
            return Err("提交内容已更改，请重新确认".into());
        }
        let input = req.params["input"].clone();
        match action {
            "import_preview" => {
                self.cards.preview = None;
                let source = self.import_source(cx)?;
                self.run_named(
                    "正在预览导入",
                    w,
                    cx,
                    move || api.preview(source),
                    |s, p, _, cx| {
                        if s.import_source(cx).is_ok_and(|v| v == p.source) {
                            s.output = json!({"count":p.count,"skipped":p.skipped,"plan":p.plan})
                                .to_string();
                            s.cards.preview = Some(p);
                        } else {
                            s.message = "导入内容已变更，请重新预览".into();
                        }
                    },
                );
            }
            "import_cards" => {
                let preview = self.cards.preview.take().ok_or("请先预览导入")?;
                self.run_named(
                    "正在分批导入卡密",
                    w,
                    cx,
                    move || api.import(preview),
                    |s, message, w, cx| {
                        s.output = message;
                        s.invalidate_management("licenses");
                        s.refresh_page("licenses", w, cx);
                    },
                );
            }
            "issue_many" => self.run_named(
                "正在生成卡密",
                w,
                cx,
                move || Ok(api.issue(input)),
                |s, (generated, message), w, cx| {
                    s.cards.generated = generated;
                    if !s.cards.generated.is_empty() {
                        s.set("issue_key", String::new(), w, cx);
                    }
                    s.output = message;
                    s.invalidate_management("licenses");
                    s.refresh_page("licenses", w, cx);
                },
            ),
            "edit_license" => self.run_named(
                "正在编辑卡密",
                w,
                cx,
                move || Ok(api.edit(input)),
                |s, (done, message), w, cx| {
                    for id in done {
                        s.cards.selected.remove(&id);
                    }
                    s.cards.panel = None;
                    s.cards.target = None;
                    s.output = message;
                    s.invalidate_management("licenses");
                    s.refresh_page("licenses", w, cx);
                },
            ),
            "preview_license" => {
                let prefix = if self.cards.target.is_none() && self.cards.selected.len() > 1 {
                    "仅预览首张 "
                } else {
                    ""
                };
                let suffix = self
                    .cards
                    .target
                    .as_ref()
                    .map(|(_, key)| key)
                    .or_else(|| self.cards.selected.values().next())
                    .map(|key| card_value(&json!({"key":key}), "/key"))
                    .unwrap_or_default();
                self.run_named(
                    "正在预览卡密变更",
                    w,
                    cx,
                    move || {
                        let result = api.call("preview_license", input)?;
                        // 未激活卡续期时，Lua 会省略值为 nil 的 invalidate。
                        if !result["changed"].is_boolean()
                            || result.get("invalidate").is_some_and(|v| !v.is_boolean())
                        {
                            return Err("卡密预览结果无效".into());
                        }
                        let duration = if let Some(seconds) = result["expires"].as_f64() {
                            let date = jiff::Timestamp::from_second(seconds as i64)
                                .map_err(|e| e.to_string())?;
                            format!(
                                "到期时间 {}",
                                date.to_zoned_datetime(jiff::tz::TimeZone::system())
                                    .strftime("%Y-%m-%d %H:%M:%S")
                            )
                        } else if let Some(n) = result["hours"].as_u64() {
                            format!("有效期 {n} 小时")
                        } else if let Some(n) = result["days"].as_u64() {
                            format!("有效期 {n} 天")
                        } else {
                            "永久有效".to_owned()
                        };
                        let impact = if result["changed"] == false {
                            "无变更"
                        } else if result["invalidate"] == true {
                            "将结束当前会话"
                        } else {
                            "保留当前会话"
                        };
                        Ok(format!("{prefix}{suffix} · {duration} · {impact}"))
                    },
                    |s, msg, _, _| s.output = msg,
                );
            }
            _ => return Err("不支持的卡密操作".into()),
        }
        Ok(())
    }

    fn choose_card_file(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let picker = cx.prompt_for_paths(PathPromptOptions {
            files: true,
            directories: false,
            multiple: false,
            prompt: Some("导入卡密".into()),
        });
        let origin = self.source.clone();
        cx.spawn_in(w, async move |weak, cx| {
            let choice = picker
                .await
                .map_err(|e| e.to_string())
                .and_then(|v| v.map_err(|e| e.to_string()));
            if let Some(view) = weak.upgrade()
                && let Err(e) = cx.update(|_, cx| {
                    view.update(cx, |s, cx| {
                        match choice {
                            _ if s.source != origin => return,
                            Ok(Some(paths)) => {
                                if let Some(path) = paths.into_iter().next() {
                                    s.cards.file = Some(path);
                                    s.cards.preview = None;
                                    s.confirm = None;
                                    s.output.clear();
                                    s.message.clear();
                                }
                            }
                            Ok(None) => return,
                            Err(e) => s.message = e,
                        }
                        cx.notify();
                    })
                })
            {
                eprintln!("导入窗口已关闭，{e}");
            }
        })
        .detach();
    }

    pub(super) fn export_details(&mut self, all: bool, w: &mut Window, cx: &mut Context<Self>) {
        let export = ExportScope::new(all, &self.cards.selected)
            .and_then(|scope| self.card_api().map(|api| (scope, api)));
        let (scope, api) = match export {
            Ok(export) => export,
            Err(e) => {
                self.message = e;
                cx.notify();
                return;
            }
        };
        let Some(dir) = self.export_dir(cx) else {
            return;
        };
        let picker = cx.prompt_for_new_path(&dir, Some("licenses.json"));
        let origin = self.source.clone();
        cx.spawn_in(w, async move |weak, cx| {
            let choice = picker
                .await
                .map_err(|e| e.to_string())
                .and_then(|v| v.map_err(|e| e.to_string()));
            if let Some(view) = weak.upgrade()
                && let Err(e) = cx.update(|w, cx| {
                    view.update(cx, |s, cx| match choice {
                        _ if s.source != origin => {}
                        Ok(Some(path)) => s.run_named(
                            "正在导出卡密详情",
                            w,
                            cx,
                            move || api.export(scope, path),
                            |s, n, _, _| s.message = format!("已导出 {n} 张卡密及授权参数"),
                        ),
                        Ok(None) => {}
                        Err(e) => {
                            s.message = e;
                            cx.notify();
                        }
                    })
                })
            {
                eprintln!("导出窗口已关闭，{e}");
            }
        })
        .detach();
    }
}
#[cfg(test)]
mod tests {
    use super::submit_directly;
    use serde_json::json;
    #[test]
    fn only_single_timed_issuance_skips_confirmation() {
        let one = json!({"count":1,"hours":24});
        assert!(submit_directly("issue_many", &one));
        assert!(!submit_directly("issue_many", &json!({"count":1})));
        assert!(!submit_directly(
            "issue_many",
            &json!({"count":2,"hours":24})
        ));
        assert!(!submit_directly("import_cards", &one));
        assert!(!submit_directly("edit_license", &one));
    }
}

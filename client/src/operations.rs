use super::*;
pub(crate) mod cards;
pub(crate) mod forms;
mod licenses;
use licenses::card_value;
pub(crate) mod linked;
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
mod integration;
pub(crate) mod query;
mod requests;
mod servers;
mod table;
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

impl Studio {
    pub(crate) fn export_dir(&mut self, cx: &mut Context<Self>) -> Option<PathBuf> {
        match data_dir() {
            Ok(dir) => Some(dir),
            Err(e) => {
                self.message = e.to_string();
                cx.notify();
                None
            }
        }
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
        let Some(dir) = self.export_dir(cx) else {
            return;
        };
        let origin = self.source.clone();
        let picker = cx.prompt_for_new_path(&dir, Some(name));
        cx.spawn_in(w, async move |weak, cx| {
            let choice = picker
                .await
                .map_err(|e| e.to_string())
                .and_then(|r| r.map_err(|e| e.to_string()));
            if let Some(view) = weak.upgrade()
                && let Err(e) = cx.update(|w, cx| {
                    view.update(cx, |s, cx| match choice {
                        _ if s.source != origin => {}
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
            "credentials" => return self.credentials(literal(&b["label"]), cx),
            "recent" => return self.recent_apps(b, cx),
            "connection" => return self.connection_bar(b, cx),
            "app_tools" => return self.app_tools(b, cx),
            "app_list" => return self.app_list(b, cx),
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
                if let Some(image) = self.documents.images.get(&path) {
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
        let (id, key) = self.cards.selected.first_key_value().expect("已选择的卡密");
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

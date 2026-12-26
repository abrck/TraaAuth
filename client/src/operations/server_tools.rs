use super::*;

const LOGS: &str = "server_logs";
const SCHEMA: &str = "database_schema";
fn check(tool: &str, value: &Value) -> Result<(), String> {
    let valid = match tool {
        LOGS => {
            value["started"].is_u64()
                && value["first"].is_u64()
                && value["items"].as_array().is_some_and(|rows| {
                    rows.len() <= 512
                        && rows.iter().all(|row| {
                            row["time"].is_i64()
                                && row["serial"].is_u64()
                                && ["level", "source", "message"]
                                    .iter()
                                    .all(|&key| row[key].is_string())
                        })
                })
        }
        SCHEMA => value.as_array().is_some_and(|spaces| {
            spaces.iter().all(|s| {
                s["name"].is_string()
                    && s["system"].is_boolean()
                    && s["fields"].as_array().is_some_and(|fields| {
                        fields
                            .iter()
                            .all(|f| f["name"].is_string() && f["type"].is_string())
                    })
                    && s["indexes"].as_array().is_some_and(|indexes| {
                        indexes
                            .iter()
                            .all(|i| i["name"].is_string() && i["parts"].is_array())
                    })
            })
        }),
        _ => false,
    };
    if valid {
        Ok(())
    } else {
        Err("服务器返回的日志或结构不完整，请重新加载".into())
    }
}

fn columns(row: &Value, logs: bool) -> Vec<String> {
    if logs {
        let time = row["time"]
            .as_i64()
            .and_then(|n| jiff::Timestamp::from_millisecond(n).ok())
            .map(|t| {
                t.to_zoned_datetime(jiff::tz::TimeZone::system())
                    .strftime("%m-%d %H:%M:%S")
                    .to_string()
            })
            .unwrap_or_default();
        return vec![
            time,
            literal(&row["level"]),
            literal(&row["source"]),
            literal(&row["message"]),
        ];
    }
    let fields: Vec<_> = row["fields"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|f| format!("{}  {}", literal(&f["name"]), literal(&f["type"])))
        .collect();
    let indexes = row["indexes"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|i| {
            let parts = i["parts"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|part| {
                    let name = part["field"]
                        .as_u64()
                        .and_then(|n| n.checked_sub(1))
                        .and_then(|n| row["fields"].get(n as usize))
                        .map(|f| literal(&f["name"]))
                        .unwrap_or_else(|| literal(&part["field"]));
                    format!(
                        "{}{} {} {}",
                        name,
                        part["path"].as_str().unwrap_or(""),
                        literal(&part["type"]),
                        part["order"].as_str().unwrap_or("")
                    )
                    .trim_end()
                    .to_owned()
                })
                .collect::<Vec<_>>()
                .join(", ");
            format!(
                "{}  {}{} ({parts})",
                literal(&i["name"]),
                if i["primary"] == true {
                    "主键 "
                } else if i["unique"] == true {
                    "唯一 "
                } else {
                    ""
                },
                literal(&i["type"])
            )
        })
        .collect::<Vec<_>>();
    vec![
        literal(&row["name"]),
        if row["system"] == true {
            "系统".into()
        } else {
            "应用".into()
        },
        fields.join("\n"),
        indexes.join("\n"),
    ]
}

impl Studio {
    pub(crate) fn reset_server_tools(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.server_panel = None;
        self.records.remove(LOGS);
        self.records.remove(SCHEMA);
        for field in ["server_logs_filter", "database_schema_filter"] {
            self.set(field, String::new(), w, cx)
        }
    }
    pub(crate) fn load_server_tool(
        &mut self,
        tool: &'static str,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.busy()
            || !matches!(self.source, workspace::Workspace::Workbench(_))
            || !matches!(tool, LOGS | SCHEMA)
        {
            return;
        }
        let Some(conn) = self.source.connection().cloned() else {
            return;
        };
        self.server_panel = Some(tool);
        self.confirm = None;
        self.output.clear();
        self.run_named(
            if tool == LOGS {
                "正在加载服务器日志"
            } else {
                "正在读取数据库结构"
            },
            w,
            cx,
            move || {
                let value = conn.api.call(tool, json!({}))?;
                check(tool, &value)?;
                Ok((conn.url, value))
            },
            move |s, (url, value), _, _| {
                if s.source
                    .connection()
                    .is_some_and(|active| active.url == url)
                {
                    s.records.entry(tool.into()).or_default().result = value;
                }
            },
        )
    }

    pub(super) fn server_actions(&self, cx: &mut Context<Self>) -> AnyElement {
        let weak = cx.weak_entity();
        Button::new("server-tools")
            .small()
            .label("服务器工具")
            .icon(IconName::ChevronDown)
            .disabled(self.busy() || self.server_form.is_some())
            .dropdown_menu(move |mut menu, _, _| {
                for (key, label) in [
                    (LOGS, "服务器日志"),
                    (SCHEMA, "数据库结构"),
                    ("resources", "服务器资源"),
                    ("note", "服务器备注"),
                ] {
                    let view = weak.clone();
                    menu = menu.item(PopupMenuItem::new(label).on_click(move |_, w, cx| {
                        if let Some(view) = view.upgrade() {
                            view.update(cx, |s, cx| {
                                if key == "note" {
                                    if let Some(conn) = s.source.connection() {
                                        let note = s
                                            .desk
                                            .borrow()
                                            .history
                                            .server_notes
                                            .get(&conn.url)
                                            .cloned()
                                            .unwrap_or_default();
                                        s.server_form = Some("note");
                                        s.set("server_note", note, w, cx);
                                        s.inputs["server_note"].update(cx, |v, cx| v.focus(w, cx));
                                        cx.notify();
                                    }
                                } else if key == "resources" {
                                    if let Some(conn) = s.source.connection() {
                                        open(
                                            s.desk.clone(),
                                            Destination::Maintenance(
                                                conn.url.clone(),
                                                conn.api.clone(),
                                            ),
                                            cx,
                                        )
                                    }
                                } else {
                                    s.load_server_tool(key, w, cx)
                                }
                            })
                        }
                    }))
                }
                menu
            })
            .into_any_element()
    }

    pub(crate) fn server_tool(&self, tool: &'static str, cx: &mut Context<Self>) -> AnyElement {
        let logs = tool == LOGS;
        let (title, field, heads) = if logs {
            (
                "服务器日志",
                "server_logs_filter",
                ["本地时间", "级别", "来源", "消息"],
            )
        } else {
            (
                "数据库结构",
                "database_schema_filter",
                ["空间", "类别", "字段", "索引"],
            )
        };
        let query = self.get(field, cx).to_lowercase();
        let mut body = GroupBox::new()
            .id("server-tool-content")
            .min_w_0()
            .child(
                Toolbar::new("server-tool")
                    .small()
                    .flex_wrap()
                    .child(
                        Button::new("back-apps")
                            .label("返回软件列表")
                            .icon(IconName::ChevronLeft)
                            .on_click(cx.listener(|s, _, _, cx| {
                                s.server_panel = None;
                                s.message.clear();
                                cx.notify();
                            })),
                    )
                    .content(Label::new(title))
                    .content(
                        Label::new(
                            self.source
                                .connection()
                                .map(|c| c.url.clone())
                                .unwrap_or_default(),
                        )
                        .selectable(true),
                    )
                    .content(h_flex().flex_1())
                    .child(
                        Button::new("tool-refresh")
                            .label("刷新")
                            .icon(IconName::RefreshCw)
                            .disabled(self.busy())
                            .on_click(
                                cx.listener(move |s, _, w, cx| s.load_server_tool(tool, w, cx)),
                            ),
                    ),
            )
            .child(
                Toolbar::new("server-filter")
                    .small()
                    .content(Label::new("筛选"))
                    .content(
                        h_flex().flex_1().child(
                            Input::new(&self.inputs[field])
                                .small()
                                .aria_label(format!("筛选{title}"))
                                .cleanable(true),
                        ),
                    ),
            );
        let Some(record) = self.records.get(tool) else {
            return body.into_any_element();
        };
        let result = &record.result;
        let rows = if logs { &result["items"] } else { result };
        let mut header = TableRow::new();
        let spans = if logs { [2, 1, 1, 4] } else { [1, 1, 3, 2] };
        for (name, span) in heads.into_iter().zip(spans) {
            header = header.child(TableHead::new().col_span(span).child(name))
        }
        let mut table = TableBody::new();
        let mut count = 0;
        let rows = rows.as_array().map(Vec::as_slice).unwrap_or_default();
        for i in 0..rows.len() {
            let row = &rows[if logs { rows.len() - 1 - i } else { i }];
            let cells = columns(row, logs);
            if !matches_keywords(&query, &cells) {
                continue;
            }
            count += 1;
            let mut line = TableRow::new();
            for (value, span) in cells.into_iter().zip(spans) {
                line = line.child(
                    TableCell::new().col_span(span).child(
                        Label::new(value)
                            .selectable(true)
                            .whitespace_normal()
                            .overflow_hidden(),
                    ),
                )
            }
            table = table.child(line);
        }
        if count == 0 {
            body = body.child(Empty::new().header(EmptyHeader::new().title(
                EmptyTitle::new().child(if rows.is_empty() {
                    "暂时没有记录"
                } else {
                    "没有匹配的记录"
                }),
            )))
        } else {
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
                            .id("server-results")
                            .accessibility_label(title)
                            .child(TableHeader::new().child(header))
                            .child(table),
                    )
                    .overflow_x_scrollbar()
                    .id("server-result-scroll"),
            )
        }
        body.into_any_element()
    }
}

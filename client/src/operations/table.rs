use super::*;

pub(super) fn record_value(kind: &str, record: &Value, path: &str) -> String {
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
pub(super) fn columns_for(kind: &str, block: &Value) -> Vec<(String, String)> {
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
    pub(super) fn rows(&self, kind: &str, b: &Value, cx: &mut Context<Self>) -> AnyElement {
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
                if let Some(path) = row["path"]
                    .as_str()
                    .filter(|p| self.documents.files.contains(p))
                {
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
            let previous = r.previous();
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
                    .content(Label::new(format!("第 {} 页", r.number())))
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
                            if r.is_some_and(|page| page.paginated()) {
                                format!("本页暂无{title}")
                            } else if self.related.contains_key(page) {
                                format!("该卡密暂无{title}")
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

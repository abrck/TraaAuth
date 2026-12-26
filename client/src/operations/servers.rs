use super::*;

impl Studio {
    pub(crate) fn save_server_note(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let Some(conn) = self.source.connection() else {
            return;
        };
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
    pub(super) fn recent_apps(&self, config: &Value, cx: &mut Context<Self>) -> AnyElement {
        let mut group = GroupBox::new()
            .id("recent")
            .title(literal(&config["title"]));
        let Some(conn) = self.source.connection() else {
            return group.into_any_element();
        };
        let history = &self.desk.borrow().history;
        let mut empty = true;
        for item in history.recent.iter().filter(|r| r.url == conn.url) {
            let Some(app) = self.apps.iter().find(|a| a["id"] == item.id) else {
                continue;
            };
            let url = conn.url.clone();
            let api = conn.api.clone();
            let app = app.clone();
            empty = false;
            group = group.child(
                Button::new(SharedString::from(format!("recent-{}", item.id)))
                    .ghost()
                    .label(literal(&app["name"]))
                    .on_click(cx.listener(move |s, _, _, cx| {
                        open(
                            s.desk.clone(),
                            Destination::App(url.clone(), api.clone(), app.clone()),
                            cx,
                        )
                    })),
            );
        }
        group
            .when(empty, |v| v.child(Label::new("暂无最近使用的软件")))
            .into_any_element()
    }

    pub(super) fn connection_bar(&self, config: &Value, cx: &mut Context<Self>) -> AnyElement {
        let mut body = v_flex();
        let Some(conn) = self.source.connection() else {
            return body.into_any_element();
        };
        body = body.child(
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
                    Button::new("disconnect")
                        .label(literal(&config["disconnect"]))
                        .disabled(self.busy())
                        .on_click(cx.listener(|s, _, w, cx| s.disconnect(w, cx))),
                ),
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
        }
        body.into_any_element()
    }

    pub(super) fn app_tools(&self, config: &Value, cx: &mut Context<Self>) -> AnyElement {
        let Some(active) = self.source.connection().cloned() else {
            return v_flex().into_any_element();
        };
        let mut body = v_flex().child(
            Toolbar::new("app-tools")
                .small()
                .flex_wrap()
                .content(Label::new(literal(&config["search"])))
                .content(
                    h_flex().flex_1().child(
                        Input::new(&self.inputs["apps_filter"])
                            .small()
                            .aria_label(literal(&config["search"]))
                            .cleanable(true),
                    ),
                )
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
                            .label(literal(&config["create"]))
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
        if self.server_form == Some("create") {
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

        body.into_any_element()
    }

    pub(super) fn app_list(&self, config: &Value, cx: &mut Context<Self>) -> AnyElement {
        let mut body = v_flex().min_w_0();
        let Some(conn) = self.source.connection() else {
            return body.into_any_element();
        };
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
                                .label(literal(&config["open"]))
                                .on_click(cx.listener(move |s, _, _, cx| {
                                    open(s.desk.clone(), dest.clone(), cx)
                                })),
                        ),
                    ),
            );
        }
        if count > 0 {
            body = body.child(Label::new(if query.trim().is_empty() {
                format!("{count} 款软件")
            } else {
                format!("匹配 {count} / {} 款", self.apps.len())
            }));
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
}

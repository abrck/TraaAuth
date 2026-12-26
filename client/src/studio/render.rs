use super::*;

impl Render for Studio {
    fn render(&mut self, w: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let locked = self.needs_login();
        let bindings = if locked {
            Rc::new(Commands::default())
        } else {
            self.commands.read(cx).clone()
        };
        let mut menus = h_flex().h_full().min_w_0();
        if !locked {
            menus = menus.child(
                h_flex()
                    .input_h(Size::XSmall)
                    .aspect_square()
                    .child(brand().w_full()),
            );
        }
        let name = if locked {
            self.login
                .as_ref()
                .and_then(|form| form.page.as_ref())
                .map_or("TraaAuth", |page| page.brand.as_str())
        } else {
            &bindings.brand
        };
        if !name.is_empty() {
            menus = menus.child(Label::new(name.to_owned()).truncate());
        }
        if matches!(self.source, Workspace::Workbench(_))
            || (matches!(self.source, Workspace::Disconnected)
                && !self.desk.borrow().history.servers.is_empty())
        {
            menus = menus.child(self.server_picker(cx));
        }
        for (index, (label, _)) in bindings.menus.iter().enumerate() {
            let commands = bindings.clone();
            let weak = cx.weak_entity();
            let label = SharedString::from(label.clone());
            menus = menus.child(
                Button::new(label.clone())
                    .ghost()
                    .small()
                    .label(label)
                    .dropdown_menu(move |mut menu, _, _| {
                        for &item in &commands.menus[index].1 {
                            let cmd = &commands.items[item];
                            let action: Option<Box<dyn Action>> = match cmd.id.as_str() {
                                "undo" => Some(Box::new(input::Undo)),
                                "redo" => Some(Box::new(input::Redo)),
                                "cut" => Some(Box::new(input::Cut)),
                                "copy" => Some(Box::new(input::Copy)),
                                "paste" => Some(Box::new(input::Paste)),
                                "find" => Some(Box::new(input::Search)),
                                _ => None,
                            };
                            if let Some(action) = action {
                                menu = menu.menu(cmd.title.clone(), action);
                                continue;
                            }
                            let weak = weak.clone();
                            let id = cmd.id.clone();
                            menu = menu.item(PopupMenuItem::new(cmd.title.clone()).on_click(
                                move |_, w, cx| {
                                    if let Some(view) = weak.upgrade() {
                                        view.update(cx, |s, cx| s.command(&id, w, cx))
                                    }
                                },
                            ));
                        }
                        menu
                    }),
            );
        }
        let mut tools = h_flex().when(
            !locked && self.documents.drafts.contains_key(&self.active),
            |v| {
                v.child(
                    Button::new("search")
                        .ghost()
                        .xsmall()
                        .icon(IconName::Search)
                        .accessibility_label("查找")
                        .tooltip("查找")
                        .on_click(cx.listener(|s, _, w, cx| {
                            if let Some(d) = s.documents.drafts.get(&s.active) {
                                d.text.update(cx, |t, cx| t.focus(w, cx));
                                w.dispatch_action(Box::new(input::Search), cx)
                            }
                        })),
                )
            },
        );
        for cmd in &bindings.items {
            let icon = match cmd.id.as_str() {
                "sidebar" if !self.focused => IconName::PanelLeft,
                "split_right" if self.tabs.len() > 1 && !self.focused => IconName::PanelRight,
                "focus" if self.focused => IconName::Minimize,
                "focus" => IconName::Maximize,
                _ => continue,
            };
            let id = cmd.id.clone();
            tools = tools.child(
                Button::new(SharedString::from(id.clone()))
                    .ghost()
                    .xsmall()
                    .icon(icon)
                    .accessibility_label(cmd.title.clone())
                    .tooltip(format!("{} · {}", cmd.title, cmd.keys))
                    .on_click(cx.listener(move |s, _, w, cx| s.command(&id, w, cx))),
            );
        }
        let name = match &self.source {
            Workspace::Disconnected => String::new(),
            Workspace::Workbench(conn) => format!("工作台 · {}", conn.url),
            Workspace::Maintenance(conn) => format!("服务器资源 · {}", conn.url),
            Workspace::Cloud(conn, _) => format!(
                "{} · {}",
                self.app["name"].as_str().unwrap_or_default(),
                conn.url
            ),
        };
        let middle = Label::new(name).min_w_0().truncate();
        let header = TitleBar::new()
            .border_b_0()
            .on_close_window(cx.listener(|s, _, w, cx| {
                if s.can_close(cx) {
                    w.remove_window()
                }
            }))
            .child(
                h_flex()
                    .w_full()
                    .h_full()
                    .justify_between()
                    .child(menus)
                    .child(middle)
                    .child(tools),
            );
        let mut root = v_flex().size_full().child(header).id("studio");
        if self.close_pending {
            root =
                root.child(
                    Toolbar::new("unsaved")
                        .small()
                        .flex_wrap()
                        .content(Label::new("有未保存的文件或软件设置"))
                        .content(h_flex().flex_1())
                        .child(Button::new("continue").small().label("取消关闭").on_click(
                            cx.listener(|s, _, _, cx| {
                                s.close_pending = false;
                                cx.notify()
                            }),
                        ))
                        .content(
                            Button::new("quit")
                                .small()
                                .danger()
                                .label("丢弃草稿并关闭")
                                .on_click(cx.listener(|s, _, w, cx| {
                                    if s.children_closed(cx) {
                                        w.remove_window()
                                    }
                                })),
                        ),
                );
        }
        if locked {
            let compact = w.bounds().size.width < w.rem_size() * 72.;
            return root
                .on_key_down(cx.listener(|s, e: &KeyDownEvent, w, cx| {
                    if e.keystroke.key == "escape" {
                        s.cancel_login(w, cx)
                    }
                }))
                .child(self.sign_in_surface(compact, cx))
                .into_any_element();
        }
        let weak = cx.weak_entity();
        let mut tabs = TabBar::new("documents")
            .small()
            .menu(self.tabs.len() > 3)
            .on_reorder(move |from, to, _, cx| {
                if let Some(view) = weak.upgrade() {
                    view.update(cx, |s, cx| {
                        if from < s.tabs.len() {
                            let tab = s.tabs.remove(from);
                            s.tabs.insert(to.min(s.tabs.len()), tab);
                            cx.notify();
                        }
                    })
                }
            })
            .folder()
            .children(self.tabs.iter().map(|tab| {
                let key = tab.clone();
                let title = self.title(tab, cx);
                Tab::new()
                    .label(title.clone())
                    .when(tab.starts_with('/'), |v| v.prefix(IconName::FileText))
                    .suffix(
                        Button::new(SharedString::from(format!("close-{key}")))
                            .ghost()
                            .xsmall()
                            .icon(IconName::Close)
                            .accessibility_label(format!("关闭 {title}"))
                            .tooltip(format!("关闭 {title}"))
                            .on_click(cx.listener(move |s, _, w, cx| {
                                cx.stop_propagation();
                                let prev = s.active.clone();
                                s.select(key.clone(), cx);
                                s.close(false, w, cx);
                                if !s.tabs.contains(&key) && s.tabs.contains(&prev) {
                                    s.select(prev, cx)
                                }
                            })),
                    )
            }))
            .selected_index(
                self.tabs
                    .iter()
                    .position(|t| t == &self.active)
                    .unwrap_or_default(),
            )
            .on_click(cx.listener(|s, i: &usize, w, cx| {
                if let Some(tab) = s.tabs.get(*i) {
                    s.select(tab.clone(), cx);
                    s.load_visible(w, cx)
                }
            }));
        let tab_action = if self
            .documents
            .drafts
            .get(&self.active)
            .is_some_and(|d| d.dirty(cx))
        {
            Some("save")
        } else if self
            .catalog
            .pages
            .iter()
            .any(|p| p.id == self.active && !p.path.is_empty())
        {
            Some("edit_page")
        } else {
            None
        };
        if let Some(action) = tab_action {
            // 命令文件损坏时仍能通过原生按钮修复并保存。
            let title = bindings
                .items
                .iter()
                .find(|c| c.id == action)
                .map(|c| c.title.clone())
                .unwrap_or_else(|| {
                    if action == "save" {
                        "保存".into()
                    } else {
                        "编辑此页".into()
                    }
                });
            let id = action.to_owned();
            tabs = tabs.suffix(
                Button::new("document-action")
                    .xsmall()
                    .ghost()
                    .icon(if id == "save" {
                        IconName::Check
                    } else {
                        IconName::FileText
                    })
                    .accessibility_label(title.clone())
                    .tooltip(title.clone())
                    .when(
                        id == "save" || w.bounds().size.width > w.rem_size() * 64.,
                        |b| b.label(title.clone()),
                    )
                    .when(id == "save", |b| b.primary())
                    .disabled(self.busy())
                    .on_click(cx.listener(move |s, _, w, cx| s.command(&id, w, cx))),
            );
        }
        let mut status = StatusBar::new().left(
            self.active
                .strip_prefix('/')
                .map(str::to_owned)
                .unwrap_or_else(|| self.title(&self.active, cx)),
        );
        if let Some(d) = self.documents.drafts.get(&self.active) {
            let pos = d.text.read(cx).cursor_position();
            let language = match self.active.rsplit('.').next().unwrap_or_default() {
                "lua" => "Lua",
                "json" => "JSON",
                "md" => "Markdown",
                "rs" => "Rust",
                "toml" => "TOML",
                _ => "纯文本",
            };
            if d.dirty(cx) {
                status = status.left("● 未保存")
            }
            status = status
                .right(format!(
                    "第 {} 行，第 {} 列",
                    pos.line + 1,
                    pos.character + 1
                ))
                .right(language)
                .right("UTF-8");
        }
        let compact = w.bounds().size.width < w.rem_size() * 72.
            || (!self.focused && matches!(self.comparison, Some((_, false))));
        let main = self.panel(&self.active, compact, cx);
        let content = if let Some((tab, down)) = &self.comparison
            && !self.focused
        {
            let split = if *down {
                v_resizable("rows")
            } else {
                h_resizable("columns")
            };
            split
                .child(resizable_panel().child(main))
                .child(resizable_panel().child(self.panel(tab, compact, cx)))
                .into_any_element()
        } else {
            main
        };
        let mut surface = v_flex()
            .flex_1()
            .h_full()
            .min_w_0()
            .when(!self.focused, |v| v.child(tabs));
        if let Some(label) = self.busy {
            surface = surface.child(
                Toolbar::new("loading")
                    .small()
                    .content(Spinner::new().small())
                    .content(Label::new(format!("{label}…"))),
            );
        }
        if !self.message.is_empty() {
            surface = surface.child(
                Toolbar::new("feedback")
                    .small()
                    .flex_wrap()
                    .content(Label::new(self.message.clone()).selectable(true))
                    .content(h_flex().flex_1())
                    .when(self.message == "草稿尚未保存", |v| {
                        v.child(
                            Button::new("discard")
                                .small()
                                .danger()
                                .label("丢弃草稿")
                                .on_click(cx.listener(|s, _, w, cx| s.close(true, w, cx))),
                        )
                    })
                    .child(
                        Button::new("dismiss-message")
                            .xsmall()
                            .ghost()
                            .icon(IconName::Close)
                            .accessibility_label("关闭提示")
                            .tooltip("关闭提示")
                            .on_click(cx.listener(|s, _, _, cx| {
                                s.message.clear();
                                cx.notify();
                            })),
                    ),
            );
        }
        if let Some((path, rename)) = &self.documents.resource_action {
            surface = surface.child(
                Toolbar::new("resource-change")
                    .small()
                    .flex_wrap()
                    .content(Label::new(if *rename {
                        format!("重命名 {path}")
                    } else if path.ends_with('/') && matches!(self.source, Workspace::Workbench(_))
                    {
                        format!("确认删除空目录 {path}？")
                    } else if path.ends_with('/') {
                        format!("确认删除目录 {path} 及其内容？")
                    } else {
                        format!("确认删除 {path}？")
                    }))
                    .when(*rename, |v| {
                        v.content(Label::new("新名称")).content(
                            h_flex().flex_1().child(
                                Input::new(&self.inputs["rename"])
                                    .small()
                                    .aria_label("新名称"),
                            ),
                        )
                    })
                    .content(
                        Button::new("apply-file")
                            .small()
                            .disabled(self.busy())
                            .when(!*rename, |v| v.danger())
                            .label(if *rename { "重命名" } else { "删除" })
                            .on_click(cx.listener(|s, _, w, cx| {
                                if let Some((path, rename)) = s.documents.resource_action.take() {
                                    let prefix = format!("/{path}");
                                    if s.tabs.iter().any(|t| {
                                        t == &prefix
                                            || path.ends_with('/') && t.starts_with(&prefix)
                                    }) {
                                        s.message = "请先关闭该资源的标签".into();
                                        cx.notify();
                                        return;
                                    }
                                    let source = s.source.clone();
                                    let new_name = rename.then(|| s.get("rename", cx));
                                    let code = matches!(source, Workspace::Cloud(..))
                                        && (path.ends_with(".lua")
                                            || path.ends_with('/')
                                            || new_name
                                                .as_ref()
                                                .is_some_and(|v| v.ends_with(".lua")));
                                    s.run_named(
                                        if rename {
                                            "正在重命名资源"
                                        } else {
                                            "正在删除资源"
                                        },
                                        w,
                                        cx,
                                        move || source.change(&path, new_name.as_deref()),
                                        move |s, _, w, cx| {
                                            if code {
                                                s.invalidate_management("")
                                            }
                                            s.reload(w, cx)
                                        },
                                    )
                                }
                            })),
                    )
                    .child(
                        Button::new("cancel-file")
                            .small()
                            .label("取消")
                            .on_click(cx.listener(|s, _, _, cx| {
                                s.documents.resource_action = None;
                                cx.notify()
                            })),
                    ),
            );
        }
        if let Some(req) = &self.confirm {
            surface = surface.child(
                Toolbar::new("confirm-action")
                    .small()
                    .flex_wrap()
                    .content(Label::new(req.label.clone()))
                    .content(h_flex().flex_1())
                    .content(
                        Button::new("accept")
                            .small()
                            .disabled(self.busy())
                            .primary()
                            .label("确认执行")
                            .on_click(cx.listener(|s, _, w, cx| s.execute(w, cx))),
                    )
                    .child(
                        Button::new("cancel")
                            .small()
                            .label("取消")
                            .on_click(cx.listener(|s, _, _, cx| {
                                s.confirm = None;
                                cx.notify()
                            })),
                    ),
            );
        }
        if !self.output.is_empty() {
            surface = surface.child(
                GroupBox::new()
                    .id("result")
                    .fill()
                    .title("执行结果")
                    .child(
                        Label::new(if self.output.chars().nth(220).is_some() {
                            format!("{}…", self.output.chars().take(220).collect::<String>())
                        } else {
                            self.output.clone()
                        })
                        .selectable(true),
                    )
                    .footer(
                        h_flex()
                            .child(
                                Button::new("dismiss-result")
                                    .small()
                                    .ghost()
                                    .label("关闭")
                                    .on_click(cx.listener(|s, _, _, cx| {
                                        s.output.clear();
                                        cx.notify()
                                    })),
                            )
                            .child(Button::new("copy").small().label("复制完整结果").on_click(
                                cx.listener(|s, _, _, cx| {
                                    cx.write_to_clipboard(ClipboardItem::new_string(
                                        s.output.clone(),
                                    ))
                                }),
                            )),
                    ),
            );
        }
        root.on_key_down(cx.listener(|s, e: &KeyDownEvent, w, cx| {
            let key = e.keystroke.unparse(OperatingSystem::Windows).to_lowercase();
            if e.keystroke.key == "escape" && !s.busy() {
                if s.confirm.take().is_some() {
                    cx.notify();
                    return;
                }
                if s.active == "servers"
                    && s.server_panel.is_none()
                    && s.source.connection().is_some()
                    && s.server_form.is_some()
                {
                    s.cancel_server_form(w, cx);
                    return;
                }
                let input = match s.active.as_str() {
                    "sessions" if s.session_tools_open => {
                        s.session_tools_open = false;
                        Some("sessions_filter")
                    }
                    "data" if s.data_editor_open => {
                        s.data_editor_open = false;
                        Some("data_filter")
                    }
                    _ => None,
                };
                if let Some(input) = input {
                    s.inputs[input].update(cx, |v, cx| v.focus(w, cx));
                    cx.notify();
                    return;
                }
            }
            if let Some(id) = s
                .commands
                .read(cx)
                .items
                .iter()
                .find(|c| !c.keys.is_empty() && c.keys.eq_ignore_ascii_case(&key))
                .map(|c| c.id.clone())
            {
                cx.stop_propagation();
                s.command(&id, w, cx)
            }
        }))
        .child(
            h_flex()
                .flex_1()
                .min_h_0()
                .items_stretch()
                .when(self.sidebar && !self.focused, |v| v.child(self.side(cx)))
                .child(surface.child(v_flex().flex_1().min_h_0().child(content))),
        )
        .when(!self.focused, |v| v.child(status))
        .into_any_element()
    }
}

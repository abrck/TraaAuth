use super::*;

impl Studio {
    pub(super) fn title(&self, tab: &str, cx: &App) -> String {
        if self.documents.images.contains_key(tab) {
            return tab.rsplit('/').next().unwrap_or_default().to_owned();
        }
        if let Some(d) = self.documents.drafts.get(tab) {
            format!(
                "{}{}",
                if d.dirty(cx) { "● " } else { "" },
                tab.rsplit('/').next().unwrap_or_default()
            )
        } else {
            self.catalog
                .pages
                .iter()
                .find(|p| p.id == tab)
                .map(|p| p.label.clone())
                .unwrap_or_default()
        }
    }
    pub(super) fn side(&self, cx: &mut Context<Self>) -> AnyElement {
        let modes = TabBar::new("mode")
            .w_full()
            .small()
            .segmented()
            .child(Tab::new().flex_1().label("管理"))
            .child(Tab::new().flex_1().label("资源"))
            .selected_index(usize::from(self.explorer))
            .on_click(cx.listener(|s, i: &usize, _, cx| {
                s.explorer = *i == 1;
                cx.notify()
            }));
        let mut bar = Sidebar::new("navigation").when(self.source.connection().is_some(), |v| {
            v.header(SidebarHeader::new().child(modes))
        });
        if self.explorer {
            let mut tree = SidebarMenu::new().children(self.tree("", cx));
            if self.documents.files.paths().is_empty() && !self.busy() && self.message.is_empty() {
                tree = tree.child(SidebarMenuItem::new("暂无资源").disable(true));
            }
            let weak = cx.weak_entity();
            let busy = self.busy();
            let can_create = self.documents.writable(&self.documents.dir);
            let maintenance = matches!(self.source, Workspace::Maintenance(_));
            let group = SidebarGroup::new(if maintenance {
                "服务器资源"
            } else {
                "资源管理器"
            })
            .suffix(move |_, _| {
                let mut actions = h_flex();
                for (id, label, icon) in [
                    ("file", "新建文件", IconName::Plus),
                    ("folder", "新建目录", IconName::FolderOpen),
                    ("refresh", "刷新", IconName::RefreshCw),
                ] {
                    let view = weak.clone();
                    actions = actions.child(
                        Button::new(id)
                            .ghost()
                            .xsmall()
                            .disabled(busy || (id != "refresh" && !can_create))
                            .icon(icon)
                            .accessibility_label(label)
                            .tooltip(label)
                            .on_click(move |_, w, cx| {
                                if let Some(view) = view.upgrade() {
                                    view.update(cx, |s, cx| {
                                        if id == "refresh" {
                                            s.reload(w, cx)
                                        } else {
                                            s.documents.creating = Some(id == "folder");
                                            s.inputs["file"].update(cx, |t, cx| t.focus(w, cx));
                                            cx.notify()
                                        }
                                    })
                                }
                            }),
                    );
                }
                actions.child(transfers::transfer_menu(weak.clone(), busy, maintenance))
            })
            .child(tree);
            bar = bar.child(group);
            let mut foot = v_flex().w_full();
            if let Some(folder) = self.documents.creating {
                let label = if folder {
                    "新建目录"
                } else {
                    "新建文件"
                };
                foot = foot
                    .child(Label::new(format!("{label} /{}", self.documents.dir)))
                    .child(Input::new(&self.inputs["file"]).small().aria_label(label))
                    .child(
                        h_flex()
                            .child(
                                Button::new("root")
                                    .small()
                                    .ghost()
                                    .label("根目录")
                                    .on_click(cx.listener(|s, _, _, cx| {
                                        s.documents.dir.clear();
                                        cx.notify()
                                    })),
                            )
                            .child(
                                Button::new("create-file")
                                    .small()
                                    .disabled(self.busy())
                                    .primary()
                                    .label("创建")
                                    .on_click(
                                        cx.listener(move |s, _, w, cx| s.create(folder, w, cx)),
                                    ),
                            )
                            .child(Button::new("cancel-create").small().label("取消").on_click(
                                cx.listener(|s, _, w, cx| {
                                    s.documents.creating = None;
                                    s.set("file", String::new(), w, cx);
                                    cx.notify()
                                }),
                            )),
                    );
            }
            for page in self
                .catalog
                .pages
                .iter()
                .filter(|p| matches!(p.component(), "modules" | "diagnostics"))
            {
                let id = page.id.clone();
                foot = foot.child(
                    Button::new(SharedString::from(id.clone()))
                        .ghost()
                        .small()
                        .icon(if id == "modules" {
                            IconName::FolderOpen
                        } else {
                            IconName::SquareTerminal
                        })
                        .label(page.label.clone())
                        .on_click(cx.listener(move |s, _, w, cx| {
                            s.navigate(id.clone(), w, cx);
                            s.explorer = true
                        })),
                );
            }
            bar = bar.footer(SidebarFooter::new().child(foot));
        } else {
            for (group, indices) in &self.catalog.groups {
                let menu = SidebarMenu::new().children(indices.iter().map(|&index| {
                    let p = &self.catalog.pages[index];
                    let id = p.id.clone();
                    let icon = match p.component() {
                        "connection" | "app_tools" | "app_list" => IconName::Network,
                        "explorer" => IconName::FolderOpen,
                        "preferences" | "settings" => IconName::Settings,
                        "recent" => IconName::LayoutDashboard,
                        "licenses" => IconName::GalleryVerticalEnd,
                        "sessions" => IconName::User,
                        "devices" => IconName::Cpu,
                        "audit" => IconName::FileText,
                        "data" => IconName::HardDrive,
                        "modules" => IconName::SquareTerminal,
                        "diagnostics" => IconName::TriangleAlert,
                        _ => IconName::LayoutDashboard,
                    };
                    SidebarMenuItem::new(p.label.clone())
                        .id(SharedString::from(format!("nav-{id}")))
                        .icon(icon)
                        .active(self.active == id)
                        .on_click(cx.listener(move |s, _, w, cx| s.navigate(id.clone(), w, cx)))
                }));
                bar = bar.child(SidebarGroup::new(group.clone()).child(menu));
            }
        }
        self.with_resource_drop(bar, cx)
    }
    pub(super) fn panel(&self, id: &str, compact: bool, cx: &mut Context<Self>) -> AnyElement {
        if let Some(image) = self.documents.images.get(id) {
            return v_flex()
                .size_full()
                .child(
                    img(image.clone())
                        .min_h_0()
                        .flex_1()
                        .w_full()
                        .object_fit(ObjectFit::Contain),
                )
                .into_any_element();
        }
        if let Some(d) = self.documents.drafts.get(id) {
            return v_flex()
                .size_full()
                .child(
                    Editor::new(&d.text)
                        .disabled(!self.documents.writable(&id[1..]))
                        .appearance(false)
                        .aria_label(id.to_owned())
                        .size_full(),
                )
                .into_any_element();
        }
        let Some(page) = self.catalog.pages.iter().find(|p| p.id == id) else {
            return v_flex()
                .when(!self.busy(), |v| {
                    v.child(
                        Button::new("retry-workspace")
                            .small()
                            .icon(IconName::RefreshCw)
                            .label("重新加载工作台")
                            .on_click(cx.listener(|s, _, w, cx| s.reload(w, cx))),
                    )
                })
                .into_any_element();
        };
        if id == "servers"
            && matches!(self.source, Workspace::Workbench(_))
            && let Some(tool) = self.server_panel
        {
            return self.server_tool(tool, cx);
        }
        let component = page.component();
        if component == "licenses" && page.blocks.len() == 1 {
            return self.block(id, &page.blocks[0], compact, cx);
        }
        let mut body = GroupBox::new().id(SharedString::from(format!("content-{id}")));
        body = match component {
            "software" => body.outline(),
            "explorer" => body,
            _ => body.fill(),
        };
        for block in page.blocks.iter() {
            body =
                body.child(match block["kind"].as_str().unwrap_or_default() {
                    "explorer" => {
                        let maintenance = matches!(self.source, Workspace::Maintenance(_));
                        Empty::new().header(
                        EmptyHeader::new()
                            .title(EmptyTitle::new().child(page.label.clone()))
                            .description(EmptyDescription::new().child(if maintenance {
                                "模板只影响新软件。核心需重启或重建服务，原生源码需构建并发布桌面包。SDK 只读。"
                            } else {
                                "从资源树打开文件，或拖入文件和文件夹。"
                            })),
                    ).when(!self.explorer || !self.sidebar || self.focused, |v| {
                        v.content(EmptyContent::new().child(
                            Button::new("show-files").small().icon(IconName::FolderOpen)
                                .label("显示资源树")
                                .on_click(cx.listener(|s, _, w, cx| s.command("explorer", w, cx)))
                        ))
                    }).into_any_element()
                    }
                    "preferences" => GroupBox::new()
                        .id("appearance")
                        .title("颜色主题")
                        .child(
                            TabBar::new("theme")
                                .small()
                                .segmented()
                                .child(Tab::new().prefix(IconName::Sun).label("浅色"))
                                .child(Tab::new().prefix(IconName::Moon).label("深色"))
                                .selected_index(usize::from(cx.theme().is_dark()))
                                .on_click(cx.listener(|s, i: &usize, w, cx| {
                                    let dark = *i == 1;
                                    Theme::change(
                                        if dark {
                                            ThemeMode::Dark
                                        } else {
                                            ThemeMode::Light
                                        },
                                        Some(w),
                                        cx,
                                    );
                                    s.desk.borrow_mut().history.dark = Some(dark);
                                    persist(&s.desk, cx);
                                })),
                        )
                        .into_any_element(),
                    _ => self.block(id, block, compact, cx),
                })
        }
        v_flex()
            .size_full()
            .min_w_0()
            .child(body.flex_shrink_0())
            .overflow_y_scrollbar()
            .id(SharedString::from(format!("page-{id}")))
            .into_any_element()
    }
}

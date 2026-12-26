use super::*;
use crate::workspace::{Import, parent_dir};
use gpui_kit::component::menu::PopupMenu;

fn import_options(mut menu: PopupMenu, view: &WeakEntity<Studio>, dir: &str) -> PopupMenu {
    for (folder, label) in [(false, "导入文件"), (true, "导入文件夹")] {
        let target = dir.to_owned();
        let weak = view.clone();
        menu = menu.item(PopupMenuItem::new(label).on_click(move |_, w, cx| {
            if let Some(view) = weak.upgrade() {
                view.update(cx, |s, cx| s.pick_import(folder, target.clone(), w, cx));
            }
        }));
    }
    menu
}

pub(super) fn transfer_menu(
    weak: WeakEntity<Studio>,
    busy: bool,
    maintenance: bool,
) -> impl IntoElement {
    Button::new("resource-transfer")
        .ghost()
        .xsmall()
        .disabled(busy)
        .icon(IconName::Ellipsis)
        .tooltip("更多资源操作")
        .accessibility_label("更多资源操作")
        .dropdown_menu(move |mut menu, _, cx| {
            let Some(view) = weak.upgrade() else {
                return menu;
            };
            let s = view.read(cx);
            if !maintenance {
                menu = import_options(menu, &weak, &s.documents.dir);
            }
            if let Some(path) = s.active.strip_prefix('/') {
                menu = export_option(menu, &weak, path);
            }
            let target = weak.clone();
            menu.item(
                PopupMenuItem::new("返回根目录")
                    .disabled(s.documents.dir.is_empty())
                    .on_click(move |_, _, cx| {
                        if let Some(view) = target.upgrade() {
                            view.update(cx, |s, cx| {
                                s.documents.dir.clear();
                                cx.notify()
                            });
                        }
                    }),
            )
        })
}

fn export_option(menu: PopupMenu, weak: &WeakEntity<Studio>, path: &str) -> PopupMenu {
    let weak = weak.clone();
    let path = path.to_owned();
    menu.item(PopupMenuItem::new("导出文件").on_click(move |_, w, cx| {
        if let Some(view) = weak.upgrade() {
            view.update(cx, |s, cx| s.export_resource(path.clone(), w, cx));
        }
    }))
}

pub(super) fn resource_menu(
    mut menu: PopupMenu,
    weak: &WeakEntity<Studio>,
    path: &str,
    maintenance: bool,
    w: &mut Window,
    cx: &mut App,
) -> PopupMenu {
    let Some(view) = weak.upgrade() else {
        return menu;
    };
    let state = view.read(cx);
    let folder = path.ends_with('/');
    let dirs = std::iter::once("")
        .chain(
            state
                .documents
                .files
                .paths()
                .iter()
                .filter(|p| p.ends_with('/'))
                .map(String::as_str),
        )
        .filter(|p| *p != parent_dir(path) && !(folder && p.starts_with(path)))
        .filter(|p| !maintenance || p.split('/').next() == path.split('/').next())
        .map(str::to_owned)
        .collect::<Vec<_>>();
    if state.documents.movable(path) && !dirs.is_empty() {
        let destinations = PopupMenu::build(w, cx, |mut list, _, _| {
            for dir in dirs {
                let path = path.to_owned();
                let weak = weak.clone();
                let label = if dir.is_empty() {
                    "根目录".into()
                } else {
                    dir.clone()
                };
                list = list.item(PopupMenuItem::new(label).on_click(move |_, w, cx| {
                    if let Some(view) = weak.upgrade() {
                        view.update(cx, |s, cx| {
                            s.move_resource(path.clone(), dir.clone(), w, cx)
                        });
                    }
                }));
            }
            list.scrollable(true)
        });
        menu = menu.item(PopupMenuItem::submenu("移动到", destinations));
    }
    if !folder {
        menu = export_option(menu, weak, path);
    } else if !maintenance {
        menu = import_options(menu, weak, path);
    }
    menu
}

pub(super) fn drop_target(
    row: SidebarMenuItem,
    path: &str,
    view: WeakEntity<Studio>,
) -> SidebarMenuItem {
    let parent = if path.ends_with('/') {
        path
    } else {
        parent_dir(path)
    }
    .to_owned();
    row.suffix(move |_, _| {
        let view = view.clone();
        let dir = parent.clone();
        h_flex().absolute().top_0().left_0().size_full().on_drop(
            move |paths: &ExternalPaths, w, cx| {
                cx.stop_propagation();
                if let Some(view) = view.upgrade() {
                    view.update(cx, |s, cx| {
                        s.start_import(dir.clone(), paths.paths().to_vec(), w, cx)
                    });
                }
            },
        )
    })
}

impl Studio {
    pub(super) fn with_resource_drop(
        &self,
        bar: impl IntoElement,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        if !self.explorer || matches!(self.source, Workspace::Maintenance(_)) {
            return bar.into_any_element();
        }
        h_flex()
            .h_full()
            .flex_shrink_0()
            .child(bar)
            .on_drop(cx.listener(|s, paths: &ExternalPaths, w, cx| {
                s.start_import(s.documents.dir.clone(), paths.paths().to_vec(), w, cx)
            }))
            .into_any_element()
    }

    fn move_resource(
        &mut self,
        path: String,
        parent: String,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let prefix = format!("/{path}");
        if self
            .tabs
            .iter()
            .any(|k| k == &prefix || path.ends_with('/') && k.starts_with(&prefix))
        {
            self.message = "请先关闭该资源及其子项的标签".into();
            cx.notify();
            return;
        }
        let source = self.source.clone();
        let changes_code = matches!(source, Workspace::Cloud(..))
            && (path.ends_with(".lua") || path.ends_with('/'));
        self.run_named(
            "正在移动资源",
            w,
            cx,
            move || {
                source.move_to(&path, &parent)?;
                Ok(parent)
            },
            move |s, parent, w, cx| {
                if changes_code {
                    s.invalidate_management("");
                }
                s.documents.dir = parent;
                s.reload(w, cx)
            },
        );
    }

    fn pick_import(
        &mut self,
        folder: bool,
        parent: String,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let origin = self.source.clone();
        let choice = cx.prompt_for_paths(PathPromptOptions {
            files: !folder,
            directories: folder,
            multiple: true,
            prompt: Some(
                if folder {
                    "导入文件夹"
                } else {
                    "导入文件"
                }
                .into(),
            ),
        });
        cx.spawn_in(w, async move |weak, cx| {
            let picked = choice
                .await
                .map_err(|e| e.to_string())
                .and_then(|r| r.map_err(|e| e.to_string()));
            if let Some(view) = weak.upgrade()
                && let Err(e) = cx.update(|w, cx| {
                    view.update(cx, |s, cx| match picked {
                        Ok(Some(paths)) if s.source == origin => {
                            s.start_import(parent, paths, w, cx)
                        }
                        Ok(Some(_)) => {}
                        Ok(None) => {}
                        Err(e) => {
                            s.message = e;
                            cx.notify()
                        }
                    })
                })
            {
                eprintln!("导入窗口已关闭，{e}");
            }
        })
        .detach();
    }

    fn start_import(
        &mut self,
        parent: String,
        paths: Vec<PathBuf>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let source = self.source.clone();
        self.run_named(
            "正在检查导入文件",
            w,
            cx,
            move || source.plan_import(&parent, &paths),
            |s, (items, skipped), w, cx| {
                if !items.iter().any(Import::replaces_file) {
                    s.import_files(items, skipped, w, cx);
                    return;
                }
                let origin = s.source.clone();
                cx.spawn_in(w, async move |weak, cx| {
                    let mut accepted = Vec::new();
                    let mut skipped = skipped;
                    for item in items {
                        if item.replaces_file() {
                            let Ok(prompt) = cx.update(|w, cx| {
                                w.prompt(
                                    PromptLevel::Warning,
                                    &format!("替换已有文件 {}？", item.path),
                                    Some("替换将覆盖已保存的内容。取消会停止整个导入。"),
                                    &[
                                        PromptButton::Other("替换".into()),
                                        PromptButton::Other("跳过".into()),
                                        PromptButton::Cancel("取消".into()),
                                    ],
                                    cx,
                                )
                            }) else {
                                return;
                            };
                            match prompt.await {
                                Ok(0) => {}
                                Ok(1) => {
                                    skipped += 1;
                                    continue;
                                }
                                _ => return,
                            }
                        }
                        accepted.push(item);
                    }
                    if let Some(view) = weak.upgrade()
                        && let Err(e) = cx.update(|w, cx| {
                            view.update(cx, |s, cx| {
                                if s.source == origin {
                                    s.import_files(accepted, skipped, w, cx)
                                }
                            })
                        })
                    {
                        eprintln!("导入窗口已关闭，{e}");
                    }
                })
                .detach()
            },
        );
    }

    fn import_files(
        &mut self,
        items: Vec<Import>,
        skipped: usize,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Some(item) = items.iter().find(|item| {
            self.tabs
                .iter()
                .any(|t| t.strip_prefix('/') == Some(item.path.as_str()))
        }) {
            self.message = format!("请先关闭 {} 的标签，再重新导入", item.path);
            cx.notify();
            return;
        }
        if items.is_empty() {
            self.message = format!("没有需要导入的资源，已跳过 {skipped} 项");
            cx.notify();
            return;
        }
        let source = self.source.clone();
        self.run_named(
            "正在导入资源",
            w,
            cx,
            move || {
                let mut summary = None;
                let mut changed_code = false;
                for (i, item) in items.iter().enumerate() {
                    match source.import(item) {
                        Ok(Some(app)) => summary = Some(app),
                        Ok(None) => {}
                        Err(e) => {
                            return Ok((
                                summary,
                                changed_code,
                                Err(format!("已导入 {i} 项，导入 {} 失败，{e}", item.path)),
                            ));
                        }
                    }
                    changed_code |= item.path.ends_with(".lua");
                }
                Ok((
                    summary,
                    changed_code,
                    Ok(format!("已导入 {} 项，已跳过 {skipped} 项", items.len())),
                ))
            },
            |s, (summary, changed_code, result), w, cx| {
                if let Some(app) = summary {
                    s.apply_summary(app, w, cx)
                }
                if changed_code && matches!(s.source, Workspace::Cloud(..)) {
                    s.invalidate_management("");
                }
                s.reload(w, cx);
                match result {
                    Ok(message) => s.message = message,
                    Err(error) => s.output = error,
                }
            },
        );
    }

    fn export_resource(&mut self, path: String, w: &mut Window, cx: &mut Context<Self>) {
        let Some(dir) = self.export_dir(cx) else {
            return;
        };
        let picker = cx.prompt_for_new_path(&dir, path.rsplit('/').next());
        let source = self.source.clone();
        cx.spawn_in(w, async move |weak, cx| {
            let choice = picker
                .await
                .map_err(|e| e.to_string())
                .and_then(|r| r.map_err(|e| e.to_string()));
            if let Some(view) = weak.upgrade()
                && let Err(e) = cx.update(|w, cx| {
                    view.update(cx, |s, cx| match choice {
                        Ok(Some(_)) if s.source != source => {}
                        Ok(Some(dest)) => s.run_named(
                            "正在导出文件",
                            w,
                            cx,
                            move || source.export_file(&path, &dest),
                            |s, (), _, _| s.message = "已导出保存的文件".into(),
                        ),
                        Ok(None) => {}
                        Err(e) => {
                            s.message = e;
                            cx.notify()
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

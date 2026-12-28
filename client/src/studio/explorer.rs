use super::*;
use crate::workspace::{Import, parent_dir};
use gpui_kit::component::{
    Disableable, IconName, Sizable, WindowExt,
    button::*,
    empty::{Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle},
    input::{self, Editor, EditorState, Input, InputState},
    label::Label,
    menu::{DropdownMenu, PopupMenu, PopupMenuItem},
    sidebar::*,
    status_bar::StatusBar,
    tab::{Tab, TabBar},
};
use serde_json::Value;
use std::sync::Arc;

pub(super) fn image_format(path: &str) -> Option<ImageFormat> {
    let ext = path
        .rsplit('.')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    match ext.as_str() {
        "png" => Some(ImageFormat::Png),
        "jpg" | "jpeg" => Some(ImageFormat::Jpeg),
        "gif" => Some(ImageFormat::Gif),
        "webp" => Some(ImageFormat::Webp),
        "bmp" => Some(ImageFormat::Bmp),
        "ico" => Some(ImageFormat::Ico),
        _ => None,
    }
}

pub(crate) struct ExplorerInputs {
    pub(super) file: Entity<InputState>,
}

impl ExplorerInputs {
    pub(super) fn new(w: &mut Window, cx: &mut Context<Studio>) -> Self {
        Self {
            file: cx.new(|cx| InputState::new(w, cx)),
        }
    }
}

pub(super) struct SavedText {
    pub(super) original: String,
    normalized: Option<String>,
}

impl SavedText {
    fn new(original: String) -> Self {
        let normalized = original
            .contains("\r\n")
            .then(|| original.replace("\r\n", "\n"));
        Self {
            original,
            normalized,
        }
    }
    fn editor_text(&self) -> &str {
        self.normalized.as_deref().unwrap_or(&self.original)
    }
}

pub(super) struct Draft {
    pub(super) text: Entity<EditorState>,
    pub(super) saved: SavedText,
    _subscription: Subscription,
}

impl Draft {
    pub(super) fn dirty(&self, cx: &App) -> bool {
        self.text.read(cx).value().as_ref() != self.saved.editor_text()
    }
}

#[derive(Clone)]
pub(super) enum Creating {
    File,
    Folder,
    Rename(String),
}

#[derive(Default)]
pub(super) struct ResourceTree {
    paths: Vec<String>,
    children: HashMap<String, Vec<usize>>,
}

impl ResourceTree {
    fn new(paths: Vec<String>) -> Self {
        let mut children = HashMap::<String, Vec<usize>>::new();
        for (index, path) in paths.iter().enumerate() {
            let parent = parent_dir(path);
            children.entry(parent.to_owned()).or_default().push(index);
        }
        Self { paths, children }
    }
    #[cfg(test)]
    pub(super) fn contains(&self, path: &str) -> bool {
        self.paths
            .binary_search_by(|p| p.as_str().cmp(path))
            .is_ok()
    }
    pub(super) fn paths(&self) -> &[String] {
        &self.paths
    }
    fn children(&self, parent: &str) -> impl Iterator<Item = &str> {
        self.children
            .get(parent)
            .into_iter()
            .flatten()
            .map(|&index| self.paths[index].as_str())
    }
}

#[derive(Default)]
pub(crate) struct Documents {
    pub(super) access: Option<crate::workspace::MaintenanceAccess>,
    pub(super) files: ResourceTree,
    pub(super) images: HashMap<String, Arc<Image>>,
    /// 正在读取的页面图片，同一路径不重复请求。
    pub(super) pending_images: std::collections::HashSet<String>,
    pub(super) dir: String,
    pub(super) drafts: HashMap<String, Draft>,
    /// 正在保存的文档路径，完成前不重复提交同一文件的保存。
    pub(super) saving: std::collections::HashSet<String>,
    pub(super) creating: Option<Creating>,
}

impl From<Vec<String>> for ResourceTree {
    fn from(paths: Vec<String>) -> Self {
        Self::new(paths)
    }
}

impl Documents {
    /// 标记文档开始保存；同一文档已在保存时返回 false。
    pub(super) fn start_saving(&mut self, key: &str) -> bool {
        self.saving.insert(key.to_owned())
    }
    pub(super) fn finish_saving(&mut self, key: &str) {
        self.saving.remove(key);
    }
    pub(super) fn writable(&self, path: &str) -> bool {
        self.access
            .as_ref()
            .is_none_or(|access| access.writable(path))
    }
    pub(super) fn movable(&self, path: &str) -> bool {
        self.access
            .as_ref()
            .is_none_or(|access| access.movable(path))
    }
    pub(super) fn has_drafts(&self, cx: &App) -> bool {
        self.drafts.values().any(|draft| draft.dirty(cx))
    }
}

pub(super) fn explorer_view(
    s: &Studio,
    entity: &Entity<Studio>,
    cx: &mut Context<Studio>,
) -> AnyElement {
    let maintenance = matches!(s.source, Workspace::Maintenance(_));
    let mut layout = h_flex()
        .size_full()
        .min_h_0()
        .items_stretch()
        .gap_3()
        .child(sidebar_panel(s, entity, cx))
        .child(editor_panel(s, entity, cx));
    if !maintenance {
        let entity2 = entity.clone();
        layout = layout.on_drop(move |paths: &ExternalPaths, w, cx| {
            cx.stop_propagation();
            let (entity, paths) = (entity2.clone(), paths.paths().to_vec());
            entity.update(cx, |s, cx| {
                s.start_import(s.documents.dir.clone(), paths, w, cx)
            });
        });
    }
    layout.into_any_element()
}

fn sidebar_panel(s: &Studio, entity: &Entity<Studio>, cx: &mut Context<Studio>) -> AnyElement {
    let maintenance = matches!(s.source, Workspace::Maintenance(_));
    let busy = s.inflight > 0;
    let can_create = s.documents.writable(&s.documents.dir);
    let weak = entity.downgrade();
    let mut actions = h_flex();
    for (id, label, icon) in [
        ("file", "新建文件", IconName::Plus),
        ("folder", "新建目录", IconName::FolderOpen),
        ("refresh", "刷新", IconName::RefreshCw),
    ] {
        let weak = weak.clone();
        actions = actions.child(
            Button::new(id)
                .ghost()
                .xsmall()
                .disabled(busy || (id != "refresh" && !can_create))
                .icon(icon)
                .accessibility_label(label)
                .tooltip(label)
                .on_click(move |_, w, cx| {
                    if let Some(view) = weak.upgrade() {
                        view.update(cx, |s, cx| {
                            if id == "refresh" {
                                s.reload_scope(w, cx);
                            } else {
                                s.begin_creating(
                                    if id == "folder" {
                                        Some(Creating::Folder)
                                    } else {
                                        Some(Creating::File)
                                    },
                                    w,
                                    cx,
                                );
                            }
                        });
                    }
                }),
        );
    }
    actions = actions.child(transfer_menu(entity.downgrade(), busy, maintenance));
    let mut menu = SidebarMenu::new().children(tree(s, "", entity));
    if s.documents.files.paths().is_empty() {
        menu = menu.child(SidebarMenuItem::new("暂无资源").disable(true));
    }
    let mut foot = v_flex().w_full().gap_1();
    if let Some(creating) = &s.documents.creating {
        let (title, confirm_label) = match creating {
            Creating::File => (format!("新建文件 /{}", s.documents.dir), "创建"),
            Creating::Folder => (format!("新建目录 /{}", s.documents.dir), "创建"),
            Creating::Rename(path) => (format!("重命名 {path}"), "重命名"),
        };
        let rename = matches!(creating, Creating::Rename(_));
        let weak = entity.downgrade();
        let weak_cancel = entity.downgrade();
        foot = foot
            .child(
                Label::new(title)
                    .text_color(cx.theme().muted_foreground)
                    .text_sm(),
            )
            .child(
                Input::new(&s.explorer_inputs.file)
                    .small()
                    .aria_label("名称"),
            )
            .child(
                h_flex()
                    .gap_1()
                    .when(!rename, |row| {
                        let weak = weak.clone();
                        row.child(
                            Button::new("root-dir")
                                .small()
                                .ghost()
                                .label("根目录")
                                .on_click(move |_, _, cx| {
                                    if let Some(view) = weak.upgrade() {
                                        view.update(cx, |s, cx| {
                                            s.documents.dir.clear();
                                            cx.notify();
                                        });
                                    }
                                }),
                        )
                    })
                    .child(
                        Button::new("apply-creating")
                            .small()
                            .primary()
                            .disabled(busy)
                            .label(confirm_label)
                            .on_click(move |_, w, cx| {
                                if let Some(view) = weak.upgrade() {
                                    view.update(cx, |s, cx| s.apply_creating(w, cx));
                                }
                            }),
                    )
                    .child(
                        Button::new("cancel-creating")
                            .small()
                            .label("取消")
                            .on_click(move |_, _, cx| {
                                if let Some(view) = weak_cancel.upgrade() {
                                    view.update(cx, |s, cx| {
                                        s.documents.creating = None;
                                        cx.notify();
                                    });
                                }
                            }),
                    ),
            );
    }
    let header = SidebarHeader::new().child(actions);
    let group = SidebarGroup::new(if maintenance {
        "服务器资源"
    } else {
        "资源管理器"
    })
    .suffix(move |_, _| {
        let weak = weak.clone();
        Button::new("new-file-suffix")
            .ghost()
            .xsmall()
            .icon(IconName::Plus)
            .accessibility_label("新建文件")
            .tooltip("新建文件")
            .disabled(!can_create)
            .on_click(move |_, w, cx| {
                if let Some(view) = weak.upgrade() {
                    view.update(cx, |s, cx| s.begin_creating(Some(Creating::File), w, cx));
                }
            })
    })
    .child(menu);
    Sidebar::new("explorer")
        .header(header)
        .child(group)
        .footer(SidebarFooter::new().child(foot))
        .into_any_element()
}

fn editor_panel(s: &Studio, entity: &Entity<Studio>, cx: &mut Context<Studio>) -> AnyElement {
    let active = s.doc_active.clone();
    let mut panel = v_flex().flex_1().min_w_0().min_h_0();
    if !s.doc_tabs.is_empty() {
        let weak = entity.downgrade();
        let tabs = s.doc_tabs.clone();
        let active_now = active.clone();
        let mut tab_bar = TabBar::new("documents").small().selected_index(
            tabs.iter()
                .position(|tab| *tab == active_now)
                .unwrap_or_default(),
        );
        for tab in &tabs {
            let key = tab.clone();
            let title = document_title(tab);
            let dirty = s
                .documents
                .drafts
                .get(tab)
                .is_some_and(|draft| draft.dirty(cx));
            let weak_close = weak.clone();
            let key_close = key.clone();
            let tab_title = title.clone();
            tab_bar = tab_bar.child(
                Tab::new()
                    .label(if dirty { format!("● {title}") } else { title })
                    .prefix(IconName::FileText)
                    .suffix(
                        Button::new(SharedString::from(format!("close-doc-{key}")))
                            .ghost()
                            .xsmall()
                            .icon(IconName::Close)
                            .accessibility_label(format!("关闭 {tab_title}"))
                            .tooltip(format!("关闭 {tab_title}"))
                            .on_click(move |_, w, cx| {
                                cx.stop_propagation();
                                if let Some(view) = weak_close.upgrade() {
                                    let key = key_close.clone();
                                    view.update(cx, |s, cx| s.close_document(key, false, w, cx));
                                }
                            }),
                    ),
            );
        }
        tab_bar = tab_bar.on_click(cx.listener(|s, index: &usize, _, cx| {
            if let Some(tab) = s.doc_tabs.get(*index).cloned() {
                s.doc_active = tab;
                cx.notify();
            }
        }));
        if s.documents
            .drafts
            .get(&active)
            .is_some_and(|draft| draft.dirty(cx))
        {
            tab_bar = tab_bar.suffix(
                Button::new("save-document")
                    .xsmall()
                    .primary()
                    .icon(IconName::Check)
                    .label("保存")
                    .accessibility_label("保存")
                    .tooltip("保存")
                    .on_click(move |_, w, cx| {
                        if let Some(view) = weak.upgrade() {
                            view.update(cx, |s, cx| s.save_document(w, cx));
                        }
                    }),
            );
        }
        panel = panel.child(tab_bar);
    }
    let body =
        if let Some(image) = s.documents.images.get(&active) {
            v_flex()
                .flex_1()
                .min_h_0()
                .items_center()
                .justify_center()
                .child(
                    img(image.clone())
                        .max_h_full()
                        .max_w_full()
                        .object_fit(ObjectFit::Contain),
                )
                .into_any_element()
        } else if let Some(draft) = s.documents.drafts.get(&active) {
            let path = active.strip_prefix('/').unwrap_or(&active);
            v_flex()
                .flex_1()
                .min_h_0()
                .child(
                    Editor::new(&draft.text)
                        .disabled(!s.documents.writable(path))
                        .appearance(false)
                        .aria_label(active.clone())
                        .size_full(),
                )
                .into_any_element()
        } else {
            Empty::new()
                .flex_1()
                .header(
                    EmptyHeader::new()
                        .title(EmptyTitle::new().child("资源"))
                        .description(
                            EmptyDescription::new()
                                .child("从资源树打开文件，或把文件和文件夹拖到资源树上。"),
                        ),
                )
                .content(
                    EmptyContent::new().child(
                        Button::new("new-file-empty")
                            .small()
                            .icon(IconName::Plus)
                            .label("新建文件")
                            .disabled(!s.documents.writable(&s.documents.dir))
                            .on_click(cx.listener(|s, _, w, cx| {
                                s.begin_creating(Some(Creating::File), w, cx)
                            })),
                    ),
                )
                .into_any_element()
        };
    panel = panel.child(body);
    if let Some(draft) = s.documents.drafts.get(&active) {
        let position = draft.text.read(cx).cursor_position();
        let language = match active.rsplit('.').next().unwrap_or_default() {
            "lua" => "Lua",
            "json" => "JSON",
            "md" => "Markdown",
            "rs" => "Rust",
            "toml" => "TOML",
            _ => "纯文本",
        };
        let mut status =
            StatusBar::new().left(active.strip_prefix('/').unwrap_or(&active).to_owned());
        if draft.dirty(cx) {
            status = status.left("未保存");
        }
        panel = panel.child(
            status
                .right(format!(
                    "第 {} 行，第 {} 列",
                    position.line + 1,
                    position.character + 1
                ))
                .right(language)
                .right("UTF-8"),
        );
    }
    panel.into_any_element()
}

fn document_title(tab: &str) -> String {
    tab.rsplit('/').next().unwrap_or_default().to_owned()
}

fn tree(s: &Studio, parent: &str, entity: &Entity<Studio>) -> Vec<SidebarMenuItem> {
    let maintenance = matches!(s.source, Workspace::Maintenance(_));
    s.documents
        .files
        .children(parent)
        .map(|path| {
            let path = path.to_owned();
            let name = path[parent.len()..].trim_end_matches('/').to_owned();
            let folder = path.ends_with('/');
            let item = path.clone();
            let target = item.clone();
            let movable = s.documents.movable(&path);
            let weak = entity.downgrade();
            let menu_path = path.clone();
            let mut row = SidebarMenuItem::new(name)
                .id(SharedString::from(item.clone()))
                .context_menu(move |mut menu, w, cx| {
                    let weak_menu = weak.clone();
                    let rename_target = target.clone();
                    menu = menu.item(PopupMenuItem::new("重命名").disabled(!movable).on_click(
                        move |_, w, cx| {
                            if let Some(view) = weak_menu.upgrade() {
                                let target = rename_target.clone();
                                view.update(cx, |s, cx| {
                                    let name = target
                                        .trim_end_matches('/')
                                        .rsplit('/')
                                        .next()
                                        .unwrap_or_default()
                                        .to_owned();
                                    s.explorer_inputs
                                        .file
                                        .update(cx, |input, cx| input.set_value(name, w, cx));
                                    s.begin_creating(Some(Creating::Rename(target.clone())), w, cx);
                                });
                            }
                        },
                    ));
                    let weak_delete = weak.clone();
                    let delete_target = menu_path.clone();
                    menu = menu.item(PopupMenuItem::new("删除").disabled(!movable).on_click(
                        move |_, w, cx| {
                            if let Some(view) = weak_delete.upgrade() {
                                let target = delete_target.clone();
                                view.update(cx, |s, cx| s.confirm_delete(target, w, cx));
                            }
                        },
                    ));
                    resource_menu(menu, &weak, &menu_path, maintenance, w, cx)
                })
                .icon(if folder {
                    IconName::Folder
                } else {
                    IconName::FileText
                })
                .active(if folder {
                    s.documents.dir == path
                } else {
                    s.doc_active.strip_prefix('/') == Some(path.as_str())
                });
            let weak_open = entity.downgrade();
            row = row.on_click(move |_, w, cx| {
                if let Some(view) = weak_open.upgrade() {
                    let item = item.clone();
                    view.update(cx, |s, cx| s.edit_file(item.clone(), None, w, cx));
                }
            });
            if !maintenance {
                let parent_dir = if folder {
                    path.clone()
                } else {
                    parent_dir(&path).to_owned()
                };
                let weak_drop = entity.downgrade();
                row = row.suffix(move |_, _| {
                    let weak = weak_drop.clone();
                    let dir = parent_dir.clone();
                    h_flex().absolute().top_0().left_0().size_full().on_drop(
                        move |paths: &ExternalPaths, w, cx| {
                            cx.stop_propagation();
                            if let Some(view) = weak.upgrade() {
                                let (paths, dir) = (paths.paths().to_vec(), dir.clone());
                                view.update(cx, |s, cx| s.start_import(dir.clone(), paths, w, cx));
                            }
                        },
                    )
                });
            }
            if folder {
                row = row
                    .default_open(
                        s.doc_active.trim_start_matches('/').starts_with(&path)
                            || matches!(path.as_str(), "backend/" | "commands/"),
                    )
                    .click_to_toggle(true)
                    .children(tree(s, &path, entity));
            }
            row
        })
        .collect()
}

fn transfer_menu(weak: WeakEntity<Studio>, busy: bool, maintenance: bool) -> AnyElement {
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
            let (dir, active, maintenance_now) = view.read_with(cx, |s, _| {
                (
                    s.documents.dir.clone(),
                    s.doc_active.strip_prefix('/').map(str::to_owned),
                    matches!(s.source, Workspace::Maintenance(_)),
                )
            });
            if !maintenance && !maintenance_now {
                for (folder, label) in [(false, "导入文件"), (true, "导入文件夹")] {
                    let weak = weak.clone();
                    let target = dir.clone();
                    menu = menu.item(PopupMenuItem::new(label).on_click(move |_, w, cx| {
                        if let Some(view) = weak.upgrade() {
                            let target = target.clone();
                            view.update(cx, |s, cx| s.pick_import(folder, target.clone(), w, cx));
                        }
                    }));
                }
            }
            if let Some(path) = active {
                let weak = weak.clone();
                menu = menu.item(PopupMenuItem::new("导出文件").on_click(move |_, w, cx| {
                    if let Some(view) = weak.upgrade() {
                        let path = path.clone();
                        view.update(cx, |s, cx| s.export_resource(path, w, cx));
                    }
                }));
            }
            let weak = weak.clone();
            menu = menu.item(
                PopupMenuItem::new("返回根目录")
                    .disabled(dir.is_empty())
                    .on_click(move |_, _, cx| {
                        if let Some(view) = weak.upgrade() {
                            view.update(cx, |s, cx| {
                                s.documents.dir.clear();
                                cx.notify();
                            });
                        }
                    }),
            );
            menu
        })
        .into_any_element()
}

fn resource_menu(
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
                let weak = weak.clone();
                let path = path.to_owned();
                let label = if dir.is_empty() {
                    "根目录".into()
                } else {
                    dir.clone()
                };
                let target = dir;
                list = list.item(PopupMenuItem::new(label).on_click(move |_, w, cx| {
                    if let Some(view) = weak.upgrade() {
                        let (path, target) = (path.clone(), target.clone());
                        view.update(cx, |s, cx| {
                            s.move_resource(path.clone(), target.clone(), w, cx)
                        });
                    }
                }));
            }
            list.scrollable(true)
        });
        menu = menu.item(PopupMenuItem::submenu("移动到", destinations));
    }
    if !folder && let Some(weak) = weak.upgrade() {
        let weak = weak.downgrade();
        let target = path.to_owned();
        menu = menu.item(PopupMenuItem::new("导出文件").on_click(move |_, w, cx| {
            if let Some(view) = weak.upgrade() {
                let target = target.clone();
                view.update(cx, |s, cx| s.export_resource(target.clone(), w, cx));
            }
        }));
    }
    menu
}

impl Studio {
    fn add_tab(&mut self, key: String) {
        if !self.doc_tabs.contains(&key) {
            self.doc_tabs.push(key.clone());
        }
        self.doc_active = key;
    }

    /// 打开请求对应的标签：总是加入标签栏，只有仍是最新请求或暂无当前标签时才切为当前。
    fn add_tab_requested(&mut self, key: String, request: u64) {
        if !self.doc_tabs.contains(&key) {
            self.doc_tabs.push(key.clone());
        }
        if self.doc_seq == request || self.doc_active.is_empty() {
            self.doc_active = key;
        }
    }

    pub(super) fn begin_creating(
        &mut self,
        creating: Option<Creating>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if creating.is_some() && !self.documents.writable(&self.documents.dir) {
            return;
        }
        if matches!(creating, Some(Creating::File | Creating::Folder)) {
            self.explorer_inputs
                .file
                .update(cx, |input, cx| input.set_value("", w, cx));
        }
        self.documents.creating = creating;
        self.explorer_inputs
            .file
            .update(cx, |input, cx| input.focus(w, cx));
        cx.notify();
    }

    pub(super) fn apply_creating(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let Some(creating) = self.documents.creating.clone() else {
            return;
        };
        let name = self.explorer_inputs.file.read(cx).value().to_string();
        let source = self.source.clone();
        match creating {
            Creating::File | Creating::Folder => {
                let folder = matches!(creating, Creating::Folder);
                let dir = self.documents.dir.clone();
                self.run_async(
                    w,
                    cx,
                    move || source.create(&dir, &name, folder),
                    move |s, result, w, cx| match result {
                        Ok(_) => {
                            s.documents.creating = None;
                            s.reload_scope(w, cx);
                        }
                        Err(error) => s.report_error(error, w, cx),
                    },
                );
            }
            Creating::Rename(path) => {
                if self.has_open_tabs(&path) {
                    self.report_error("请先关闭该资源及其子项的标签".into(), w, cx);
                    return;
                }
                let name = name.trim().to_owned();
                if name.is_empty() {
                    self.report_error("请填写新名称".into(), w, cx);
                    return;
                }
                self.run_async(
                    w,
                    cx,
                    move || source.change(&path, Some(&name)),
                    move |s, result, w, cx| match result {
                        Ok(()) => {
                            s.documents.creating = None;
                            s.reload_scope(w, cx);
                        }
                        Err(error) => s.report_error(error, w, cx),
                    },
                );
            }
        }
    }

    pub(super) fn confirm_delete(&mut self, path: String, w: &mut Window, cx: &mut Context<Self>) {
        if self.has_open_tabs(&path) {
            self.report_error("请先关闭该资源及其子项的标签".into(), w, cx);
            return;
        }
        let text = if path.ends_with('/') {
            format!("确认删除目录 {path} 及其内容？")
        } else {
            format!("确认删除 {path}？")
        };
        let entity = cx.entity();
        w.open_alert_dialog(cx, move |alert, _, _| {
            let entity = entity.clone();
            let path = path.clone();
            alert
                .title(text.clone())
                .show_cancel(true)
                .ok_text("删除")
                .cancel_text("取消")
                .ok_variant(ButtonVariant::Danger)
                .on_ok(move |_, w, cx| {
                    let entity = entity.clone();
                    let path = path.clone();
                    entity.update(cx, |s, cx| s.delete_resource(path, w, cx));
                    true
                })
        });
    }

    fn has_open_tabs(&self, path: &str) -> bool {
        tabs_under(&self.doc_tabs, path)
    }

    fn delete_resource(&mut self, path: String, w: &mut Window, cx: &mut Context<Self>) {
        let source = self.source.clone();
        self.run_async(
            w,
            cx,
            move || source.change(&path, None),
            |s, result, w, cx| match result {
                Ok(()) => s.reload_scope(w, cx),
                Err(error) => s.report_error(error, w, cx),
            },
        );
    }

    pub(super) fn move_resource(
        &mut self,
        path: String,
        parent: String,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.has_open_tabs(&path) {
            self.report_error("请先关闭该资源及其子项的标签".into(), w, cx);
            return;
        }
        let source = self.source.clone();
        let target = parent;
        self.run_async(
            w,
            cx,
            move || {
                source.move_to(&path, &target)?;
                Ok(target)
            },
            move |s, result, w, cx| match result {
                Ok(parent) => {
                    s.documents.dir = parent;
                    s.reload_scope(w, cx);
                }
                Err(error) => s.report_error(error, w, cx),
            },
        );
    }

    pub(super) fn pick_import(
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
                .and_then(|result| result.map_err(|e| e.to_string()));
            Studio::settle(weak, cx, &origin, |s, w, cx| match picked {
                Ok(Some(paths)) => s.start_import(parent.clone(), paths, w, cx),
                Ok(None) => {}
                Err(error) => s.report_error(error, w, cx),
            });
        })
        .detach();
    }

    pub(super) fn start_import(
        &mut self,
        parent: String,
        paths: Vec<PathBuf>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let source = self.source.clone();
        self.run_async(
            w,
            cx,
            move || source.plan_import(&parent, &paths),
            |s, result, w, cx| match result {
                Ok((items, skipped)) => {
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
                        Studio::settle(weak, cx, &origin, |s, w, cx| {
                            s.import_files(accepted, skipped, w, cx)
                        });
                    })
                    .detach();
                }
                Err(error) => s.report_error(error, w, cx),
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
        if let Some(item) = items.iter().find(|item| self.has_open_tabs(&item.path)) {
            self.report_error(format!("请先关闭 {} 的标签，再重新导入", item.path), w, cx);
            return;
        }
        if items.is_empty() {
            self.toast(format!("没有需要导入的资源，已跳过 {skipped} 项"), w, cx);
            return;
        }
        let source = self.source.clone();
        self.run_async(
            w,
            cx,
            move || {
                for (index, item) in items.iter().enumerate() {
                    if let Err(error) = source.import(item) {
                        return Err(format!(
                            "已导入 {index} 项，导入 {} 失败，{error}",
                            item.path
                        ));
                    }
                }
                Ok(format!("已导入 {} 项，已跳过 {skipped} 项", items.len()))
            },
            |s, result, w, cx| match result {
                Ok(message) => {
                    s.toast(message, w, cx);
                    s.reload_scope(w, cx);
                }
                Err(error) => {
                    s.report_error(error, w, cx);
                    s.reload_scope(w, cx);
                }
            },
        );
    }

    pub(super) fn export_resource(&mut self, path: String, w: &mut Window, cx: &mut Context<Self>) {
        let dir = match crate::data_dir() {
            Ok(dir) => dir,
            Err(error) => {
                self.report_error(error.to_string(), w, cx);
                return;
            }
        };
        let name = path.rsplit('/').next().map(str::to_owned);
        let picker = cx.prompt_for_new_path(&dir, name.as_deref());
        let source = self.source.clone();
        let origin = source.clone();
        cx.spawn_in(w, async move |weak, cx| {
            let picked = picker
                .await
                .map_err(|e| e.to_string())
                .and_then(|result| result.map_err(|e| e.to_string()));
            Studio::settle(weak, cx, &origin, |s, w, cx| match picked {
                Ok(Some(dest)) => {
                    let source = source.clone();
                    let path = path.clone();
                    s.run_async(
                        w,
                        cx,
                        move || source.export_file(&path, &dest),
                        |s, result, w, cx| match result {
                            Ok(()) => s.toast("已导出保存的文件", w, cx),
                            Err(error) => s.report_error(error, w, cx),
                        },
                    );
                }
                Ok(None) => {}
                Err(error) => s.report_error(error, w, cx),
            });
        })
        .detach();
    }

    pub(super) fn edit_file(
        &mut self,
        path: String,
        line: Option<u32>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if path.ends_with('/') {
            self.documents.dir = path;
            cx.notify();
            return;
        }
        self.documents.dir = parent_dir(&path).to_owned();
        let key = format!("/{path}");
        self.doc_seq += 1;
        let request = self.doc_seq;
        if self.documents.drafts.contains_key(&key) || self.documents.images.contains_key(&key) {
            if let Some(draft) = self.documents.drafts.get(&key) {
                draft.text.update(cx, |editor, cx| {
                    if let Some(number) = line {
                        editor.set_cursor_position(
                            input::Position::new(number.saturating_sub(1), 0),
                            w,
                            cx,
                        );
                    }
                    editor.focus(w, cx);
                });
            }
            self.add_tab(key);
            cx.notify();
            return;
        }
        let source = self.source.clone();
        let file = path.clone();
        if let Some(format) = image_format(&path) {
            self.run_async(
                w,
                cx,
                move || source.read_binary(&file),
                move |s, result, w, cx| match result {
                    Ok(bytes) => {
                        if !s.documents.images.contains_key(&key) {
                            s.documents
                                .images
                                .insert(key.clone(), Arc::new(Image::from_bytes(format, bytes)));
                        }
                        s.add_tab_requested(key, request);
                        cx.notify();
                    }
                    Err(error) => s.report_error(error, w, cx),
                },
            );
            return;
        }
        self.run_async(
            w,
            cx,
            move || source.read(&file),
            move |s, result, w, cx| match result {
                Ok(original) => {
                    if s.documents.drafts.contains_key(&key) {
                        // 同一文件的另一读取晚到时保留已打开的草稿，不覆盖用户输入。
                        s.add_tab_requested(key, request);
                        cx.notify();
                        return;
                    }
                    let saved = SavedText::new(original);
                    let language = match path.rsplit('.').next() {
                        Some("rs") => "rust",
                        Some("md") => "markdown",
                        Some("toml") => "toml",
                        Some("json") => "json",
                        Some("lua") => "lua",
                        _ => "text",
                    };
                    let text = cx.new(|cx| {
                        EditorState::new(w, cx)
                            .language(language)
                            .line_number(true)
                            .folding(true)
                            .auto_close(true)
                            .smart_indent(true)
                            .default_value(saved.editor_text().to_owned())
                    });
                    text.update(cx, |editor, cx| {
                        if let Some(number) = line {
                            editor.set_cursor_position(
                                input::Position::new(number.saturating_sub(1), 0),
                                w,
                                cx,
                            );
                        }
                        editor.focus(w, cx);
                    });
                    let subscription = cx.observe(&text, |_, _, cx| cx.notify());
                    s.documents.drafts.insert(
                        key.clone(),
                        Draft {
                            text,
                            saved,
                            _subscription: subscription,
                        },
                    );
                    s.add_tab_requested(key.clone(), request);
                    cx.notify();
                }
                Err(error) => s.report_error(error, w, cx),
            },
        );
    }

    pub(super) fn close_document(
        &mut self,
        key: String,
        force: bool,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let dirty = self
            .documents
            .drafts
            .get(&key)
            .is_some_and(|draft| draft.dirty(cx));
        if dirty && !force {
            let entity = cx.entity();
            let target = key.clone();
            w.open_alert_dialog(cx, move |alert, _, _| {
                let entity = entity.clone();
                let target = target.clone();
                alert
                    .title("草稿尚未保存")
                    .description("关闭前是否丢弃未保存的修改？")
                    .show_cancel(true)
                    .ok_text("丢弃草稿")
                    .cancel_text("继续编辑")
                    .ok_variant(ButtonVariant::Danger)
                    .on_ok(move |_, w, cx| {
                        let entity = entity.clone();
                        let target = target.clone();
                        entity.update(cx, |s, cx| s.close_document(target.clone(), true, w, cx));
                        true
                    })
            });
            return;
        }
        self.documents.drafts.remove(&key);
        self.documents.images.remove(&key);
        self.doc_tabs.retain(|tab| *tab != key);
        if self.doc_active == key {
            self.doc_active = self.doc_tabs.last().cloned().unwrap_or_default();
        }
        cx.notify();
    }

    pub(super) fn save_document(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let key = self.doc_active.clone();
        if !self.documents.drafts.contains_key(&key) {
            return;
        }
        let file = key.trim_start_matches('/').to_owned();
        if !self.documents.writable(&file) {
            self.report_error("此文件只读".into(), w, cx);
            return;
        }
        let (original, text) = {
            let Some(draft) = self.documents.drafts.get(&key) else {
                return;
            };
            (
                draft.saved.original.clone(),
                draft.text.read(cx).value().to_string(),
            )
        };
        if !self.documents.start_saving(&key) {
            return;
        }
        let source = self.source.clone();
        let path = key.clone();
        let maintenance = matches!(self.source, Workspace::Maintenance(_));
        self.run_async(
            w,
            cx,
            move || source.save(&file, &original, &text),
            move |s, result, w, cx| {
                s.documents.finish_saving(&path);
                match result {
                    Ok(saved) => {
                        if let Some(draft) = s.documents.drafts.get_mut(&path) {
                            draft.saved = SavedText::new(saved.text);
                        }
                        if let Some(app) = saved.app {
                            s.apply_summary(app, cx);
                        }
                        if let Some(effect) = saved.effect {
                            s.toast(effect, w, cx);
                        } else {
                            s.toast("已保存", w, cx);
                        }
                        if !maintenance || saved.effect.is_none() {
                            s.reload_scope(w, cx);
                        }
                    }
                    Err(error) => s.report_error(error, w, cx),
                }
            },
        );
    }

    pub(super) fn apply_summary(&mut self, app: Value, cx: &mut Context<Self>) {
        self.app = app.clone();
        if let Some(id) = app["id"].as_str()
            && let Some(existing) = self
                .apps
                .iter_mut()
                .find(|item| item["id"].as_str() == Some(id))
        {
            *existing = app;
        }
        cx.notify();
    }

    /// 页面声明的图片按需从当前项目 resources 目录读取，读取完成前显示其描述文本。
    pub(super) fn load_page_images(
        &mut self,
        blocks: &[Value],
        w: &Window,
        cx: &mut Context<Self>,
    ) {
        for path in image_paths(blocks) {
            let key = format!("/{path}");
            if self.documents.images.contains_key(&key)
                || self.documents.pending_images.contains(&key)
            {
                continue;
            }
            let Some(format) = image_format(&path) else {
                continue;
            };
            self.documents.pending_images.insert(key.clone());
            let source = self.source.clone();
            let file = path;
            self.run_async(
                w,
                cx,
                move || source.read_binary(&file),
                move |s, result, w, cx| {
                    s.documents.pending_images.remove(&key);
                    match result {
                        Ok(bytes) => {
                            s.documents
                                .images
                                .insert(key, Arc::new(Image::from_bytes(format, bytes)));
                            cx.notify();
                        }
                        Err(error) => s.report_error(error, w, cx),
                    }
                },
            );
        }
    }
}

/// 打开标签是否包含该资源，或其子项（目录路径以 `/` 结尾）。
fn tabs_under(tabs: &[String], path: &str) -> bool {
    let prefix = format!("/{path}");
    let dir = path.ends_with('/');
    tabs.iter()
        .any(|tab| *tab == prefix || (dir && tab.starts_with(&prefix)))
}

/// 递归收集页面 image 块声明的资源路径。
fn image_paths(blocks: &[Value]) -> Vec<String> {
    fn walk(blocks: &[Value], out: &mut Vec<String>) {
        for block in blocks {
            match block["kind"].as_str().unwrap_or_default() {
                "image" => {
                    if let Some(path) = block["path"].as_str() {
                        out.push(path.to_owned());
                    }
                }
                "section" | "row" => {
                    if let Some(children) = block["blocks"].as_array() {
                        walk(children, out);
                    }
                }
                "split" => {
                    for key in ["main", "side"] {
                        if let Some(children) = block[key].as_array() {
                            walk(children, out);
                        }
                    }
                }
                _ => {}
            }
        }
    }
    let mut out = Vec::new();
    walk(blocks, &mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::{image_paths, tabs_under};
    use serde_json::json;

    #[test]
    fn image_paths_walk_nested_blocks() {
        let blocks = [
            json!({"kind": "image", "path": "resources/logo.png"}),
            json!({"kind": "split", "main": [{"kind": "section", "blocks": [
                {"kind": "image", "path": "resources/a.svg"},
                {"kind": "text", "text": "说明"},
            ]}], "side": [{"kind": "image", "path": "resources/b.webp"}]}),
        ];
        assert_eq!(
            image_paths(&blocks),
            ["resources/logo.png", "resources/a.svg", "resources/b.webp"]
        );
        assert!(image_paths(&[json!({"kind": "text", "text": "无图片"})]).is_empty());
    }

    #[test]
    fn open_tabs_match_file_and_directory_prefix() {
        let tabs = ["/notes.txt".to_owned(), "/src/main.lua".to_owned()];
        assert!(tabs_under(&tabs, "notes.txt"));
        assert!(tabs_under(&tabs, "src/"));
        assert!(tabs_under(&tabs, "src/main.lua"));
        assert!(!tabs_under(&tabs, "other.txt"));
        assert!(!tabs_under(&tabs, "src/extra.lua"));
        assert!(!tabs_under(&tabs, "src"));
    }

    #[test]
    fn saving_tracks_each_document_independently() {
        let mut documents = super::Documents::default();
        assert!(documents.start_saving("/a"));
        assert!(documents.start_saving("/b"));
        assert!(!documents.start_saving("/a"));
        documents.finish_saving("/a");
        assert!(documents.start_saving("/a"));
        assert!(!documents.start_saving("/b"));
        documents.finish_saving("/b");
        assert!(documents.start_saving("/b"));
    }
}

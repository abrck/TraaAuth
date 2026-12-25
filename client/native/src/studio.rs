use super::*;
mod transfers;
use catalog::{Catalog, Commands};
use gpui_kit::component::{
    ActiveTheme, Disableable, Size, StyleSized, Theme, ThemeMode, input,
    menu::{DropdownMenu, PopupMenuItem},
    resizable::*,
    spinner::Spinner,
    tab::*,
    toolbar::Toolbar,
};
use std::collections::BTreeMap;
use workspace::Workspace;

mod resources;
use resources::ResourceTree;

pub(crate) fn image_format(path: &str) -> Option<ImageFormat> {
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
struct SavedText {
    original: String,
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

struct Draft {
    text: Entity<EditorState>,
    saved: SavedText,
}
impl Draft {
    fn dirty(&self, cx: &App) -> bool {
        let value = self.text.read(cx).value();
        value.as_ref() != self.saved.editor_text()
    }
}
#[derive(Clone)]
pub(super) struct Connection {
    pub url: String,
    pub api: Remote,
}
#[derive(Default)]
pub(super) struct Records {
    pub result: Value,
    pub previous: Vec<Option<Value>>,
    pub cursor: Option<Value>,
}
pub(super) struct Studio {
    pub desk: Shared,
    pub source: Workspace,
    pub current: Option<Connection>,
    pub app: Value,
    pub apps: Vec<Value>,
    pub pending_app: Option<(String, String)>,
    commands: Rc<Commands>,
    pub(super) catalog: Catalog,
    pub(crate) files: ResourceTree,
    dir: String,
    drafts: HashMap<String, Draft>,
    pub(crate) images: HashMap<String, std::sync::Arc<Image>>,
    resource_action: Option<(String, bool)>,
    pub status_filter: String,
    pub(crate) created_since: Option<Entity<gpui_kit::component::date_picker::DatePickerState>>,
    pub(crate) overview: crate::operations::overview::Overview,
    pub(crate) cards: crate::operations::cards::Cards,
    pub(crate) forms: crate::operations::forms::Forms,
    pub(crate) server_panel: Option<&'static str>,
    pub(crate) server_form: Option<&'static str>,
    pub(crate) session_tools_open: bool,
    pub(crate) data_editor_open: bool,
    pub(crate) related: HashMap<String, (String, String)>,
    pub(crate) data_prefix: String,
    pub license_panel: Option<&'static str>,
    creating: Option<bool>,
    tabs: Vec<String>,
    pub(crate) active: String,
    pub(crate) comparison: Option<(String, bool)>,
    sidebar: bool,
    explorer: bool,
    pub(crate) focused: bool,
    pub inputs: HashMap<&'static str, Entity<InputState>>,
    pub records: HashMap<String, Records>,
    pub selected: BTreeMap<String, String>,
    pub message: String,
    busy: Option<&'static str>,
    pub confirm: Option<crate::operations::Request>,
    pub output: String,
    close_pending: bool,
}
impl Studio {
    pub fn new(desk: Shared, target: Destination, w: &mut Window, cx: &mut Context<Self>) -> Self {
        let mut inputs = HashMap::new();
        let filters = [
            "apps_filter",
            "server_logs_filter",
            "database_schema_filter",
            "sessions_filter",
            "devices_filter",
            "audit_filter",
            "data_filter",
            "diagnostics_filter",
        ];
        for (id, default) in [
            ("address", "127.0.0.1:18080"),
            ("token", ""),
            ("name", ""),
            ("file", ""),
            ("rename", ""),
            ("duration", ""),
            ("server_note", ""),
            ("auth_url", ""),
            ("search", ""),
            ("hours", "24"),
            ("count", "1"),
            ("method", ""),
            ("args", "{}"),
            ("session_id", ""),
            ("session_method", ""),
            ("session_args", "{}"),
            ("import_args", "{}"),
            ("receipt", ""),
            ("settings", "{}"),
            ("title", ""),
            ("data", ""),
            ("prefix", ""),
            ("source", "{}"),
            ("run", ""),
        ]
        .into_iter()
        .chain(filters.map(|id| (id, "")))
        .chain(crate::operations::cards::INPUTS.iter().copied())
        .chain(crate::operations::forms::INPUTS.iter().copied())
        {
            inputs.insert(
                id,
                cx.new(|cx| {
                    InputState::new(w, cx)
                        .placeholder(match id {
                            "search" => "卡密、ID 或备注",
                            "auth_url" => "https://api.example.com",
                            "apps_filter" => "软件名称、ID 或状态",
                            "sessions_filter" | "devices_filter" | "audit_filter"
                            | "data_filter" | "diagnostics_filter" => "输入关键词，空格分隔",
                            _ => "",
                        })
                        .default_value(default)
                        .masked(id == "token")
                }),
            );
        }
        let mut s = Self {
            desk,
            source: Workspace::Local(catalog::workspace_root()),
            current: None,
            app: Value::Null,
            apps: vec![],
            pending_app: None,
            commands: Rc::default(),
            catalog: Catalog::default(),
            files: ResourceTree::default(),
            dir: String::new(),
            drafts: HashMap::new(),
            images: HashMap::new(),
            resource_action: None,
            status_filter: String::new(),
            created_since: None,
            overview: Default::default(),
            cards: Default::default(),
            forms: Default::default(),
            server_panel: None,
            server_form: None,
            session_tools_open: false,
            data_editor_open: false,
            related: HashMap::new(),
            data_prefix: String::new(),
            license_panel: None,
            creating: None,
            tabs: vec![],
            active: String::new(),
            comparison: None,
            sidebar: true,
            explorer: matches!(&target, Destination::Local(id) if id == "resources"),
            focused: false,
            inputs,
            records: HashMap::new(),
            selected: BTreeMap::new(),
            message: String::new(),
            busy: None,
            confirm: None,
            output: String::new(),
            close_pending: false,
        };
        let weak = cx.weak_entity();
        w.on_window_should_close(cx, move |_, cx| {
            weak.upgrade().is_none_or(|view| {
                view.update(cx, |s, cx| {
                    let clean = !s.settings_dirty(cx) && !s.drafts.values().any(|d| d.dirty(cx));
                    if !clean {
                        s.close_pending = true;
                        cx.notify();
                    }
                    clean
                })
            })
        });
        for id in filters.into_iter().chain(["session_id"]) {
            cx.subscribe(&s.inputs[id], |_, _, event: &InputEvent, cx| {
                if matches!(event, InputEvent::Change) {
                    cx.notify();
                }
            })
            .detach();
        }
        cx.subscribe_in(
            &s.inputs["address"],
            w,
            |s, _, event: &InputEvent, w, cx| match event {
                InputEvent::PressEnter { .. } => {
                    s.inputs["token"].update(cx, |v, cx| v.focus(w, cx));
                }
                InputEvent::Change if !s.inputs["token"].read(cx).value().is_empty() => {
                    s.set("token", String::new(), w, cx);
                }
                _ => {}
            },
        )
        .detach();
        for id in ["token", "search", "file", "prefix", "name", "server_note"] {
            cx.subscribe_in(&s.inputs[id], w, move |s, _, e: &InputEvent, w, cx| {
                if matches!(e, InputEvent::PressEnter { .. }) {
                    match id {
                        "token" => s.connect(w, cx),
                        "prefix" => s.search_data(w, cx),
                        "name" => s.prepare("创建软件", "create", w, cx),
                        "server_note" => s.save_server_note(w, cx),
                        "search" => s.query("licenses", None, true, w, cx),
                        _ => s.create(s.creating.unwrap_or(false), w, cx),
                    }
                }
            })
            .detach()
        }
        match target {
            Destination::Maintenance(url, api) => {
                w.set_window_title(&format!("服务器资源 · {url}"));
                s.source = Workspace::Maintenance(api.clone());
                s.current = Some(Connection { url, api });
                s.explorer = true;
                s.reload(None, w, cx);
            }
            Destination::App(url, api, app) => {
                let name = app["name"].as_str().unwrap_or_default().to_owned();
                let id = app["id"].as_str().unwrap_or_default().to_owned();
                w.set_window_title(&format!("{name} · TraaAuth"));

                s.source = Workspace::Cloud(api.clone(), id.clone());
                s.current = Some(Connection {
                    url: url.clone(),
                    api,
                });
                s.app = app;
                s.sync_settings(w, cx);
                s.desk.borrow_mut().history.remember(Recent {
                    url,
                    id,
                    name,
                    opened_at: now(),
                });
                persist(&s.desk, cx);
                s.reload(None, w, cx);
            }
            dest => {
                w.set_window_title("工作台 · TraaAuth");
                s.reload(Some(dest), w, cx);
            }
        }
        s
    }
    pub(super) fn busy(&self) -> bool {
        self.busy.is_some()
    }
    pub(super) fn run_named<T: Send + 'static>(
        &mut self,
        label: &'static str,
        w: &Window,
        cx: &mut Context<Self>,
        work: impl FnOnce() -> Result<T, String> + Send + 'static,
        done: impl FnOnce(&mut Self, T, &mut Window, &mut Context<Self>) + 'static,
    ) {
        if self.busy() {
            self.message = "请等当前操作完成后重试".into();
            cx.notify();
            return;
        }
        self.busy = Some(label);
        self.message.clear();
        cx.notify();
        let task = cx.background_executor().spawn(async move { work() });
        cx.spawn_in(w, async move |this, cx| {
            let response = task.await;
            if let Some(view) = this.upgrade()
                && let Err(e) = cx.update(|w, cx| {
                    view.update(cx, |s, cx| {
                        s.busy = None;
                        match response {
                            Ok(value) => done(s, value, w, cx),
                            Err(error) => s.message = error,
                        }
                        cx.notify();
                    })
                })
            {
                eprintln!("窗口已关闭，{e}");
            }
        })
        .detach();
    }
    pub fn get(&self, key: &str, cx: &App) -> String {
        self.inputs[key].read(cx).value().to_string()
    }
    pub fn set(&self, key: &str, value: String, w: &mut Window, cx: &mut Context<Self>) {
        self.inputs[key].update(cx, |s, cx| s.set_value(value, w, cx))
    }
    pub(crate) fn reload(
        &mut self,
        target: Option<Destination>,
        w: &Window,
        cx: &mut Context<Self>,
    ) {
        let source = self.source.clone();
        self.run_named(
            "正在加载工作台",
            w,
            cx,
            move || {
                let (files, content) = source.snapshot()?;
                let base = match &source {
                    Workspace::Local(root) => root.canonicalize(),
                    _ => catalog::workspace_root().canonicalize(),
                }
                .map_err(|e| e.to_string());
                let pages = match &source {
                    Workspace::Maintenance(_) => Ok(Catalog::maintenance()),
                    Workspace::Local(_) => base
                        .as_deref()
                        .map_err(Clone::clone)
                        .and_then(Catalog::local),
                    Workspace::Cloud(..) => Catalog::software(&content),
                };
                let commands = base.and_then(|root| catalog::commands(&root));
                Ok((ResourceTree::new(files), pages, commands))
            },
            move |s, (files, pages, commands), w, cx| {
                s.files = files;
                s.images.retain(|key, _| key.starts_with('/'));
                if !s.files.contains(&s.dir) {
                    s.dir.clear();
                }
                match commands {
                    Ok(cmd) => s.commands = Rc::new(cmd),
                    Err(e) => s.message = e,
                }
                match pages {
                    Ok(model) => {
                        s.catalog = model;
                        s.init_forms(w, cx);
                        if s.comparison.as_ref().is_some_and(|(id, _)| {
                            !id.starts_with('/') && !s.catalog.pages.iter().any(|p| p.id == *id)
                        }) {
                            s.comparison = None;
                        }
                        s.tabs.retain(|tab| {
                            tab.starts_with('/') || s.catalog.pages.iter().any(|p| &p.id == tab)
                        });
                        if let Some(dest) = target {
                            s.visit(dest, w, cx)
                        } else if !s.tabs.contains(&s.active) {
                            s.navigate(s.catalog.home.clone(), w, cx)
                        } else {
                            s.load_visible(w, cx);
                        }
                    }
                    Err(e) => {
                        s.message = e;
                        s.explorer = true;
                    }
                }
            },
        )
    }
    pub fn visit(&mut self, target: Destination, w: &mut Window, cx: &mut Context<Self>) {
        match target {
            Destination::Local(id) => {
                let create = id == "create";
                let add = id == "add";
                let servers = id == "servers";
                if create || add {
                    if self.busy() {
                        self.message = "请等当前操作完成后重试".into();
                        cx.notify();
                        return;
                    }
                    self.pending_app = None;
                    self.server_panel = None;
                    self.server_form = Some(if create { "create" } else { "connect" });
                }
                self.navigate(if create || add { "servers".into() } else { id }, w, cx);
                if create || add || (servers && self.current.is_none()) {
                    let field = if self.current.is_none() {
                        "token"
                    } else if create {
                        "name"
                    } else {
                        "address"
                    };
                    self.inputs[field].update(cx, |s, cx| s.focus(w, cx));
                }
            }
            Destination::Connect(url, item) => {
                self.navigate("servers".into(), w, cx);
                if self.busy() {
                    self.message = "当前连接操作尚未完成，请稍后切换服务器".into();
                    cx.notify();
                    return;
                }
                self.set("address", url.clone(), w, cx);
                self.set("token", String::new(), w, cx);
                self.reset_server_tools(w, cx);
                self.server_form = None;
                self.pending_app = item.map(|id| (url.clone(), id));
                self.apps.clear();
                self.current = None;
                self.message.clear();
                let known = self.desk.borrow().sessions.get(&url).cloned();
                if let Some(api) = known {
                    self.load_apps(Connection { url, api }, w, cx)
                } else {
                    self.inputs["token"].update(cx, |s, cx| s.focus(w, cx));
                }
            }
            _ => {}
        }
    }
    pub(super) fn cancel_server_form(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.server_form == Some("connect") {
            if let Some(c) = &self.current {
                self.set("address", c.url.clone(), w, cx);
            }
            self.set("token", String::new(), w, cx);
        }
        self.server_form = None;
        self.confirm = None;
        self.message.clear();
        self.inputs["apps_filter"].update(cx, |v, cx| v.focus(w, cx));
        cx.notify();
    }
    fn select(&mut self, tab: String, cx: &mut Context<Self>) {
        if !self.tabs.contains(&tab) {
            self.tabs.push(tab.clone())
        }
        if let Some((other, _)) = &mut self.comparison
            && *other == tab
        {
            *other = self.active.clone();
        }
        if self.active != tab && self.message == "草稿尚未保存" {
            self.message.clear();
        }
        self.active = tab;
        self.confirm = None;
        self.output.clear();
        cx.notify()
    }
    pub fn navigate(&mut self, id: String, w: &mut Window, cx: &mut Context<Self>) {
        let Some(page) = self.catalog.pages.iter().find(|p| p.id == id) else {
            return;
        };
        self.focused = false;
        self.sidebar = true;
        self.explorer = page.component() == "explorer";
        if self.explorer && !self.tabs.is_empty() {
            cx.notify();
            return;
        }
        self.select(id, cx);
        self.load_visible(w, cx);
    }

    pub(super) fn edit(&mut self, path: String, w: &mut Window, cx: &mut Context<Self>) {
        self.edit_at(path, None, w, cx)
    }
    pub(super) fn edit_at(
        &mut self,
        path: String,
        line: Option<u32>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if path.ends_with('/') {
            self.dir = path;
            cx.notify();
            return;
        }
        self.dir = workspace::parent_dir(&path).to_owned();
        let key = format!("/{path}");
        if self.drafts.contains_key(&key) || self.images.contains_key(&key) {
            if let Some(d) = self.drafts.get(&key) {
                d.text.update(cx, |ed, cx| {
                    if let Some(n) = line {
                        ed.set_cursor_position(input::Position::new(n.saturating_sub(1), 0), w, cx)
                    }
                    ed.focus(w, cx);
                });
            }
            self.select(key, cx);
            return;
        }
        let ws = self.source.clone();
        let file = path.clone();
        if let Some(format) = image_format(&path) {
            self.run_named(
                "正在打开图片",
                w,
                cx,
                move || ws.image(&file),
                move |s, bytes, _, cx| {
                    s.images.insert(
                        key.clone(),
                        std::sync::Arc::new(Image::from_bytes(format, bytes)),
                    );
                    s.select(key, cx)
                },
            );
            return;
        }
        self.run_named(
            "正在打开文件",
            w,
            cx,
            move || ws.read(&file),
            move |s, original, w, cx| {
                let saved = SavedText::new(original);
                let lang = match path.rsplit('.').next() {
                    Some("rs") => "rust",
                    Some("md") => "markdown",
                    Some("toml") => "toml",
                    Some("json") => "json",
                    Some("lua") => "lua",
                    _ => "text",
                };
                let text = cx.new(|cx| {
                    EditorState::new(w, cx)
                        .language(lang)
                        .line_number(true)
                        .folding(true)
                        .auto_close(true)
                        .smart_indent(true)
                        .default_value(saved.editor_text().to_owned())
                });
                text.update(cx, |t, cx| {
                    if let Some(n) = line {
                        t.set_cursor_position(input::Position::new(n.saturating_sub(1), 0), w, cx)
                    }
                    t.focus(w, cx);
                });
                cx.observe(&text, |_, _, cx| cx.notify()).detach();
                s.drafts.insert(key.clone(), Draft { text, saved });
                s.select(key, cx)
            },
        )
    }
    fn create(&mut self, folder: bool, w: &Window, cx: &mut Context<Self>) {
        let name = self.get("file", cx);
        let dir = self.dir.clone();
        let ws = self.source.clone();
        self.run_named(
            if folder {
                "正在创建目录"
            } else {
                "正在创建文件"
            },
            w,
            cx,
            move || ws.create(&dir, &name, folder),
            move |s, _, w, cx| {
                s.creating = None;
                s.set("file", String::new(), w, cx);
                s.reload(None, w, cx)
            },
        )
    }
    fn save(&mut self, w: &Window, cx: &mut Context<Self>) {
        let Some(draft) = self.drafts.get(&self.active) else {
            return;
        };
        let original = draft.saved.original.clone();
        let text = draft.text.read(cx).value().to_string();
        let ws = self.source.clone();
        let path = self.active.clone();
        let file = path[1..].to_owned();
        self.run_named(
            "正在保存文件",
            w,
            cx,
            move || ws.save(&file, &original, &text),
            move |s, (saved, app), w, cx| {
                if let Some(app) = app {
                    s.apply_summary(app, w, cx);
                }
                if let Some(draft) = s.drafts.get_mut(&path) {
                    draft.saved = SavedText::new(saved);
                }
                if matches!(s.source, Workspace::Maintenance(_)) {
                    s.message = if path.starts_with("/native/") || path.starts_with("/templates/") {
                        "已保存模板，仅影响之后创建的软件".into()
                    } else {
                        "已保存核心文件，需重启或重建服务后生效".into()
                    };
                } else if path.ends_with(".json") || path.ends_with(".lua") {
                    if path.ends_with(".lua") && !s.app.is_null() {
                        s.invalidate_management("");
                    }

                    s.reload(None, w, cx)
                } else {
                    s.message = "已保存".into();
                }
            },
        )
    }
    fn close(&mut self, discard: bool, w: &mut Window, cx: &mut Context<Self>) {
        if !discard && self.drafts.get(&self.active).is_some_and(|d| d.dirty(cx)) {
            self.message = "草稿尚未保存".into();
            cx.notify();
            return;
        }
        self.drafts.remove(&self.active);
        self.images.remove(&self.active);
        self.tabs.retain(|t| t != &self.active);
        self.comparison = None;
        self.focused = false;
        self.message.clear();
        self.select(
            self.tabs
                .last()
                .cloned()
                .unwrap_or_else(|| self.catalog.home.clone()),
            cx,
        );
        self.load_visible(w, cx);
    }
    fn command(&mut self, id: &str, w: &mut Window, cx: &mut Context<Self>) {
        match id {
            "manual" => open(self.desk.clone(), Destination::Local("manual".into()), cx),
            "edit_page" => {
                if let Some(page) = self
                    .catalog
                    .pages
                    .iter()
                    .find(|p| p.id == self.active && !p.path.is_empty())
                {
                    self.edit(page.path.clone(), w, cx)
                }
            }
            "launcher" => start(self.desk.clone(), cx),
            "save" => self.save(w, cx),
            "close" => self.close(false, w, cx),
            "preferences" if matches!(self.source, Workspace::Maintenance(_)) => open(
                self.desk.clone(),
                Destination::Local("preferences".into()),
                cx,
            ),
            "preferences" => self.navigate(
                if self.app.is_null() {
                    "preferences"
                } else {
                    "settings"
                }
                .into(),
                w,
                cx,
            ),
            "refresh" => {
                if let Some(tool) = self.server_panel
                    && self.active == "servers"
                {
                    self.load_server_tool(tool, w, cx);
                    return;
                }
                if self.active == "servers"
                    && let Some(conn) = self.current.clone()
                {
                    self.load_apps(conn, w, cx);
                    return;
                }
                if !self.app.is_null() {
                    self.refresh_software(w, cx)
                } else {
                    self.reload(None, w, cx)
                }
            }
            "explorer" => {
                self.focused = false;
                self.sidebar = true;
                self.explorer = true;
            }
            "navigation" => {
                self.sidebar = true;
                self.explorer = false;
            }
            "sidebar" => self.sidebar = !self.sidebar,
            "focus" => {
                self.focused = !self.focused;
                self.load_visible(w, cx);
            }
            "split_right" | "split_down" => {
                let down = id == "split_down";
                self.comparison = if self.comparison.as_ref().is_some_and(|(_, v)| *v == down) {
                    None
                } else {
                    self.tabs
                        .iter()
                        .rev()
                        .find(|tab| **tab != self.active)
                        .cloned()
                        .map(|tab| (tab, down))
                };
                self.load_visible(w, cx);
            }
            "other_pane" => {
                if let Some((other, _)) = &mut self.comparison {
                    std::mem::swap(other, &mut self.active);
                    self.load_visible(w, cx);
                }
            }
            _ => return,
        }
        cx.notify()
    }
    fn title(&self, tab: &str, cx: &App) -> String {
        if self.images.contains_key(tab) {
            return tab.rsplit('/').next().unwrap_or_default().to_owned();
        }
        if let Some(d) = self.drafts.get(tab) {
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
    fn side(&self, cx: &mut Context<Self>) -> AnyElement {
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
        let mut bar = Sidebar::new("navigation").header(SidebarHeader::new().child(modes));
        if self.explorer {
            let mut tree = SidebarMenu::new().children(self.tree("", cx));
            if self.files.paths().is_empty() && !self.busy() && self.message.is_empty() {
                tree = tree.child(SidebarMenuItem::new("暂无资源").disable(true));
            }
            let weak = cx.weak_entity();
            let busy = self.busy();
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
                            .disabled(busy)
                            .icon(icon)
                            .accessibility_label(label)
                            .tooltip(label)
                            .on_click(move |_, w, cx| {
                                if let Some(view) = view.upgrade() {
                                    view.update(cx, |s, cx| {
                                        if id == "refresh" {
                                            s.reload(None, w, cx)
                                        } else {
                                            s.creating = Some(id == "folder");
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
            if let Some(folder) = self.creating {
                let label = if folder {
                    "新建目录"
                } else {
                    "新建文件"
                };
                foot = foot
                    .child(Label::new(format!("{label} /{}", self.dir)))
                    .child(Input::new(&self.inputs["file"]).small().aria_label(label))
                    .child(
                        h_flex()
                            .child(
                                Button::new("root")
                                    .small()
                                    .ghost()
                                    .label("根目录")
                                    .on_click(cx.listener(|s, _, _, cx| {
                                        s.dir.clear();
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
                                    s.creating = None;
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
                        "servers" => IconName::Network,
                        "explorer" => IconName::FolderOpen,
                        "preferences" | "settings" => IconName::Settings,
                        "manual" => IconName::BookOpen,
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
            bar = bar.footer(
                SidebarFooter::new().child(
                    Button::new("home")
                        .small()
                        .ghost()
                        .icon(IconName::LayoutDashboard)
                        .label("快速开始")
                        .on_click(cx.listener(|s, _, _, cx| start(s.desk.clone(), cx))),
                ),
            );
        }
        self.with_resource_drop(bar, cx)
    }
    fn panel(&self, id: &str, compact: bool, cx: &mut Context<Self>) -> AnyElement {
        if let Some(image) = self.images.get(id) {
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
        if let Some(d) = self.drafts.get(id) {
            return v_flex()
                .size_full()
                .child(
                    Editor::new(&d.text)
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
                            .on_click(cx.listener(|s, _, w, cx| s.reload(None, w, cx))),
                    )
                })
                .into_any_element();
        };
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
        for block in &page.blocks {
            body =
                body.child(match block["kind"].as_str().unwrap_or_default() {
                    "explorer" => {
                        let maintenance = matches!(self.source, Workspace::Maintenance(_));
                        Empty::new().header(
                        EmptyHeader::new()
                            .title(EmptyTitle::new().child(page.label.clone()))
                            .description(EmptyDescription::new().child(if maintenance {
                                "模板只影响新软件。核心文件变更需重启或重建服务。SDK 文件只读。"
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
                    "manual" => {
                        let text = include_str!("../help.txt").replace("\r\n", "\n");
                        let mut manual = GroupBox::new().id("handbook");
                        for (index, paragraph) in text.split("\n\n").skip(1).enumerate() {
                            let Some((title, content)) = paragraph.split_once('\n') else {
                                manual = manual
                                    .child(Label::new(paragraph.to_string()).selectable(true));
                                continue;
                            };
                            manual = manual.child(
                                GroupBox::new()
                                    .id(("chapter", index))
                                    .title(title.to_owned())
                                    .child(Label::new(content.trim().to_owned()).selectable(true)),
                            );
                        }
                        manual.into_any_element()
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
impl Render for Studio {
    fn render(&mut self, w: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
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
        let tab_action = if self.drafts.get(&self.active).is_some_and(|d| d.dirty(cx)) {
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
        if let Some(action) = tab_action
            && let Some(cmd) = self.commands.items.iter().find(|c| c.id == action)
        {
            let id = cmd.id.clone();
            tabs = tabs.suffix(
                Button::new("document-action")
                    .xsmall()
                    .ghost()
                    .icon(if id == "save" {
                        IconName::Check
                    } else {
                        IconName::FileText
                    })
                    .accessibility_label(cmd.title.clone())
                    .tooltip(cmd.title.clone())
                    .when(
                        id == "save" || w.bounds().size.width > w.rem_size() * 64.,
                        |b| b.label(cmd.title.clone()),
                    )
                    .when(id == "save", |b| b.primary())
                    .disabled(self.busy())
                    .on_click(cx.listener(move |s, _, w, cx| s.command(&id, w, cx))),
            );
        }
        let mut menus = h_flex().h_full().child(
            h_flex()
                .input_h(Size::XSmall)
                .aspect_square()
                .child(brand().w_full()),
        );
        for (index, (label, _)) in self.commands.menus.iter().enumerate() {
            let commands = self.commands.clone();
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
        let mut tools = h_flex().when(self.drafts.contains_key(&self.active), |v| {
            v.child(
                Button::new("search")
                    .ghost()
                    .xsmall()
                    .icon(IconName::Search)
                    .accessibility_label("查找")
                    .tooltip("查找")
                    .on_click(cx.listener(|s, _, w, cx| {
                        if let Some(d) = s.drafts.get(&s.active) {
                            d.text.update(cx, |t, cx| t.focus(w, cx));
                            w.dispatch_action(Box::new(input::Search), cx)
                        }
                    })),
            )
        });
        for cmd in &self.commands.items {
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
        let name = if matches!(self.source, Workspace::Maintenance(_)) {
            format!(
                "服务器资源 · {}",
                self.current.as_ref().map_or("", |c| c.url.as_str())
            )
        } else if let Some(name) = self.app["name"].as_str() {
            format!(
                "{} · {}",
                name,
                self.current
                    .as_ref()
                    .map(|c| c.url.as_str())
                    .unwrap_or_default()
            )
        } else {
            "TraaAuth · 本地工作台".into()
        };
        let header = TitleBar::new()
            .border_b_0()
            .on_close_window(cx.listener(|s, _, w, cx| {
                if s.settings_dirty(cx) || s.drafts.values().any(|d| d.dirty(cx)) {
                    s.close_pending = true;
                    cx.notify()
                } else {
                    w.remove_window()
                }
            }))
            .child(
                h_flex()
                    .w_full()
                    .h_full()
                    .justify_between()
                    .child(menus)
                    .child(Label::new(name).min_w_0().truncate())
                    .child(tools),
            );
        let mut status = StatusBar::new().left(
            self.active
                .strip_prefix('/')
                .map(str::to_owned)
                .unwrap_or_else(|| self.title(&self.active, cx)),
        );
        if let Some(d) = self.drafts.get(&self.active) {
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
        if self.close_pending {
            surface =
                surface.child(
                    Toolbar::new("unsaved")
                        .small()
                        .flex_wrap()
                        .content(Label::new("有未保存的文件或软件设置"))
                        .content(h_flex().flex_1())
                        .child(Button::new("continue").small().label("继续编辑").on_click(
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
                                .on_click(cx.listener(|_, _, w, _| w.remove_window())),
                        ),
                );
        }
        if let Some((path, rename)) = &self.resource_action {
            surface =
                surface.child(
                    Toolbar::new("resource-change")
                        .small()
                        .flex_wrap()
                        .content(Label::new(if *rename {
                            format!("重命名 {path}")
                        } else if path.ends_with('/') && matches!(self.source, Workspace::Local(_))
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
                                    if let Some((path, rename)) = s.resource_action.take() {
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
                                                s.reload(None, w, cx)
                                            },
                                        )
                                    }
                                })),
                        )
                        .child(Button::new("cancel-file").small().label("取消").on_click(
                            cx.listener(|s, _, _, cx| {
                                s.resource_action = None;
                                cx.notify()
                            }),
                        )),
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
        v_flex()
            .size_full()
            .child(header)
            .id("studio")
            .on_key_down(cx.listener(|s, e: &KeyDownEvent, w, cx| {
                let key = e.keystroke.unparse(OperatingSystem::Windows).to_lowercase();
                if e.keystroke.key == "escape" && !s.busy() {
                    if s.confirm.take().is_some() {
                        cx.notify();
                        return;
                    }
                    if s.active == "servers"
                        && s.server_panel.is_none()
                        && s.current.is_some()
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
                if let Some(cmd) = s.commands.items.iter().find(|c| c.keys == key) {
                    let id = cmd.id.clone();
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
    }
}
#[cfg(test)]
impl Studio {
    pub fn editing(&self) -> bool {
        self.active == "/lua/commands.lua" && !self.busy()
    }
    pub fn ready(&self) -> bool {
        !self.busy()
            && self.active == "resources"
            && !self.commands.items.is_empty()
            && self.files.contains("src/App.json")
    }

    pub(super) fn probe_save(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let draft = &self.drafts["/backend/main.lua"];
        let text = format!(
            "-- temporary coverage check{}{}",
            char::from(10),
            draft.saved.original
        );
        draft.text.update(cx, |ed, cx| ed.set_value(text, w, cx));
        self.save(w, cx);
    }
    pub(super) fn probe_refresh(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.command("refresh", w, cx)
    }
}

#[cfg(test)]
mod tests {
    use super::SavedText;

    #[test]
    fn saved_text_preserves_original_line_endings() {
        let saved = SavedText::new("a\r\nb\nc\r".into());
        assert_eq!(saved.editor_text(), "a\nb\nc\r");
        assert_eq!(saved.original, "a\r\nb\nc\r");
        let saved = SavedText::new("b\n".into());
        assert_eq!(saved.editor_text(), "b\n");
        assert!(saved.normalized.is_none());
    }
}

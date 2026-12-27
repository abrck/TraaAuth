use super::*;
mod login;
mod session;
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
use workspace::{Connection, Workspace};

mod resources;
use resources::ResourceTree;

mod documents;
mod panels;
mod render;
pub(crate) use documents::{Documents, image_format};

pub(super) struct Studio {
    pub desk: Shared,
    pub source: Workspace,
    pub app: Value,
    pub apps: Vec<Value>,
    login: Option<login::LoginForm>,
    login_task: Option<Task<()>>,
    commands: Entity<Rc<Commands>>,
    command_watch: Option<Subscription>,
    pub(super) catalog: std::sync::Arc<Catalog>,
    pub(crate) documents: Documents,
    pub(crate) overview: crate::operations::overview::Overview,
    pub(crate) cards: crate::operations::cards::Cards,
    pub(crate) forms: crate::operations::forms::Forms,
    pub(crate) server_panel: Option<&'static str>,
    pub(crate) server_form: Option<&'static str>,
    pub(crate) session_tools_open: bool,
    pub(crate) data_editor_open: bool,
    pub(crate) related: HashMap<String, (String, String)>,
    pub(crate) data_prefix: String,
    tabs: Vec<String>,
    pub(crate) active: String,
    pub(crate) comparison: Option<(String, bool)>,
    sidebar: bool,
    explorer: bool,
    pub(crate) focused: bool,
    pub inputs: HashMap<&'static str, Entity<InputState>>,
    pub records: HashMap<String, crate::operations::query::Records>,
    pub message: String,
    busy: Option<&'static str>,
    pub confirm: Option<crate::operations::Request>,
    pub output: String,
    close_pending: bool,
}
impl Studio {
    pub fn new(desk: Shared, target: Destination, w: &mut Window, cx: &mut Context<Self>) -> Self {
        desk.borrow_mut()
            .windows
            .insert(target.key(), (w.window_handle(), cx.weak_entity()));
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
            ("address", ""),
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
                }),
            );
        }
        let mut s = Self {
            desk,
            source: Workspace::Disconnected,
            app: Value::Null,
            apps: vec![],
            login: None,
            login_task: None,
            commands: cx.new(|_| Rc::default()),
            command_watch: None,
            catalog: Catalog::default().into(),
            documents: Documents::default(),
            overview: Default::default(),
            cards: Default::default(),
            forms: Default::default(),
            server_panel: None,
            server_form: None,
            session_tools_open: false,
            data_editor_open: false,
            related: HashMap::new(),
            data_prefix: String::new(),
            tabs: vec![],
            active: String::new(),
            comparison: None,
            sidebar: true,
            explorer: false,
            focused: false,
            inputs,
            records: HashMap::new(),
            message: String::new(),
            busy: None,
            confirm: None,
            output: String::new(),
            close_pending: false,
        };
        let weak = cx.weak_entity();
        w.on_window_should_close(cx, move |_, cx| {
            weak.upgrade()
                .is_none_or(|view| view.update(cx, |s, cx| s.can_close(cx)))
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
                InputEvent::PressEnter { .. } => s.focus_token(w, cx),
                InputEvent::Change => s.address_changed(w, cx),
                _ => (),
            },
        )
        .detach();
        for id in ["search", "file", "prefix", "name", "server_note"] {
            cx.subscribe_in(&s.inputs[id], w, move |s, _, e: &InputEvent, w, cx| {
                if matches!(e, InputEvent::PressEnter { .. }) {
                    match id {
                        "prefix" => s.search_data(w, cx),
                        "name" => s.prepare("创建软件", "create", w, cx),
                        "server_note" => s.save_server_note(w, cx),
                        "search" => s.query("licenses", None, true, w, cx),
                        _ => s.create(s.documents.creating.unwrap_or(false), w, cx),
                    }
                }
            })
            .detach()
        }
        match target {
            Destination::Maintenance(url, api) => {
                w.set_window_title(&format!("服务器资源 · {url}"));
                s.bind(Workspace::Maintenance(Connection { url, api }), cx);
                s.explorer = true;
                s.reload(w, cx);
            }
            Destination::App(url, api, app) => {
                let name = app["name"].as_str().unwrap_or_default().to_owned();
                let id = app["id"].as_str().unwrap_or_default().to_owned();
                w.set_window_title(&format!("{name} · TraaAuth"));

                s.bind(
                    Workspace::Cloud(
                        Connection {
                            url: url.clone(),
                            api,
                        },
                        id.clone(),
                    ),
                    cx,
                );
                s.app = app;
                s.sync_settings(w, cx);
                s.desk.borrow_mut().history.remember(Recent {
                    url: url.clone(),
                    id,
                });
                let main = s
                    .desk
                    .borrow()
                    .windows
                    .get(&WindowKey::Main(url))
                    .map(|(h, _)| *h);
                if let Some(main) = main {
                    cx.defer(move |cx| {
                        if let Err(e) = main.update(cx, |_, w, _| w.refresh()) {
                            eprintln!("最近项目刷新失败，{e}");
                        }
                    });
                }
                persist(&s.desk, cx);
                s.reload(w, cx);
            }
            Destination::Connect(address) => {
                w.set_window_title("TraaAuth");
                s.login = Some(login::LoginForm::new(w, cx));
                s.inputs["address"].update(cx, |v, cx| v.focus(w, cx));
                if !address.is_empty() {
                    s.set("address", address, w, cx);
                    s.load_login(w, cx);
                }
            }
        }
        s
    }
    fn can_close(&mut self, cx: &mut Context<Self>) -> bool {
        if !self.children_closed(cx) {
            return false;
        }
        if self.settings_dirty(cx) || self.documents.has_drafts(cx) {
            self.close_pending = true;
            cx.notify();
            return false;
        }
        true
    }

    pub(super) fn busy(&self) -> bool {
        self.busy.is_some()
    }
    /// 后台结果只提交给仍存活且仍绑定同一工作区的窗口；切换服务器或关闭窗口后丢弃。
    pub(super) fn settle(
        weak: WeakEntity<Self>,
        cx: &mut AsyncWindowContext,
        origin: &Workspace,
        done: impl FnOnce(&mut Self, &mut Window, &mut Context<Self>),
    ) {
        if let Some(view) = weak.upgrade()
            && let Err(e) = cx.update(|w, cx| {
                view.update(cx, |s, cx| {
                    if s.source == *origin {
                        done(s, w, cx);
                    }
                });
            })
        {
            eprintln!("窗口已关闭，{e}");
        }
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
        let origin = self.source.clone();
        self.busy = Some(label);
        self.message.clear();
        cx.notify();
        let task = cx.background_executor().spawn(async move { work() });
        let signing_in = self.needs_login();
        let completion = cx.spawn_in(w, async move |this, cx| {
            let response = task.await;
            Self::settle(this, cx, &origin, |s, w, cx| {
                s.busy = None;
                s.login_task = None;
                match response {
                    Ok(value) => done(s, value, w, cx),
                    Err(error) => {
                        s.message = error;
                        s.connection_error(w, cx);
                    }
                }
                cx.notify();
            });
        });
        if signing_in {
            self.login_task = Some(completion)
        } else {
            completion.detach()
        }
    }
    pub fn get(&self, key: &str, cx: &App) -> String {
        self.inputs[key].read(cx).value().to_string()
    }
    pub fn set(&self, key: &str, value: String, w: &mut Window, cx: &mut Context<Self>) {
        self.inputs[key].update(cx, |s, cx| s.set_value(value, w, cx))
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

    fn command(&mut self, id: &str, w: &mut Window, cx: &mut Context<Self>) {
        match id {
            "home" | "manual" => self.main_page(id, w, cx),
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
            "save" => self.save(w, cx),
            "close" => self.close(false, w, cx),
            "preferences" if matches!(self.source, Workspace::Maintenance(_)) => {
                self.main_page(id, w, cx)
            }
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
                    && let Some(conn) = self.source.connection().cloned()
                {
                    self.load_apps(conn, w, cx);
                    return;
                }
                if !self.app.is_null() {
                    self.refresh_software(w, cx)
                } else {
                    self.reload(w, cx)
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
}
#[cfg(test)]
impl Studio {
    pub fn current_brand(&self, cx: &App) -> String {
        self.commands.read(cx).brand.clone()
    }

    pub fn login_input(&self) -> Option<Entity<InputState>> {
        self.login.as_ref().map(|f| f.token.clone())
    }

    pub fn ready(&self) -> bool {
        !self.busy()
            && self.active.is_empty()
            && self.source.connection().is_none()
            && self.documents.files.paths().is_empty()
    }

    pub fn shortcut(&self, id: &str, cx: &App) -> String {
        self.commands
            .read(cx)
            .items
            .iter()
            .find(|cmd| cmd.id == id)
            .map(|c| c.keys.clone())
            .unwrap_or_default()
    }

    pub fn replace_command(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let draft = &self.documents.drafts["/commands/main.lua"];
        let updated = draft.saved.original.replace("ctrl-shift-o", "ctrl-shift-g");
        assert_ne!(updated, draft.saved.original);
        draft.text.update(cx, |ed, cx| ed.set_value(updated, w, cx));
    }

    pub fn save_command(&mut self, w: &Window, cx: &mut Context<Self>) {
        self.save(w, cx);
    }

    pub(super) fn probe_save(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let draft = &self.documents.drafts["/backend/main.lua"];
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

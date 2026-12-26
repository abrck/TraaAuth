use super::*;
use std::sync::Arc;

struct LoadedFiles {
    tree: ResourceTree,
    access: Option<workspace::MaintenanceAccess>,
    pages: Result<Catalog, String>,
}

struct Update {
    files: Option<LoadedFiles>,
    commands: Option<Result<Commands, String>>,
    project_error: Option<String>,
}

impl Update {
    fn load(source: &Workspace, known: Option<&Catalog>) -> Result<Self, String> {
        let snapshot = source.snapshot(known)?;
        let files = snapshot.files.map(|files| LoadedFiles {
            tree: ResourceTree::new(files.entries),
            access: files.access,
            pages: files.catalog,
        });
        Ok(Self {
            files,
            commands: snapshot.commands,
            project_error: snapshot.project_error,
        })
    }
}

impl Studio {
    // 连接和目录一起切换。窗口只订阅自己服务器的命令，释放窗口时同时释放订阅。
    pub(super) fn bind(&mut self, source: Workspace, cx: &mut Context<Self>) {
        self.command_watch = None;
        self.busy = None;
        self.documents = Documents::default();
        self.tabs.clear();
        self.active.clear();
        self.comparison = None;
        self.sidebar = true;
        self.focused = false;
        self.explorer = false;
        self.catalog = Catalog::default().into();
        if let Some(conn) = source.connection() {
            let mut desk = self.desk.borrow_mut();
            desk.bindings.retain(|_, v| v.upgrade().is_some());
            self.commands = desk
                .bindings
                .get(&conn.url)
                .and_then(|v| v.upgrade())
                .unwrap_or_else(|| {
                    let table = cx.new(|_| Rc::new(Commands::default()));
                    desk.bindings.insert(conn.url.clone(), table.downgrade());
                    table
                });
            self.command_watch = Some(cx.observe(&self.commands, |_, _, cx| cx.notify()));
        } else {
            self.commands = cx.new(|_| Rc::default());
        }
        self.source = source;
    }

    fn apply_update(&mut self, update: Update, w: &mut Window, cx: &mut Context<Self>) {
        let mut issue = update
            .project_error
            .map(|e| format!("磁盘版本未启用，请修复后刷新。{e}"));
        if let Some(commands) = update.commands {
            match commands {
                Ok(table) if self.commands.read(cx).as_ref() != &table => {
                    self.commands.update(cx, |old, cx| {
                        *old = Rc::new(table);
                        cx.notify();
                    });
                }
                Err(e) => issue = Some(e),
                _ => {}
            }
        }
        if let Some(LoadedFiles {
            tree,
            access,
            pages,
        }) = update.files
        {
            self.documents.access = access;
            self.documents.files = tree;
            self.documents.images.retain(|key, _| key.starts_with('/'));
            if !self.documents.files.contains(&self.documents.dir) {
                self.documents.dir.clear();
            }
            match pages {
                Ok(model) => {
                    self.catalog = Arc::new(model);
                    self.init_forms(w, cx);
                    let valid = |id: &String| {
                        id.starts_with('/') || self.catalog.pages.iter().any(|p| p.id == *id)
                    };
                    if self.comparison.as_ref().is_some_and(|(id, _)| !valid(id)) {
                        self.comparison = None;
                    }
                    self.tabs.retain(valid);
                }
                Err(e) => {
                    self.explorer = true;
                    issue = Some(e);
                }
            }
        }
        if !self.tabs.contains(&self.active) && !self.catalog.home.is_empty() {
            self.navigate(self.catalog.home.clone(), w, cx);
        } else {
            self.load_visible(w, cx);
        }
        if let Some(error) = issue {
            self.message = error;
            if self.catalog.version.is_empty() {
                self.explorer = true;
            }
        }
    }

    pub(crate) fn reload(&mut self, w: &Window, cx: &mut Context<Self>) {
        let source = self.source.clone();
        let known = (!self.catalog.version.is_empty()).then(|| self.catalog.clone());
        self.run_named(
            "正在加载工作台",
            w,
            cx,
            move || Update::load(&source, known.as_deref()),
            |s, update, w, cx| s.apply_update(update, w, cx),
        );
    }

    fn can_leave(&mut self, cx: &mut Context<Self>) -> bool {
        if self.documents.has_drafts(cx) {
            self.message = "请先保存或关闭未保存的工作台文件".into();
            cx.notify();
            return false;
        }
        true
    }

    fn clear_server(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.reset_server_tools(w, cx);
        self.confirm = None;
        self.output.clear();
        self.apps.clear();
        self.records.clear();
        self.message.clear();
        for field in ["name", "apps_filter", "server_note", "file", "rename"] {
            self.set(field, String::new(), w, cx);
        }
    }

    pub(crate) fn disconnect(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.busy() || !self.can_leave(cx) || !self.children_closed(cx) {
            return;
        }
        if let Some(conn) = self.source.connection() {
            conn.api.revoke();
            self.desk.borrow_mut().bindings.remove(&conn.url);
        }
        self.clear_server(w, cx);
        self.server_form = None;
        self.bind(Workspace::Disconnected, cx);
        self.cancel_login(w, cx);
        w.set_window_title("TraaAuth");
    }

    pub(crate) fn load_apps(&mut self, conn: Connection, w: &mut Window, cx: &mut Context<Self>) {
        if self.source.connection().is_some_and(|c| c.url != conn.url) {
            return;
        }
        let signing_in = self.needs_login();
        let source = Workspace::Workbench(conn.clone());
        let known = (!signing_in && !self.catalog.version.is_empty()).then(|| self.catalog.clone());
        self.run_named(
            if signing_in {
                "正在验证管理令牌"
            } else {
                "正在刷新软件列表"
            },
            w,
            cx,
            move || {
                let update = Update::load(&source, known.as_deref())?;
                let apps = conn.api.list_apps(None)?;
                Ok((conn, apps, update))
            },
            move |s, (conn, apps, update), w, cx| {
                if signing_in {
                    let url = conn.url.clone();
                    if s.login.as_ref().is_none_or(|f| f.url != url) || s.get("address", cx) != url
                    {
                        return;
                    }
                    if let Some(current) = s.source.connection() {
                        if let Err(error) = current.api.renew(&conn.api) {
                            s.message = error;
                            return;
                        }
                        s.commands.update(cx, |_, cx| cx.notify());
                    } else {
                        s.bind(Workspace::Workbench(conn), cx);
                        // 仅首次认证展开紧凑窗口。重新认证或手动放大后保留当前布局。
                        if !w.is_maximized()
                            && !w.is_fullscreen()
                            && w.bounds().size.width < w.rem_size() * 48.
                        {
                            w.zoom_window();
                        }
                    }
                    s.login = None;
                    w.set_window_title(&format!("TraaAuth · {url}"));
                    {
                        let mut desk = s.desk.borrow_mut();
                        desk.history.servers.retain(|u| u != &url);
                        desk.history.servers.insert(0, url);
                    }
                    persist(&s.desk, cx);
                }
                s.apps = apps;
                s.apply_update(update, w, cx)
            },
        );
    }

    pub(crate) fn cancel_server_form(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.server_form = None;
        self.confirm = None;
        self.message.clear();
        self.inputs["apps_filter"].update(cx, |s, cx| s.focus(w, cx));
        cx.notify();
    }
}

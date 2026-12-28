use super::*;
use crate::workspace::Snapshot;
use gpui_kit::component::{WindowExt, button::ButtonVariant};
use std::sync::Arc;

impl Studio {
    pub(super) fn bind(&mut self, source: Workspace, _cx: &mut Context<Self>) {
        self.login_task = None;
        self.scope_busy = false;
        self.inflight = 0;
        self.page.clear();
        self.filters.clear();
        self.local_search.clear();
        self.inputs.clear();
        self.textareas.clear();
        self.inline.clear();
        self.data.clear();
        self.data_seq = 0;
        self.pending.clear();
        self.tables.clear();
        self.message.clear();
        self.catalog = Arc::default();
        self.commands = Rc::default();
        self.dialog = None;
        self.sheet = None;
        self.documents = Default::default();
        self.doc_tabs.clear();
        self.doc_active.clear();
        self.source = source;
        self.app = Value::Null;
    }

    /// 切换范围前处理未保存的草稿：有草稿时确认，确认后执行 action。
    pub(super) fn confirm_leave(
        &mut self,
        action: impl FnOnce(&mut Self, &mut Window, &mut Context<Self>) + 'static,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.documents.has_drafts(cx) {
            action(self, w, cx);
            return;
        }
        let studio = cx.entity();
        type Leave = Box<dyn FnOnce(&mut Studio, &mut Window, &mut Context<Studio>)>;
        let action: std::rc::Rc<std::cell::RefCell<Option<Leave>>> =
            std::rc::Rc::new(std::cell::RefCell::new(Some(Box::new(action))));
        w.open_alert_dialog(cx, move |alert, _, _| {
            let studio = studio.clone();
            let action = action.clone();
            alert
                .title("有未保存的草稿")
                .description("离开当前工作区会丢弃未保存的修改。")
                .show_cancel(true)
                .ok_text("丢弃草稿并继续")
                .cancel_text("取消")
                .ok_variant(ButtonVariant::Danger)
                .on_ok(move |_, w, cx| {
                    let studio = studio.clone();
                    let pending = action.borrow_mut().take();
                    if let Some(action) = pending {
                        studio.update(cx, |s, cx| {
                            s.documents.drafts.clear();
                            action(s, w, cx);
                        });
                    }
                    true
                })
        });
    }

    pub(super) fn apply_snapshot(
        &mut self,
        snapshot: Snapshot,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<(), String> {
        let mut issue = snapshot
            .project_error
            .map(|error| format!("磁盘版本未启用，请修复后刷新。{error}"));
        if let Some(commands) = snapshot.commands {
            match commands {
                Ok(mut table) => {
                    if table.brand.is_empty() {
                        table.brand = "TraaAuth".into();
                    }
                    if self.commands.as_ref() != &table {
                        self.commands = Rc::new(table);
                    }
                }
                Err(error) => issue = Some(error),
            }
        }
        if let Some(files) = snapshot.files {
            let previous_home = self.catalog.home.clone();
            self.documents.access = files.access;
            self.documents.files = files.entries.into();
            self.documents.images.retain(|key, _| key.starts_with('/'));
            match files.catalog {
                Ok(model) => {
                    let home = model.home.clone();
                    self.catalog = Arc::new(model);
                    if matches!(self.source, Workspace::Workbench(_))
                        && let Some(page) = self.catalog.page(&home)
                    {
                        self.center_label = page.label.clone();
                    }
                    let valid = self.catalog.page(&self.page).is_some();
                    if !valid {
                        self.navigate(home, None, w, cx);
                    } else if self.page == previous_home || true {
                        let page = self.page.clone();
                        self.navigate(page, None, w, cx);
                    }
                }
                Err(error) => {
                    issue = Some(error);
                    self.page.clear();
                    self.catalog = Arc::default();
                }
            }
        }
        if let Some(error) = issue {
            if self.catalog.pages.is_empty() {
                self.message = error;
            } else {
                w.push_notification(Notification::warning(error), cx);
            }
        }
        Ok(())
    }

    pub(super) fn reload_scope(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.source.connection().is_none() || self.scope_busy {
            return;
        }
        let source = self.source.clone();
        let known = (!self.catalog.version.is_empty()).then(|| self.catalog.clone());
        self.scope_busy = true;
        cx.notify();
        self.run_async(
            w,
            cx,
            move || source.snapshot(known.as_deref()),
            |s, result, w, cx| {
                s.scope_busy = false;
                match result {
                    Ok(snapshot) => {
                        if let Err(error) = s.apply_snapshot(snapshot, w, cx) {
                            s.report_error(error, w, cx);
                        }
                    }
                    Err(error) => s.report_error(error, w, cx),
                }
            },
        );
    }

    pub(super) fn open_software(&mut self, id: String, w: &mut Window, cx: &mut Context<Self>) {
        if self.scope_busy {
            return;
        }
        let Some(conn) = self.source.connection().cloned() else {
            return;
        };
        if matches!(&self.source, Workspace::Cloud(_, current) if current == &id) {
            return;
        }
        self.confirm_leave(
            move |s, w, cx| {
                s.scope_busy = true;
                s.message.clear();
                cx.notify();
                s.run_async(
                    w,
                    cx,
                    move || {
                        let api = conn.api.clone();
                        let apps = api.list_apps(Some(&json!(id)))?;
                        let app = apps
                            .into_iter()
                            .next()
                            .ok_or("请确认当前软件仍然存在并刷新")?;
                        let source = Workspace::Cloud(
                            crate::workspace::Connection {
                                url: conn.url.clone(),
                                api,
                            },
                            id,
                        );
                        let snapshot = source.snapshot(None)?;
                        let all = source
                            .connection()
                            .map(|conn| conn.api.list_apps(None))
                            .transpose()?
                            .unwrap_or_default();
                        Ok((app, all, snapshot))
                    },
                    move |s, result, w, cx| {
                        s.scope_busy = false;
                        match result {
                            Ok((app, all, snapshot)) => {
                                let id = app["id"].as_str().unwrap_or_default().to_owned();
                                let conn = s.source.connection().cloned();
                                if let Some(conn) = conn {
                                    s.bind(
                                        Workspace::Cloud(
                                            crate::workspace::Connection {
                                                url: conn.url,
                                                api: conn.api,
                                            },
                                            id,
                                        ),
                                        cx,
                                    );
                                }
                                s.app = app;
                                s.apps = all;
                                if let Err(error) = s.apply_snapshot(snapshot, w, cx) {
                                    s.report_error(error, w, cx);
                                }
                                cx.notify();
                            }
                            Err(error) => s.report_error(error, w, cx),
                        }
                    },
                );
            },
            w,
            cx,
        );
    }

    pub(super) fn open_center(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.scope_busy || self.source.connection().is_none() {
            return;
        }
        if matches!(self.source, Workspace::Workbench(_)) {
            let home = self.catalog.home.clone();
            if !home.is_empty() {
                self.navigate(home, None, w, cx);
            }
            return;
        }
        self.confirm_leave(
            move |s, w, cx| {
                let Some(conn) = s.source.connection().cloned() else {
                    return;
                };
                s.scope_busy = true;
                s.message.clear();
                cx.notify();
                s.run_async(
                    w,
                    cx,
                    move || {
                        let source = Workspace::Workbench(crate::workspace::Connection {
                            url: conn.url.clone(),
                            api: conn.api.clone(),
                        });
                        let snapshot = source.snapshot(None)?;
                        let apps = conn.api.list_apps(None)?;
                        Ok((snapshot, apps))
                    },
                    move |s, result, w, cx| {
                        s.scope_busy = false;
                        match result {
                            Ok((snapshot, apps)) => {
                                let conn = s.source.connection().cloned();
                                if let Some(conn) = conn {
                                    s.bind(
                                        Workspace::Workbench(crate::workspace::Connection {
                                            url: conn.url,
                                            api: conn.api,
                                        }),
                                        cx,
                                    );
                                }
                                s.apps = apps;
                                if let Err(error) = s.apply_snapshot(snapshot, w, cx) {
                                    s.report_error(error, w, cx);
                                }
                                cx.notify();
                            }
                            Err(error) => s.report_error(error, w, cx),
                        }
                    },
                );
            },
            w,
            cx,
        );
    }

    pub(super) fn open_maintenance(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.scope_busy || self.source.connection().is_none() {
            return;
        }
        self.confirm_leave(
            move |s, w, cx| {
                let Some(conn) = s.source.connection().cloned() else {
                    return;
                };
                s.scope_busy = true;
                cx.notify();
                s.run_async(
                    w,
                    cx,
                    move || {
                        let source = Workspace::Maintenance(crate::workspace::Connection {
                            url: conn.url.clone(),
                            api: conn.api,
                        });
                        source.snapshot(None)
                    },
                    move |s, result, w, cx| {
                        s.scope_busy = false;
                        match result {
                            Ok(snapshot) => {
                                let conn = s.source.connection().cloned();
                                if let Some(conn) = conn {
                                    s.bind(
                                        Workspace::Maintenance(crate::workspace::Connection {
                                            url: conn.url,
                                            api: conn.api,
                                        }),
                                        cx,
                                    );
                                }
                                if let Err(error) = s.apply_snapshot(snapshot, w, cx) {
                                    s.report_error(error, w, cx);
                                }
                                cx.notify();
                            }
                            Err(error) => s.report_error(error, w, cx),
                        }
                    },
                );
            },
            w,
            cx,
        );
    }

    pub(super) fn open_resource(
        &mut self,
        path: String,
        line: Option<u32>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(page) = self
            .catalog
            .pages
            .iter()
            .find(|page| page.blocks.iter().any(|block| block["kind"] == "explorer"))
            .map(|page| page.id.clone())
        else {
            self.message = "当前工作区没有资源页面".into();
            cx.notify();
            return;
        };
        if self.page != page {
            self.navigate(page, None, w, cx);
        }
        self.edit_file(path, line, w, cx);
    }

    pub(super) fn reload_apps(&mut self, w: &Window, cx: &mut Context<Self>) {
        let Some(conn) = self.source.connection().cloned() else {
            return;
        };
        self.run_async(
            w,
            cx,
            move || conn.api.list_apps(None),
            |s, result, _, cx| {
                if let Ok(apps) = result {
                    s.apps = apps;
                    cx.notify();
                }
            },
        );
    }

    pub(super) fn save_server_note(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let Some(conn) = self.source.connection().cloned() else {
            return;
        };
        let note = self.server_note_input.read(cx).value().trim().to_owned();
        {
            let mut desk = self.desk.borrow_mut();
            if note.is_empty() {
                desk.history.server_notes.remove(&conn.url);
            } else {
                desk.history.server_notes.insert(conn.url, note);
            }
        }
        crate::persist(&self.desk, cx);
        self.toast("备注已保存", w, cx);
    }

    pub(super) fn set_login_address(
        &self,
        address: String,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Some(form) = &self.login {
            form.address
                .update(cx, |input, cx| input.set_value(address, w, cx));
        }
    }

    pub(super) fn choose_server(&mut self, url: String, w: &mut Window, cx: &mut Context<Self>) {
        if self.scope_busy {
            return;
        }
        if self.source.connection().is_none() {
            login::choose_server(self, url, w, cx);
            return;
        }
        if url.is_empty() {
            login::start_other_server(self, w, cx);
            return;
        }
        if self.source.connection().is_some_and(|conn| conn.url == url) {
            return;
        }
        if crate::activate(&self.desk, &url, Some(w.window_handle().window_id()), cx) {
            return;
        }
        login::start_other_server(self, w, cx);
        self.set_login_address(url, w, cx);
        self.load_login(w, cx);
    }

    pub(super) fn command(&mut self, id: &str, w: &mut Window, cx: &mut Context<Self>) {
        match id {
            "refresh" => {
                if self.needs_login() {
                    self.load_login(w, cx);
                } else if self.page_has_explorer() {
                    self.reload_scope(w, cx);
                } else {
                    self.refresh_page(w, cx);
                    self.reload_apps(w, cx);
                }
            }
            "preferences" | "manual" => {
                if self.catalog.page(id).is_some() {
                    self.navigate(id.to_owned(), None, w, cx);
                }
            }
            "disconnect" => self.disconnect(w, cx),
            _ => {}
        }
    }

    pub(super) fn page_has_explorer(&self) -> bool {
        self.catalog
            .page(&self.page)
            .is_some_and(|page| page.blocks.iter().any(|block| block["kind"] == "explorer"))
    }

    pub(super) fn disconnect(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.scope_busy {
            return;
        }
        self.confirm_leave(
            move |s, w, cx| {
                if let Some(conn) = s.source.connection() {
                    conn.api.revoke();
                }
                login::reset_to_login(s, w, cx);
            },
            w,
            cx,
        );
    }
}

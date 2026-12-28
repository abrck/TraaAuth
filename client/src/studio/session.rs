use super::*;
use crate::workspace::Snapshot;
use gpui_kit::component::{WindowExt, button::ButtonVariant};
use std::sync::Arc;

impl Studio {
    pub(super) fn bind(&mut self, source: Workspace, w: &mut Window, cx: &mut Context<Self>) {
        self.login_seq += 1;
        self.scope_busy = false;
        self.reload_again = false;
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
        // 切换工作区时关闭窗口上的弹层，避免留下没有内容的空对话框/抽屉。
        if self.dialog.take().is_some() {
            w.close_dialog(cx);
        }
        if self.sheet.take().is_some() {
            w.close_sheet(cx);
        }
        self.documents = Default::default();
        self.doc_tabs.clear();
        self.doc_active.clear();
        self.source = source;
        self.app = Value::Null;
        // 备注属于服务器，切换范围时换成当前服务器的记录，避免把上一台的备注写过去。
        let note = self
            .source
            .connection()
            .and_then(|conn| {
                self.desk
                    .borrow()
                    .history
                    .server_notes
                    .get(&conn.url)
                    .cloned()
            })
            .unwrap_or_default();
        self.server_note_input
            .update(cx, |input, cx| input.set_value(note, w, cx));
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
            self.documents.access = files.access;
            self.documents.files = files.entries.into();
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
                    } else {
                        let page = self.page.clone();
                        self.navigate(page, None, w, cx);
                    }
                }
                Err(error) => {
                    if !keeps_previous_catalog(&self.catalog) {
                        // 配置首次加载失败时保留资源入口，管理员可从资源树修复后重新加载。
                        self.catalog = Arc::new(repair_catalog());
                        let home = self.catalog.home.clone();
                        self.navigate(home, None, w, cx);
                        self.message = error;
                        cx.notify();
                    } else {
                        // 重新加载失败时保留上一次可用的页面和标题，继续在原页面修复资源。
                        issue = Some(error);
                    }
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
        if self.source.connection().is_none() {
            return;
        }
        if self.scope_busy {
            // 已有范围加载在途（例如切换软件或刚保存后的上一轮快照）；完成后按最新版本补加载一次。
            self.reload_again = true;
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
                if s.reload_again && !s.scope_busy {
                    s.reload_again = false;
                    s.reload_scope(w, cx);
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
                                        w,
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
                                        w,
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
                                        w,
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

    /// 刷新软件列表并同步当前软件摘要，再按最新摘要刷新当前页面和页内表单默认值。
    pub(super) fn reload_apps(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let Some(conn) = self.source.connection().cloned() else {
            return;
        };
        self.run_async(
            w,
            cx,
            move || conn.api.list_apps(None),
            |s, result, w, cx| {
                if let Ok(apps) = result {
                    if let Workspace::Cloud(_, id) = &s.source
                        && let Some(app) = apps
                            .iter()
                            .find(|app| app["id"].as_str() == Some(id.as_str()))
                    {
                        s.app = app.clone();
                    }
                    s.apps = apps;
                }
                s.refresh_page_data(w, cx);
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
            login::start_other_server(self, String::new(), w, cx);
            return;
        }
        if self.source.connection().is_some_and(|conn| conn.url == url) {
            return;
        }
        if crate::activate(&self.desk, &url, Some(w.window_handle().window_id()), cx) {
            return;
        }
        login::start_other_server(self, url, w, cx);
    }

    pub(super) fn command(&mut self, id: &str, w: &mut Window, cx: &mut Context<Self>) {
        match id {
            "refresh" => {
                if self.needs_login() {
                    self.load_login(w, cx);
                } else if self.page_has_explorer() {
                    self.reload_scope(w, cx);
                } else if matches!(self.source, Workspace::Cloud(..)) {
                    // 先取最新软件摘要，再刷新当前页面。
                    self.reload_apps(w, cx);
                } else {
                    self.refresh_page_data(w, cx);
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

/// 配置加载失败时是否保留上一版目录：已加载过页面才保留，首次加载使用资源修复页。
fn keeps_previous_catalog(catalog: &Catalog) -> bool {
    !catalog.pages.is_empty()
}

/// 页面配置无法加载时使用的最小资源页，用于从当前工作区资源树修复入口和引用。
fn repair_catalog() -> Catalog {
    Catalog {
        version: String::new(),
        home: "resources".into(),
        groups: vec![("开发".into(), vec![0])],
        pages: vec![catalog::Page {
            id: "resources".into(),
            label: "资源".into(),
            group: "开发".into(),
            icon: Some("folder-open".into()),
            description: Some("页面配置加载失败，修复资源后重新加载".into()),
            blocks: Arc::from([json!({"kind": "explorer"})]),
            path: String::new(),
        }],
    }
}

#[cfg(test)]
mod tests {
    use super::{keeps_previous_catalog, repair_catalog};
    use crate::catalog::Catalog;
    use serde_json::json;

    #[test]
    fn failed_reload_keeps_a_loaded_catalog_and_first_load_gets_the_resource_page() {
        assert!(!keeps_previous_catalog(&Catalog::default()));
        let repair = repair_catalog();
        assert!(keeps_previous_catalog(&repair));
        assert_eq!(repair.home, "resources");
        assert_eq!(repair.pages.len(), 1);
        assert_eq!(repair.pages[0].id, "resources");
        assert_eq!(
            repair.pages[0].blocks.as_ref(),
            &[json!({"kind": "explorer"})]
        );
        assert!(repair.groups.iter().any(|(_, pages)| pages == &vec![0]));
    }
}

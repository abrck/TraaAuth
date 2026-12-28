use super::explorer::Creating;
use super::*;
use gpui_kit::Focusable;

#[cfg(test)]
impl Studio {
    pub fn probe_idle(&self) -> bool {
        self.inflight == 0 && !self.scope_busy
    }
    pub fn probe_page(&self) -> String {
        self.page.clone()
    }
    pub fn probe_brand(&self) -> String {
        self.commands.brand.clone()
    }
    pub fn probe_pages(&self) -> usize {
        self.catalog.pages.len()
    }
    pub fn probe_app_id(&self) -> String {
        self.app["id"].as_str().unwrap_or_default().to_owned()
    }
    pub fn probe_app_name(&self) -> String {
        self.app["name"].as_str().unwrap_or_default().to_owned()
    }
    pub fn probe_revision(&self) -> u64 {
        self.app["revision"].as_u64().unwrap_or_default()
    }
    pub fn probe_center_label(&self) -> String {
        self.center_label.clone()
    }
    pub fn probe_software_names(&self) -> Vec<String> {
        self.apps
            .iter()
            .filter_map(|app| app["name"].as_str().map(str::to_owned))
            .collect()
    }
    pub fn probe_message(&self) -> String {
        self.message.clone()
    }
    pub fn probe_login_page(&self) -> bool {
        self.login.as_ref().is_some_and(|form| form.page.is_some())
    }
    pub fn probe_login_brand(&self) -> String {
        self.login
            .as_ref()
            .and_then(|form| form.page.as_ref())
            .map(|page| page.brand.clone())
            .unwrap_or_default()
    }
    pub fn probe_address_focused(&self, w: &Window, cx: &App) -> bool {
        self.login
            .as_ref()
            .is_some_and(|form| form.address.focus_handle(cx).is_focused(w))
    }
    pub fn probe_token_empty_masked(&self, cx: &App) -> bool {
        self.login.as_ref().is_some_and(|form| {
            let token = form.token.read(cx);
            token.value().is_empty() && token.presentation().is_masked()
        })
    }
    pub fn probe_set_address(&self, address: &str, w: &mut Window, cx: &mut Context<Self>) {
        if let Some(form) = &self.login {
            form.address
                .update(cx, |input, cx| input.set_value(address, w, cx));
        }
    }
    pub fn probe_load_login(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.load_login(w, cx);
    }
    pub fn probe_set_token(&self, token: &str, w: &mut Window, cx: &mut Context<Self>) {
        if let Some(form) = &self.login {
            form.token
                .update(cx, |input, cx| input.set_value(token, w, cx));
        }
    }
    pub fn probe_connect(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.connect(w, cx);
    }
    pub fn probe_revoke(&mut self) {
        if let Some(conn) = self.source.connection() {
            conn.api.revoke();
        }
    }
    pub fn probe_signed_in(&self) -> bool {
        self.source
            .connection()
            .is_some_and(|conn| conn.api.signed_in())
    }
    pub fn probe_nav(&mut self, page: &str, w: &mut Window, cx: &mut Context<Self>) {
        self.navigate(page.to_owned(), None, w, cx);
    }
    pub fn probe_refresh(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.refresh_page(w, cx);
    }
    pub fn probe_open_software(&mut self, id: &str, w: &mut Window, cx: &mut Context<Self>) {
        self.open_software(id.to_owned(), w, cx);
    }
    pub fn probe_open_center(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.open_center(w, cx);
    }
    pub fn probe_open_maintenance(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.open_maintenance(w, cx);
    }
    pub fn probe_disconnect(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.disconnect(w, cx);
    }
    pub fn probe_slot_json(&self, needle: &str) -> Option<Value> {
        self.data.values().find_map(|slot| {
            let text = slot.result.to_string();
            if text.contains(needle) && !slot.result.is_null() && !slot.loading {
                Some(slot.result.clone())
            } else {
                None
            }
        })
    }
    pub fn probe_dashboard(&self) -> Option<Value> {
        self.data
            .values()
            .find(|slot| slot.result.get("status").is_some() && slot.result.get("items").is_some())
            .map(|slot| slot.result.clone())
    }
    pub fn probe_code_ready(&self) -> bool {
        self.data
            .values()
            .any(|slot| slot.result.get("c11").is_some() && slot.result.get("lua").is_some())
    }
    pub fn probe_errors(&self) -> Vec<String> {
        self.data
            .values()
            .filter_map(|slot| slot.error.clone())
            .collect()
    }
    pub fn probe_table(&self, at: &str) -> Option<(usize, bool, usize)> {
        let slot = self.data.get(&format!("table:{}:{at}", self.page))?;
        let rows = slot.result["items"].as_array().map_or(0, Vec::len);
        let after = slot
            .result
            .get("after")
            .is_some_and(|value| !value.is_null());
        let page = self
            .tables
            .get(at)
            .map_or(1, |state| state.previous.len() + 1);
        Some((rows, after, page))
    }
    pub fn probe_table_page(
        &mut self,
        at: &str,
        delta: i32,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.table_page(at, delta, w, cx);
    }
    pub fn probe_select(&mut self, at: &str, ids: &[String]) {
        let table = self.tables.entry(at.to_owned()).or_default();
        for id in ids {
            table.selected.insert(id.clone());
        }
    }
    pub fn probe_selected(&self, at: &str) -> usize {
        self.tables.get(at).map_or(0, |table| table.selected.len())
    }
    pub fn probe_set_filter(
        &mut self,
        name: &str,
        value: &str,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.filters.insert(name.to_owned(), value.to_owned());
        let key = format!("filter:{name}");
        if let Some(input) = self.inputs.get(&key) {
            input.update(cx, |input, cx| input.set_value(value, w, cx));
        }
        self.refresh_page(w, cx);
    }
    pub fn probe_set_inline_input(
        &mut self,
        key: &str,
        value: &str,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Some(input) = self.inputs.get(key) {
            input.update(cx, |input, cx| input.set_value(value, w, cx));
        }
        if let Some(area) = self.textareas.get(key) {
            area.update(cx, |area, cx| area.set_value(value, w, cx));
        }
        if !self.inputs.contains_key(key) && !self.textareas.contains_key(key) {
            self.inline
                .insert(key.to_owned(), Value::String(value.to_owned()));
        }
    }
    pub fn probe_dialog_input(
        &mut self,
        name: &str,
        value: &str,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(dialog) = &self.dialog else { return };
        if let Some(input) = dialog.inputs.get(name) {
            input.update(cx, |input, cx| input.set_value(value, w, cx));
        }
        if let Some(area) = dialog.textareas.get(name) {
            area.update(cx, |area, cx| area.set_value(value, w, cx));
        }
    }
    pub fn probe_dialog_error(&self) -> Option<String> {
        self.dialog.as_ref().and_then(|dialog| dialog.error.clone())
    }
    pub fn probe_submit_dialog(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.submit_dialog(w, cx);
    }
    pub fn probe_dialog_open(&self) -> bool {
        self.dialog.is_some()
    }
    pub fn probe_sheet_result(&self) -> Option<Value> {
        match self.sheet.as_ref()? {
            forms::SheetState::Result { result, .. } => Some(result.clone()),
            _ => None,
        }
    }
    pub fn probe_choose_server(&mut self, address: &str, w: &mut Window, cx: &mut Context<Self>) {
        self.choose_server(address.to_owned(), w, cx);
    }
    pub fn probe_issue(&mut self, count: u64, w: &mut Window, cx: &mut Context<Self>) {
        let cmd = json!({
            "label": "生成卡密",
            "form": {"title": "生成卡密", "fields": [
                {"name": "count", "label": "发卡数量", "type": "number", "default": 1},
                {"name": "hours", "label": "有效时长（小时）", "type": "number"}
            ]},
            "request": {"op": "invoke", "action": "issue_many", "input": {"count": "$form.count", "hours": "$form.hours"}},
            "result": "sheet",
            "success": "卡密已生成"
        });
        let ctx = CmdContext {
            page: self.page.clone(),
            table: Some("0".into()),
            row: None,
        };
        self.trigger_command(&cmd, ctx, w, cx);
        if self.dialog.is_some() {
            self.probe_dialog_input("count", &count.to_string(), w, cx);
        }
    }
    pub fn probe_import_text(&mut self, text: &str, w: &mut Window, cx: &mut Context<Self>) {
        let cmd = json!({
            "label": "导入卡密",
            "form": {"fields": [{"name": "text", "label": "内容", "type": "textarea"}]},
            "preflight": {"op": "invoke", "action": "import_text_preview", "input": {"text": "$form.text"}},
            "request": {"op": "invoke", "action": "import_text", "input": {"text": "$form.text", "plan": "$result.plan"}}
        });
        let ctx = CmdContext {
            page: self.page.clone(),
            table: Some("0".into()),
            row: None,
        };
        self.trigger_command(&cmd, ctx, w, cx);
        assert!(self.dialog.is_some(), "导入卡密对话框");
        self.probe_dialog_input("text", text, w, cx);
    }
    pub fn probe_table_result(&self, at: &str) -> Option<Value> {
        self.data
            .get(&format!("table:{}:{at}", self.page))
            .map(|slot| slot.result.clone())
    }
    pub fn probe_submit_inline_with(
        &mut self,
        page: &str,
        path: &str,
        submit: &Value,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.submit_inline(submit, page, path, w, cx);
    }
    pub fn probe_bulk_ban(&mut self, at: &str, w: &mut Window, cx: &mut Context<Self>) {
        let cmd = json!({
            "label": "封禁",
            "requires_selection": true,
            "chunk": 20,
            "request": {"op": "invoke", "action": "ban", "input": {"ids": "$selected"}}
        });
        let ctx = CmdContext {
            page: self.page.clone(),
            table: Some(at.to_owned()),
            row: None,
        };
        self.trigger_command(&cmd, ctx, w, cx);
    }
    pub fn probe_create_data(
        &mut self,
        key: &str,
        source: &str,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let cmd = json!({
            "label": "新建数据",
            "form": {"fields": [
                {"name": "key", "label": "数据键", "required": true},
                {"name": "source", "label": "数据 JSON", "type": "textarea", "default": "{}"}
            ]},
            "request": {"op": "data_create", "input": {"key": "$form.key", "source": "$form.source"}}
        });
        let ctx = CmdContext {
            page: self.page.clone(),
            table: Some("1".into()),
            row: None,
        };
        self.trigger_command(&cmd, ctx, w, cx);
        assert!(self.dialog.is_some(), "新建数据对话框");
        self.probe_dialog_input("key", key, w, cx);
        self.probe_dialog_input("source", source, w, cx);
    }
    pub fn probe_submit_inline(
        &mut self,
        page: &str,
        path: &str,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let submit = json!({
            "label": "保存设置",
            "tone": "primary",
            "request": {"op": "edit", "input": {"name": "$form.name", "settings": {"description": "$form.description"}}},
            "result": "none"
        });
        self.submit_inline(&submit, page, path, w, cx);
    }
    pub fn probe_active_doc(&self) -> String {
        self.doc_active.clone()
    }
    pub fn probe_create_file(&mut self, name: &str, w: &mut Window, cx: &mut Context<Self>) {
        self.explorer_inputs
            .file
            .update(cx, |input, cx| input.set_value(name, w, cx));
        self.documents.creating = Some(Creating::File);
        self.apply_creating(w, cx);
    }
    pub fn probe_edit_file(&mut self, path: &str, w: &mut Window, cx: &mut Context<Self>) {
        self.edit_file(path.to_owned(), None, w, cx);
    }
    pub fn probe_set_editor(
        &mut self,
        key: &str,
        text: &str,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Some(draft) = self.documents.drafts.get(key) {
            draft
                .text
                .update(cx, |editor, cx| editor.set_value(text, w, cx));
        }
    }
    pub fn probe_save_document(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.save_document(w, cx);
    }
    pub fn probe_has_drafts(&self, cx: &App) -> bool {
        self.documents.has_drafts(cx)
    }
    pub fn probe_maintenance_access(&self) -> bool {
        self.documents.access.is_some()
    }
    pub fn probe_commands(&self) -> Vec<String> {
        self.commands.items.iter().map(|c| c.id.clone()).collect()
    }
    pub fn probe_has_file(&self, path: &str) -> bool {
        self.documents.files.contains(path)
    }
    pub fn probe_pending(&self) -> usize {
        self.pending.len()
    }
    pub fn probe_trigger_command(&mut self, cmd: &Value, w: &mut Window, cx: &mut Context<Self>) {
        let ctx = CmdContext {
            page: self.page.clone(),
            table: None,
            row: None,
        };
        self.trigger_command(cmd, ctx, w, cx);
    }
    pub fn probe_dialog_busy(&self) -> bool {
        self.dialog.as_ref().is_some_and(|dialog| dialog.busy)
    }
    pub fn probe_dialog_id(&self) -> Option<u64> {
        self.dialog.as_ref().map(|dialog| dialog.id)
    }
    /// 取消当前对话框（等价底部「取消」），返回之前是否有打开的对话框。
    pub fn probe_cancel_dialog(&mut self, w: &mut Window, cx: &mut Context<Self>) -> bool {
        let open = self.dialog.is_some();
        self.dismiss_dialog(w, cx);
        open
    }
    /// 模拟平台关闭请求：有草稿时弹出丢弃确认并返回 true，否则返回 false。
    pub fn probe_request_close(&mut self, w: &mut Window, cx: &mut Context<Self>) -> bool {
        if self.documents.has_drafts(cx) {
            self.close_window(w, cx);
            true
        } else {
            false
        }
    }
}

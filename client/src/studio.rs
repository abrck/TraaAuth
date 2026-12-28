use super::*;
mod blocks;
mod explorer;
mod forms;
mod launcher;
mod list;
mod login;
#[cfg(test)]
mod probe;
mod render;
mod session;
mod table;
use crate::catalog::{Catalog, Commands};
use crate::remote::Remote;
use crate::workspace::Workspace;
use gpui_kit::component::{
    ActiveTheme, Sizable, WindowExt,
    button::ButtonVariant,
    input::InputEvent,
    input::{InputState, TextareaState},
    notification::Notification,
    spinner::Spinner,
};
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;

#[derive(Clone, Default)]
pub(super) struct DataSlot {
    pub(super) result: Value,
    pub(super) error: Option<String>,
    pub(super) loading: bool,
    pub(super) generation: u64,
}

impl DataSlot {
    pub(super) fn start(&mut self, generation: u64) {
        self.generation = generation;
        self.loading = true;
        self.error = None;
    }

    /// 只提交当前代次的结果，同一数据槽里晚到的旧响应直接丢弃。
    pub(super) fn settle(&mut self, generation: u64, result: Result<Value, String>) -> bool {
        if self.generation != generation {
            return false;
        }
        self.loading = false;
        match result {
            Ok(value) => {
                self.result = value;
                self.error = None;
            }
            Err(error) => self.error = Some(error),
        }
        true
    }
}

#[derive(Default)]
pub(super) struct TableState {
    pub(super) cursor: Option<Value>,
    pub(super) previous: Vec<Option<Value>>,
    pub(super) selected: BTreeSet<String>,
    /// 已勾选行的原值，翻页后仍能导出所选；与 selected 同步维护。
    pub(super) selected_rows: Vec<(String, Value)>,
}

impl TableState {
    /// 按行标识记录或取消勾选，行值随勾选保留。
    pub(super) fn mark(&mut self, id: String, row: Value, checked: bool) {
        if checked {
            if self.selected.insert(id.clone()) {
                self.selected_rows.push((id, row));
            }
        } else {
            self.unselect(&id);
        }
    }

    /// 取消勾选，同时丢弃保留的行值。
    pub(super) fn unselect(&mut self, id: &str) {
        self.selected.remove(id);
        self.selected_rows.retain(|(other, _)| other != id);
    }

    /// 翻页请求失败时回到请求前的游标位置。
    pub(super) fn rollback_page(&mut self, cursor: Option<Value>, previous: Vec<Option<Value>>) {
        self.cursor = cursor;
        self.previous = previous;
    }
}

/// 一次命令执行所处的页面、组件和行。表格命令才带 table，行命令才带 row。
#[derive(Clone, Default)]
pub(super) struct CmdContext {
    pub(super) page: String,
    pub(super) table: Option<String>,
    pub(super) row: Option<Value>,
}

#[derive(Clone)]
pub(super) struct Prepared {
    pub(super) op: String,
    pub(super) action: Option<String>,
    pub(super) input: Option<Value>,
}

impl Prepared {
    /// 相同操作和参数视为同一请求，用于忽略完成前的重复触发。
    pub(super) fn key(&self) -> String {
        let input = match &self.input {
            Some(input) => serde_json::to_string(input).unwrap_or_default(),
            None => "-".into(),
        };
        format!(
            "{}|{}|{input}",
            self.op,
            self.action.as_deref().unwrap_or_default()
        )
    }
}

pub(super) struct Studio {
    pub desk: Shared,
    pub source: Workspace,
    pub app: Value,
    pub(super) login: Option<login::LoginForm>,
    /// 每次登录尝试和重置都递增，只接受最新一次尝试的结果。
    pub(super) login_seq: u64,
    pub(super) commands: Rc<Commands>,
    pub(super) catalog: Arc<Catalog>,
    pub(super) center_label: String,
    pub(super) apps: Vec<Value>,
    pub(super) page: String,
    pub(super) filters: HashMap<String, String>,
    pub(super) local_search: HashMap<String, String>,
    pub(super) data: HashMap<String, DataSlot>,
    pub(super) data_seq: u64,
    pub(super) pending: BTreeSet<String>,
    pub(super) tables: HashMap<String, TableState>,
    pub(super) inputs: HashMap<String, Entity<InputState>>,
    pub(super) textareas: HashMap<String, Entity<TextareaState>>,
    pub(super) inline: HashMap<String, Value>,
    pub(super) message: String,
    pub(super) inflight: usize,
    pub(super) scope_busy: bool,
    /// 切换范围/加载仍在进行时又请求重新加载页面配置，完成后补做一次。
    pub(super) reload_again: bool,
    pub(super) dialog: Option<forms::DialogState>,
    pub(super) sheet: Option<forms::SheetState>,
    /// 每次打开或关闭对话框都递增，用于丢弃旧对话框实例的结果。
    pub(super) dialog_seq: u64,
    pub(super) server_note_input: Entity<InputState>,
    pub(super) documents: explorer::Documents,
    pub(super) doc_tabs: Vec<String>,
    pub(super) doc_active: String,
    /// 每次打开文档都递增，只有最新一次请求完成后才切换当前标签。
    pub(super) doc_seq: u64,
    pub(super) explorer_inputs: explorer::ExplorerInputs,
}

impl Studio {
    pub fn new(
        desk: Shared,
        address: Option<String>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let key = address
            .as_deref()
            .and_then(|value| Remote::origin(value).ok())
            .unwrap_or_default();
        let server_note_input = cx.new(|cx| InputState::new(w, cx));
        let explorer_inputs = explorer::ExplorerInputs::new(w, cx);
        let mut studio = Self {
            desk: desk.clone(),
            source: Workspace::Disconnected,
            app: Value::Null,
            login: None,
            login_seq: 0,
            commands: Rc::default(),
            catalog: Arc::default(),
            center_label: "管理软件".into(),
            apps: vec![],
            page: String::new(),
            filters: HashMap::new(),
            local_search: HashMap::new(),
            data: HashMap::new(),
            data_seq: 0,
            pending: BTreeSet::new(),
            tables: HashMap::new(),
            inputs: HashMap::new(),
            textareas: HashMap::new(),
            inline: HashMap::new(),
            message: String::new(),
            inflight: 0,
            scope_busy: false,
            reload_again: false,
            dialog: None,
            sheet: None,
            dialog_seq: 0,
            server_note_input,
            documents: Default::default(),
            doc_tabs: vec![],
            doc_active: String::new(),
            doc_seq: 0,
            explorer_inputs,
        };
        desk.borrow_mut()
            .windows
            .insert(key, (w.window_handle(), cx.weak_entity()));
        let weak = cx.weak_entity();
        w.on_window_should_close(cx, move |w, cx| {
            let Some(view) = weak.upgrade() else {
                return true;
            };
            let mut drafts = false;
            view.update(cx, |s, cx| {
                drafts = s.documents.has_drafts(cx);
                if drafts {
                    s.close_window(w, cx);
                }
            });
            !drafts
        });
        let appearance_desk = desk;
        w.observe_window_appearance(move |window, cx| {
            if appearance_desk.borrow().history.dark.is_none() {
                gpui_kit::component::Theme::sync_system_appearance(Some(window), cx);
            }
        })
        .detach();
        studio.login = Some(login::LoginForm::new(w, cx));
        if let Some(address) = address.filter(|value| !value.trim().is_empty()) {
            studio.set_login_address(address, w, cx);
            studio.load_login(w, cx);
        } else {
            studio.focus_address(w, cx);
        }
        studio
    }

    /// 关闭窗口前确认未保存的草稿；平台关闭请求与标题栏关闭按钮共用。
    pub(super) fn close_window(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if !self.documents.has_drafts(cx) {
            w.remove_window();
            return;
        }
        w.open_alert_dialog(cx, move |alert, _, _| {
            alert
                .title("草稿尚未保存")
                .description("丢弃未保存的修改并关闭窗口？")
                .show_cancel(true)
                .ok_text("丢弃并关闭")
                .cancel_text("继续编辑")
                .ok_variant(ButtonVariant::Danger)
                .on_ok(|_, w, _| {
                    w.remove_window();
                    true
                })
        });
    }

    /// 后台结果只提交给仍存活且仍绑定同一工作区的窗口；切换范围或关闭窗口后丢弃。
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

    pub(super) fn run_async<T: Send + 'static>(
        &mut self,
        w: &Window,
        cx: &mut Context<Self>,
        work: impl FnOnce() -> Result<T, String> + Send + 'static,
        done: impl FnOnce(&mut Self, Result<T, String>, &mut Window, &mut Context<Self>) + 'static,
    ) {
        let origin = self.source.clone();
        self.inflight += 1;
        cx.notify();
        let task = cx.background_executor().spawn(async move { work() });
        cx.spawn_in(w, async move |this, cx| {
            let response = task.await;
            Self::settle(this, cx, &origin, |s, w, cx| {
                s.inflight = s.inflight.saturating_sub(1);
                done(s, response, w, cx);
                cx.notify();
            });
        })
        .detach();
    }

    pub(super) fn toast(&self, message: impl Into<SharedString>, w: &mut Window, cx: &mut App) {
        w.push_notification(Notification::success(message), cx);
    }

    pub(super) fn report_error(&mut self, message: String, w: &mut Window, cx: &mut Context<Self>) {
        if self
            .source
            .connection()
            .is_some_and(|conn| !conn.api.signed_in())
        {
            login::unauthorized(self, w, cx);
            return;
        }
        w.push_notification(Notification::error(message), cx);
    }

    pub(super) fn context_value(&self) -> Value {
        let url = self
            .source
            .connection()
            .map(|conn| conn.url.clone())
            .unwrap_or_default();
        let local = self
            .source
            .connection()
            .and_then(|conn| conn.api.local_management_port());
        // 服务端按本地日历日分组趋势，需要当前的 UTC 偏移分钟数。
        let offset = jiff::ZonedDateTime::now().offset().seconds() / 60;
        json!({
            "url": url,
            "local": local,
            "offset": offset,
            "app": if matches!(self.source, Workspace::Cloud(..)) { self.app.clone() } else { Value::Null },
        })
    }

    pub(super) fn bindings_for(
        &self,
        ctx: &CmdContext,
        form: Option<&HashMap<String, Value>>,
        result: Option<&Value>,
    ) -> forms::Bindings {
        self.bindings_full(ctx, form, result, None)
    }

    pub(super) fn bindings_full(
        &self,
        ctx: &CmdContext,
        form: Option<&HashMap<String, Value>>,
        result: Option<&Value>,
        cursor: Option<Value>,
    ) -> forms::Bindings {
        let selected = ctx
            .table
            .as_ref()
            .and_then(|path| self.tables.get(path))
            .map(|table| table.selected.iter().cloned().collect::<Vec<_>>());
        forms::Bindings {
            form: form.cloned(),
            row: ctx.row.clone(),
            result: result.cloned(),
            selected,
            filters: self.filters.clone(),
            local_search: self.local_search.clone(),
            cursor,
            context: self.context_value(),
        }
    }

    pub(super) fn prepare_request(
        &self,
        request: &Value,
        bindings: &forms::Bindings,
    ) -> Result<Prepared, String> {
        forms::prepare_request(request, bindings)
    }

    pub(super) fn navigate(
        &mut self,
        page: String,
        overrides: Option<HashMap<String, String>>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.catalog.page(&page).is_none() {
            return;
        }
        self.page = page;
        self.message.clear();
        self.filters.clear();
        self.local_search.clear();
        self.inputs.clear();
        self.textareas.clear();
        self.inline.clear();
        self.data.clear();
        self.tables.clear();
        if let Some(overrides) = overrides {
            for (name, value) in overrides {
                if !value.is_empty() {
                    self.filters.insert(name, value);
                }
            }
        }
        self.prepare_page(w, cx);
        self.load_page_data(w, cx);
        cx.notify();
    }

    fn reset_tables(&mut self) {
        for table in self.tables.values_mut() {
            table.cursor = None;
            table.previous.clear();
            table.selected.clear();
            table.selected_rows.clear();
        }
    }

    /// 刷新当前页面数据并重置分页与勾选；保留页内表单已输入的内容。
    pub(super) fn refresh_page_data(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.page.is_empty() || self.source.connection().is_none() {
            return;
        }
        self.reset_tables();
        self.load_page_data(w, cx);
        cx.notify();
    }

    /// 仅测试用：刷新页面并把页内表单重置为默认值。
    #[cfg(test)]
    pub(super) fn refresh_page(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.page.is_empty() || self.source.connection().is_none() {
            return;
        }
        self.reset_tables();
        self.refresh_inline_defaults(w, cx);
        self.load_page_data(w, cx);
        cx.notify();
    }

    fn prepare_page(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let Some(page) = self
            .catalog
            .page(&self.page)
            .map(|page| page.blocks.to_vec())
        else {
            return;
        };
        self.prepare_blocks(&page, "", false, w, cx);
    }

    #[cfg(test)]
    fn refresh_inline_defaults(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let Some(blocks) = self
            .catalog
            .page(&self.page)
            .map(|page| page.blocks.clone())
        else {
            return;
        };
        self.prepare_blocks(&blocks, "", true, w, cx);
    }

    fn prepare_blocks(
        &mut self,
        blocks: &[Value],
        path: &str,
        refresh: bool,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        for (index, block) in blocks.iter().enumerate() {
            let at = child_path(path, index);
            match block["kind"].as_str().unwrap_or_default() {
                "section" | "row" => {
                    if let Some(children) = block["blocks"].as_array() {
                        self.prepare_blocks(children, &at, refresh, w, cx);
                    }
                }
                "split" => {
                    for (part, key) in ["main", "side"].into_iter().enumerate() {
                        if let Some(children) = block[key].as_array() {
                            self.prepare_blocks(children, &child_path(&at, part), refresh, w, cx);
                        }
                    }
                }
                "filter" => {
                    let name = block["name"].as_str().unwrap_or_default().to_owned();
                    let kind = block["type"].as_str().unwrap_or("text");
                    if kind == "text" {
                        // 刷新保留已应用的筛选值和输入框内容。
                        if !refresh {
                            let key = format!("filter:{name}");
                            let default = self.filter_default(&name, block.get("default"), false);
                            let placeholder =
                                block["placeholder"].as_str().unwrap_or("").to_owned();
                            let entity = cx.new(|cx| {
                                InputState::new(w, cx)
                                    .placeholder(placeholder)
                                    .default_value(default)
                            });
                            Self::watch_filter_input(cx, w, &entity, name.clone());
                            self.inputs.insert(key, entity);
                        }
                    } else {
                        self.filter_default(&name, block.get("default"), false);
                    }
                }
                "table" | "list" => {
                    if block["kind"].as_str() == Some("table") {
                        self.tables.entry(at.clone()).or_default();
                    }
                    self.prepare_search(block, &at, refresh, w, cx);
                    if let Some(filters) = block["filters"].as_array() {
                        for filter in filters {
                            let name = filter["name"].as_str().unwrap_or_default().to_owned();
                            self.filter_default(&name, filter.get("default"), refresh);
                        }
                    }
                }
                "form" => {
                    if let Some(fields) = block["fields"].as_array() {
                        self.prepare_inline_form(&at, fields, refresh, w, cx);
                    }
                }
                _ => {}
            }
        }
    }

    fn prepare_search(
        &mut self,
        block: &Value,
        at: &str,
        refresh: bool,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(search) = block["search"].as_object() else {
            return;
        };
        let name = search["name"].as_str().unwrap_or_default().to_owned();
        let placeholder = search["placeholder"].as_str().unwrap_or("").to_owned();
        if search["mode"].as_str() == Some("remote") {
            // 刷新保留已应用的搜索词和输入框内容。
            if !refresh {
                let key = format!("filter:{name}");
                let default = self.filter_default(&name, None, false);
                if let std::collections::hash_map::Entry::Vacant(slot) = self.inputs.entry(key) {
                    let entity = cx.new(|cx| {
                        InputState::new(w, cx)
                            .placeholder(placeholder)
                            .default_value(default)
                    });
                    Self::watch_filter_input(cx, w, &entity, name.clone());
                    slot.insert(entity);
                }
            }
        } else {
            let key = format!("search:{at}");
            let value = self.local_search.get(at).cloned().unwrap_or_default();
            if let std::collections::hash_map::Entry::Vacant(slot) = self.inputs.entry(key) {
                let entity = cx.new(|cx| {
                    InputState::new(w, cx)
                        .placeholder(placeholder)
                        .default_value(value)
                });
                let clean = at.to_owned();
                cx.subscribe_in(&entity, w, move |s, input, event: &InputEvent, _, cx| {
                    if let InputEvent::Change = event {
                        let value = input.read(cx).value().to_string();
                        s.local_search.insert(clean.clone(), value);
                        cx.notify();
                    }
                })
                .detach();
                slot.insert(entity);
            }
        }
    }

    fn filter_default(&mut self, name: &str, default: Option<&Value>, refresh: bool) -> String {
        if !refresh && let Some(value) = self.filters.get(name) {
            return value.clone();
        }
        let value = match default {
            Some(value @ Value::String(text)) if text.starts_with('$') => {
                let bindings = self.bindings_full(&CmdContext::default(), None, None, None);
                forms::resolve(value, &bindings)
                    .ok()
                    .flatten()
                    .and_then(|v| forms::scalar_text(&v))
                    .unwrap_or_default()
            }
            Some(Value::String(text)) => text.clone(),
            Some(Value::Number(number)) => number.to_string(),
            Some(Value::Bool(flag)) => flag.to_string(),
            _ => String::new(),
        };
        if !refresh {
            self.filters.insert(name.to_owned(), value.clone());
        }
        value
    }

    fn watch_filter_input(
        cx: &mut Context<Self>,
        w: &mut Window,
        entity: &Entity<InputState>,
        name: String,
    ) {
        cx.subscribe_in(
            entity,
            w,
            move |s, input, event: &InputEvent, w, cx| match event {
                InputEvent::Change => {
                    let value = input.read(cx).value().to_string();
                    let cleared =
                        value.is_empty() && s.filters.get(&name).is_some_and(|old| !old.is_empty());
                    // 非空输入先留在输入框里，按 Enter 才提交筛选，避免每键切换数据槽造成闪烁。
                    if cleared {
                        s.filters.insert(name.clone(), value);
                        s.refresh_page_data(w, cx);
                    }
                }
                InputEvent::PressEnter { .. } => {
                    let value = input.read(cx).value().to_string();
                    s.filters.insert(name.clone(), value);
                    s.refresh_page_data(w, cx);
                }
                _ => {}
            },
        )
        .detach();
    }

    fn prepare_inline_form(
        &mut self,
        path: &str,
        fields: &[Value],
        refresh: bool,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let bindings = self.bindings_full(&CmdContext::default(), None, None, None);
        for field in fields {
            let name = field["name"].as_str().unwrap_or_default().to_owned();
            let kind = field["type"].as_str().unwrap_or("text");
            let key = format!("form:{path}:{name}");
            let initial = field
                .get("default")
                .and_then(|value| forms::resolve(value, &bindings).ok().flatten());
            match kind {
                "toggle" => {
                    let value = initial.and_then(|value| value.as_bool()).unwrap_or(false);
                    self.inline.insert(key, Value::Bool(value));
                }
                "select" => {
                    let options = field["options"].as_array().cloned().unwrap_or_default();
                    let value = initial
                        .and_then(|value| value.as_str().map(str::to_owned))
                        .or_else(|| {
                            options
                                .first()
                                .and_then(|pair| pair[0].as_str().map(str::to_owned))
                        })
                        .unwrap_or_default();
                    self.inline.insert(key, Value::String(value));
                }
                "file" => {
                    if refresh {
                        self.inline.remove(&key);
                    }
                }
                "textarea" | "json" => {
                    let text = initial
                        .as_ref()
                        .and_then(forms::scalar_text)
                        .unwrap_or_default();
                    let placeholder = field["placeholder"].as_str().unwrap_or("").to_owned();
                    if refresh {
                        if let Some(entity) = self.textareas.get(&key) {
                            entity.update(cx, |area, cx| area.set_value(text, w, cx));
                        }
                    } else {
                        let entity = cx.new(|cx| {
                            TextareaState::new(w, cx)
                                .placeholder(placeholder)
                                .default_value(text)
                        });
                        self.textareas.insert(key, entity);
                    }
                }
                "number" => {
                    let text = initial
                        .as_ref()
                        .and_then(forms::scalar_text)
                        .unwrap_or_default();
                    let placeholder = field["placeholder"].as_str().unwrap_or("").to_owned();
                    if field["readonly"].as_bool() == Some(true) {
                        self.inline
                            .insert(key.clone(), forms::initial_value(kind, &initial, &text));
                    }
                    if refresh {
                        if let Some(entity) = self.inputs.get(&key) {
                            entity.update(cx, |input, cx| input.set_value(text, w, cx));
                        }
                    } else {
                        let entity = cx.new(|cx| {
                            InputState::new(w, cx)
                                .placeholder(placeholder)
                                .default_value(text)
                        });
                        self.inputs.insert(key, entity);
                    }
                }
                _ => {
                    let text = initial
                        .as_ref()
                        .and_then(forms::scalar_text)
                        .unwrap_or_default();
                    let placeholder = field["placeholder"].as_str().unwrap_or("").to_owned();
                    let readonly = field["readonly"].as_bool() == Some(true);
                    if refresh {
                        if let Some(entity) = self.inputs.get(&key) {
                            entity.update(cx, |input, cx| input.set_value(text, w, cx));
                        } else {
                            self.inline.insert(key, Value::String(text));
                        }
                    } else if readonly {
                        self.inline.insert(key, Value::String(text));
                    } else {
                        let password = kind == "password";
                        let entity = cx.new(|cx| {
                            InputState::new(w, cx)
                                .placeholder(placeholder)
                                .masked(password)
                                .default_value(text)
                        });
                        self.inputs.insert(key, entity);
                    }
                }
            }
        }
    }

    fn next_generation(&mut self) -> u64 {
        self.data_seq += 1;
        self.data_seq
    }

    /// 收集当前页面上的数据请求，按请求内容去重后依次在后台执行。
    pub(super) fn load_page_data(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.source.connection().is_none() || self.page.is_empty() {
            return;
        }
        let Some(blocks) = self
            .catalog
            .page(&self.page)
            .map(|page| page.blocks.clone())
        else {
            self.message = "当前页面不存在".into();
            cx.notify();
            return;
        };
        self.load_page_images(&blocks, w, cx);
        let requests = table::collect_requests(self, &blocks);
        let mut jobs: Vec<(String, Prepared, u64)> = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for job in requests {
            match job.prepared {
                Ok(prepared) if prepared.op == "context" => {
                    if seen.insert(job.slot.clone()) {
                        let generation = self.next_generation();
                        let value = self.context_value();
                        let slot = self.data.entry(job.slot).or_default();
                        slot.generation = generation;
                        slot.loading = false;
                        slot.error = None;
                        slot.result = value;
                    }
                }
                Ok(prepared) => {
                    if seen.insert(job.slot.clone()) {
                        let generation = self.next_generation();
                        let slot = self.data.entry(job.slot.clone()).or_default();
                        slot.start(generation);
                        jobs.push((job.slot, prepared, generation));
                    }
                }
                Err(error) => {
                    let generation = self.next_generation();
                    let slot = self.data.entry(job.slot).or_default();
                    slot.generation = generation;
                    slot.loading = false;
                    slot.error = Some(error);
                }
            }
        }
        if jobs.is_empty() {
            cx.notify();
            return;
        }
        let (source, app) = (self.source.clone(), self.app.clone());
        self.run_async(
            w,
            cx,
            move || {
                let mut results = Vec::with_capacity(jobs.len());
                for (slot, prepared, generation) in jobs {
                    let result = call_prepared(&source, &app, &prepared);
                    results.push((slot, generation, result));
                }
                Ok(results)
            },
            |s, results, w, cx| match results {
                Ok(results) => {
                    let mut unauthorized = false;
                    for (slot, generation, result) in results {
                        let signed_out = !s
                            .source
                            .connection()
                            .is_some_and(|conn| conn.api.signed_in());
                        let unauthorized_error = match &result {
                            Err(error) => error.contains("HTTP 401") || signed_out,
                            Ok(_) => false,
                        };
                        let Some(entry) = s.data.get_mut(&slot) else {
                            continue;
                        };
                        if !entry.settle(generation, result) {
                            continue;
                        }
                        if unauthorized_error {
                            unauthorized = true;
                        }
                    }
                    if unauthorized {
                        login::unauthorized(s, w, cx);
                    }
                }
                Err(error) => s.report_error(error, w, cx),
            },
        );
    }
}

pub(super) fn child_path(parent: &str, index: usize) -> String {
    if parent.is_empty() {
        index.to_string()
    } else {
        format!("{parent}.{index}")
    }
}

/// 按当前工作区范围调用管理接口。软件范围的请求带上软件 ID 和最新修订号。
pub(super) fn call_prepared(
    source: &Workspace,
    app: &Value,
    prepared: &Prepared,
) -> Result<Value, String> {
    match source {
        Workspace::Cloud(conn, id) => {
            let revision = app["revision"].clone();
            match prepared.op.as_str() {
                "invoke" => {
                    let input = prepared
                        .input
                        .clone()
                        .filter(Value::is_object)
                        .ok_or("缺少操作参数")?;
                    let action = prepared
                        .action
                        .clone()
                        .filter(|name| !name.is_empty())
                        .ok_or("缺少操作名")?;
                    conn.api.call(
                        "invoke",
                        json!({"id": id, "revision": revision, "action": action, "input": input}),
                    )
                }
                "run" => conn.api.call(
                    "run",
                    json!({"id": id, "revision": revision, "input": prepared.input.clone().unwrap_or(Value::Null)}),
                ),
                "actions" => conn.api.call("actions", json!({"id": id, "revision": revision})),
                "diagnostics_list" | "data_list" | "data_read" | "data_create" | "data_save"
                | "data_delete" => {
                    let input = prepared.input.clone().unwrap_or_else(|| json!({}));
                    conn.api.call(
                        &prepared.op,
                        json!({"id": id, "revision": revision, "input": input}),
                    )
                }
                "edit" | "enable" | "delete" => {
                    let params = software_params(prepared.input.as_ref(), id, &revision)?;
                    conn.api.call(&prepared.op, params)
                }
                "list" => conn.api.call("list", json!({"id": id})),
                "signing_key" => conn.api.call("signing_key", json!({})),
                other => conn
                    .api
                    .call(other, prepared.input.clone().unwrap_or_else(|| json!({}))),
            }
        }
        Workspace::Workbench(conn) => conn.api.call(
            &prepared.op,
            prepared.input.clone().unwrap_or_else(|| json!({})),
        ),
        Workspace::Maintenance(conn) => conn.api.maintenance(
            &prepared.op,
            prepared.input.clone().unwrap_or_else(|| json!({})),
        ),
        Workspace::Disconnected => Err("请先连接服务器".into()),
    }
}

/// 软件范围的 edit/enable/delete 只能作用于当前软件与当前修订号，不能由页面输入改写。
fn software_params(input: Option<&Value>, id: &str, revision: &Value) -> Result<Value, String> {
    let mut params = match input {
        Some(value) if value.is_object() => value.clone(),
        None => json!({}),
        Some(_) => return Err("操作参数应为 JSON 对象".into()),
    };
    if let Some(object) = params.as_object_mut() {
        object.insert("id".into(), json!(id));
        object.insert("revision".into(), revision.clone());
    }
    Ok(params)
}

#[cfg(test)]
impl Studio {
    pub fn ready(&self) -> bool {
        self.inflight == 0
            && self.page.is_empty()
            && self.source.connection().is_none()
            && self.documents.files.paths().is_empty()
    }
}

impl Render for Studio {
    fn render(&mut self, w: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        render::render(self, w, cx)
    }
}

#[cfg(test)]
mod tests {
    use super::{DataSlot, Prepared, TableState, software_params};
    use serde_json::json;

    #[test]
    fn stale_data_response_cannot_overwrite_newer_generation() {
        let mut slot = DataSlot::default();
        slot.start(2);
        assert!(!slot.settle(1, Ok(json!({"old": true}))));
        assert!(slot.loading && slot.result.is_null());
        assert!(slot.settle(2, Ok(json!({"new": true}))));
        assert!(!slot.loading);
        assert_eq!(slot.result, json!({"new": true}));
        slot.start(3);
        assert!(!slot.settle(2, Err("旧错误".into())));
        assert!(slot.error.is_none() && slot.loading);
        assert!(slot.settle(3, Err("新错误".into())));
        assert_eq!(slot.error.as_deref(), Some("新错误"));
        assert!(!slot.loading);
    }

    #[test]
    fn pending_key_matches_operation_and_arguments() {
        let base = Prepared {
            op: "enable".into(),
            action: None,
            input: Some(json!({"id": "a", "revision": 1, "enabled": true})),
        };
        let same = Prepared {
            op: "enable".into(),
            action: None,
            input: Some(json!({"id": "a", "revision": 1, "enabled": true})),
        };
        assert_eq!(base.key(), same.key());
        for other in [
            Prepared {
                input: Some(json!({"id": "b", "revision": 1, "enabled": true})),
                ..base.clone()
            },
            Prepared {
                input: Some(json!({"id": "a", "revision": 2, "enabled": true})),
                ..base.clone()
            },
            Prepared {
                action: Some("other".into()),
                ..base.clone()
            },
            Prepared {
                input: None,
                ..base.clone()
            },
            Prepared {
                op: "disable".into(),
                ..base.clone()
            },
        ] {
            assert_ne!(base.key(), other.key());
        }
    }

    #[test]
    fn selected_rows_stay_available_after_cancelling_a_selection() {
        let mut table = TableState::default();
        let a = json!({"id": "a", "key": "A"});
        let b = json!({"id": "b", "key": "B"});
        table.mark("a".into(), a.clone(), true);
        table.mark("b".into(), b.clone(), true);
        // 翻页后当前页的行不在数据里，此前勾选的行值仍然保留。
        table.mark("a".into(), a, false);
        assert_eq!(table.selected.iter().cloned().collect::<Vec<_>>(), ["b"]);
        assert_eq!(table.selected_rows, [("b".to_owned(), b.clone())]);
        table.mark("b".into(), b, false);
        assert!(table.selected.is_empty() && table.selected_rows.is_empty());
    }

    #[test]
    fn cloud_operations_are_bound_to_the_current_software() {
        let revision = json!(7);
        let params = software_params(
            Some(&json!({"id": "other", "revision": 1, "name": "x"})),
            "current",
            &revision,
        )
        .expect("参数");
        assert_eq!(params, json!({"id": "current", "revision": 7, "name": "x"}));
        assert_eq!(
            software_params(None, "current", &revision).expect("参数"),
            json!({"id": "current", "revision": 7})
        );
        assert!(software_params(Some(&json!([1])), "current", &revision).is_err());
    }

    #[test]
    fn probe_helpers_are_linked() {
        let _ = super::Studio::probe_trigger_command;
        let _ = super::Studio::probe_dialog_busy;
        let _ = super::Studio::probe_dialog_id;
        let _ = super::Studio::probe_cancel_dialog;
        let _ = super::Studio::probe_request_close;
    }
}

use super::*;
use gpui_kit::component::{
    Disableable, IconName,
    alert::Alert,
    button::*,
    checkbox::Checkbox,
    dialog::DialogFooter,
    form::field,
    input::{Input, Textarea},
    label::Label,
    menu::{DropdownMenu, PopupMenuItem},
};
use serde_json::Value;
use std::collections::HashMap;

pub(crate) struct DialogState {
    pub(super) cmd: Value,
    pub(super) ctx: CmdContext,
    pub(super) load_result: Option<Value>,
    pub(super) fields: Vec<Value>,
    pub(super) inputs: HashMap<String, Entity<InputState>>,
    pub(super) textareas: HashMap<String, Entity<TextareaState>>,
    pub(super) values: HashMap<String, Value>,
    pub(super) file_names: HashMap<String, String>,
    pub(super) error: Option<String>,
    pub(super) busy: bool,
}

pub(crate) enum SheetState {
    Detail { fields: Vec<Value>, row: Value },
    Result { result: Value },
}

#[derive(Clone, Default)]
pub(crate) struct Bindings {
    pub(super) form: Option<HashMap<String, Value>>,
    pub(super) row: Option<Value>,
    pub(super) result: Option<Value>,
    pub(super) selected: Option<Vec<String>>,
    pub(super) filters: HashMap<String, String>,
    pub(super) local_search: HashMap<String, String>,
    pub(super) cursor: Option<Value>,
    pub(super) context: Value,
}

#[derive(Clone)]
pub(super) enum FieldTarget {
    Dialog,
    Inline { path: String },
}

pub(super) fn scalar_text(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => Some(text.clone()),
        Value::Number(number) => Some(number.to_string()),
        Value::Bool(flag) => Some(flag.to_string()),
        _ => None,
    }
}

fn get_path(value: &Value, path: &str) -> Option<Value> {
    if path.is_empty() {
        return Some(value.clone());
    }
    let mut current = value;
    for part in path.split('.') {
        current = match current {
            Value::Object(map) => map.get(part)?,
            Value::Array(items) => items.get(part.parse::<usize>().ok()?)?,
            _ => return None,
        };
    }
    Some(current.clone())
}

pub(super) fn resolve_binding(text: &str, bindings: &Bindings) -> Result<Option<Value>, String> {
    let body = text.strip_prefix('$').ok_or("绑定表达式无效")?;
    let (source, rest) = body.split_once('.').unwrap_or((body, ""));
    let value = match source {
        "form" => match bindings.form.as_ref() {
            None => return Err(format!("$form.{rest} 只能在表单中使用")),
            Some(form) => form.get(rest).cloned(),
        },
        "row" => bindings.row.as_ref().and_then(|row| get_path(row, rest)),
        "result" => bindings
            .result
            .as_ref()
            .and_then(|value| get_path(value, rest)),
        "context" => get_path(&bindings.context, rest),
        "filter" => bindings
            .filters
            .get(rest)
            .filter(|value| !value.is_empty())
            .cloned()
            .map(Value::String),
        "local" => bindings
            .local_search
            .get(rest)
            .filter(|value| !value.is_empty())
            .cloned()
            .map(Value::String),
        "selected" => {
            if !rest.is_empty() {
                return Err(format!("未知的绑定 {text}"));
            }
            bindings
                .selected
                .clone()
                .map(|ids| Value::Array(ids.into_iter().map(Value::String).collect()))
        }
        "cursor" => bindings.cursor.clone(),
        _ => return Err(format!("未知的绑定 {text}")),
    };
    Ok(value)
}

pub(super) fn resolve(template: &Value, bindings: &Bindings) -> Result<Option<Value>, String> {
    match template {
        Value::String(text) if text.starts_with('$') => resolve_binding(text, bindings),
        Value::Array(items) => {
            let mut out = Vec::with_capacity(items.len());
            for item in items {
                match resolve(item, bindings)? {
                    Some(value) => out.push(value),
                    None => return Err("参数中的绑定值缺失".into()),
                }
            }
            Ok(Some(Value::Array(out)))
        }
        Value::Object(map) => {
            let mut out = serde_json::Map::new();
            for (key, value) in map {
                if let Some(resolved) = resolve(value, bindings)? {
                    out.insert(key.clone(), resolved);
                }
            }
            Ok(Some(Value::Object(out)))
        }
        other => Ok(Some(other.clone())),
    }
}

pub(super) fn prepare_request(request: &Value, bindings: &Bindings) -> Result<Prepared, String> {
    let op = request["op"]
        .as_str()
        .filter(|op| !op.is_empty())
        .ok_or("请求缺少操作")?
        .to_owned();
    let action = match request.get("action") {
        None => None,
        Some(Value::String(text)) if text.starts_with('$') => {
            match resolve_binding(text, bindings)? {
                Some(Value::String(value)) if !value.is_empty() => Some(value),
                _ => return Err("操作名无效".into()),
            }
        }
        Some(Value::String(text)) => Some(text.clone()),
        _ => return Err("操作名无效".into()),
    };
    let input = match request.get("input") {
        None => None,
        Some(Value::String(text)) if text.starts_with('$') => resolve_binding(text, bindings)?,
        Some(value) => resolve(value, bindings)?,
    };
    Ok(Prepared { op, action, input })
}

pub(super) fn interpolate(text: &str, bindings: &Bindings) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(start) = rest.find('{') {
        let Some(end) = rest[start..].find('}') else {
            break;
        };
        out.push_str(&rest[..start]);
        let name = &rest[start + 1..start + end];
        let value = bindings
            .result
            .as_ref()
            .and_then(|value| value.get(name))
            .cloned()
            .or_else(|| {
                bindings
                    .row
                    .as_ref()
                    .and_then(|value| value.get(name))
                    .cloned()
            })
            .or_else(|| {
                bindings
                    .form
                    .as_ref()
                    .and_then(|form| form.get(name))
                    .cloned()
            })
            .and_then(|value| scalar_text(&value));
        match value {
            Some(value) => out.push_str(&value),
            None => {
                out.push('{');
                out.push_str(name);
                out.push('}');
            }
        }
        rest = &rest[start + end + 1..];
    }
    out.push_str(rest);
    out
}

pub(super) fn is_host_op(op: &str) -> bool {
    matches!(
        op,
        "copy"
            | "navigate"
            | "open_software"
            | "open_center"
            | "open_resource"
            | "open_maintenance"
            | "disconnect"
    )
}

impl Studio {
    pub(super) fn input_entity(
        &self,
        target: &FieldTarget,
        name: &str,
    ) -> Option<Entity<InputState>> {
        match target {
            FieldTarget::Dialog => self.dialog.as_ref()?.inputs.get(name).cloned(),
            FieldTarget::Inline { path } => {
                self.inputs.get(&format!("form:{path}:{name}")).cloned()
            }
        }
    }

    pub(super) fn textarea_entity(
        &self,
        target: &FieldTarget,
        name: &str,
    ) -> Option<Entity<TextareaState>> {
        match target {
            FieldTarget::Dialog => self.dialog.as_ref()?.textareas.get(name).cloned(),
            FieldTarget::Inline { path } => {
                self.textareas.get(&format!("form:{path}:{name}")).cloned()
            }
        }
    }

    pub(super) fn field_value(&self, target: &FieldTarget, name: &str) -> Option<Value> {
        match target {
            FieldTarget::Dialog => self.dialog.as_ref()?.values.get(name).cloned(),
            FieldTarget::Inline { path } => {
                self.inline.get(&format!("form:{path}:{name}")).cloned()
            }
        }
    }

    pub(super) fn set_field_value(&mut self, target: &FieldTarget, name: &str, value: Value) {
        match target {
            FieldTarget::Dialog => {
                if let Some(dialog) = &mut self.dialog {
                    dialog.values.insert(name.to_owned(), value);
                }
            }
            FieldTarget::Inline { path } => {
                self.inline.insert(format!("form:{path}:{name}"), value);
            }
        }
    }

    pub(super) fn collect_form(
        &self,
        target: &FieldTarget,
        fields: &[Value],
        cx: &App,
    ) -> Result<HashMap<String, Value>, String> {
        let mut values = HashMap::new();
        for def in fields {
            let name = def["name"].as_str().unwrap_or_default().to_owned();
            let kind = def["type"].as_str().unwrap_or("text");
            let label = def["label"].as_str().unwrap_or_default();
            let required = def["required"].as_bool() == Some(true);
            let keep_empty = def["keep_empty"].as_bool() == Some(true);
            let readonly = def["readonly"].as_bool() == Some(true);
            let input_text = || {
                self.input_entity(target, &name)
                    .map(|entity| entity.read(cx).value().to_string())
                    .unwrap_or_default()
            };
            let area_text = || {
                self.textarea_entity(target, &name)
                    .map(|entity| entity.read(cx).value().to_string())
                    .unwrap_or_default()
            };
            let value: Option<Value> = match kind {
                "toggle" => Some(Value::Bool(
                    self.field_value(target, &name)
                        .and_then(|value| value.as_bool())
                        .unwrap_or(false),
                )),
                "select" => Some(Value::String(
                    self.field_value(target, &name)
                        .and_then(|value| value.as_str().map(str::to_owned))
                        .unwrap_or_default(),
                )),
                "file" => self
                    .field_value(target, &name)
                    .filter(|value| value.as_str().is_some_and(|text| !text.is_empty())),
                "textarea" | "json" if readonly => self.field_value(target, &name),
                "textarea" => {
                    let text = area_text();
                    if text.is_empty() && !keep_empty {
                        None
                    } else {
                        Some(Value::String(text))
                    }
                }
                "json" => {
                    let text = area_text();
                    let trimmed = text.trim();
                    if trimmed.is_empty() {
                        if keep_empty {
                            Some(Value::String(String::new()))
                        } else {
                            None
                        }
                    } else {
                        Some(
                            serde_json::from_str::<Value>(trimmed)
                                .map_err(|e| format!("「{label}」需要有效 JSON，{e}"))?,
                        )
                    }
                }
                "number" if readonly => self.field_value(target, &name),
                "number" => {
                    let text = input_text();
                    let trimmed = text.trim();
                    if trimmed.is_empty() {
                        None
                    } else if let Ok(integer) = trimmed.parse::<i64>() {
                        Some(json!(integer))
                    } else if let Ok(float) = trimmed.parse::<f64>()
                        && float.is_finite()
                    {
                        Some(json!(float))
                    } else {
                        return Err(format!("「{label}」需要数字"));
                    }
                }
                _ if readonly => self.field_value(target, &name),
                _ => {
                    let text = input_text();
                    if text.is_empty() && !keep_empty {
                        None
                    } else {
                        Some(Value::String(text))
                    }
                }
            };
            if required
                && value
                    .as_ref()
                    .is_none_or(|value| value.as_str() == Some(""))
            {
                return Err(format!("请填写「{label}」"));
            }
            if let Some(value) = value {
                values.insert(name, value);
            }
        }
        Ok(values)
    }

    pub(super) fn open_dialog(
        &mut self,
        cmd: Value,
        ctx: CmdContext,
        load_result: Option<Value>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let form = &cmd["form"];
        let fields = form["fields"].as_array().cloned().unwrap_or_default();
        let bindings = self.bindings_for(&ctx, None, load_result.as_ref());
        let mut inputs = HashMap::new();
        let mut textareas = HashMap::new();
        let mut values = HashMap::new();
        let mut file_names = HashMap::new();
        for def in &fields {
            let name = def["name"].as_str().unwrap_or_default().to_owned();
            let kind = def["type"].as_str().unwrap_or("text");
            let placeholder = def["placeholder"].as_str().unwrap_or("").to_owned();
            let readonly = def["readonly"].as_bool() == Some(true);
            let initial = match def.get("default") {
                None => Ok(None),
                Some(default) => resolve(default, &bindings),
            };
            let initial = match initial {
                Ok(value) => value,
                Err(error) => {
                    w.push_notification(Notification::error(error), cx);
                    return;
                }
            };
            match kind {
                "toggle" => {
                    values.insert(
                        name,
                        Value::Bool(initial.and_then(|value| value.as_bool()).unwrap_or(false)),
                    );
                }
                "select" => {
                    let options = def["options"].as_array().cloned().unwrap_or_default();
                    let value = initial
                        .and_then(|value| value.as_str().map(str::to_owned))
                        .or_else(|| {
                            options
                                .first()
                                .and_then(|pair| pair[0].as_str().map(str::to_owned))
                        })
                        .unwrap_or_default();
                    values.insert(name, Value::String(value));
                }
                "file" => {
                    if let Some(Value::String(text)) = initial {
                        file_names.insert(name, text);
                    }
                }
                "textarea" | "json" => {
                    let text = initial.as_ref().and_then(scalar_text).unwrap_or_default();
                    if readonly {
                        values.insert(name.clone(), Value::String(text.clone()));
                    }
                    let entity = cx.new(|cx| {
                        TextareaState::new(w, cx)
                            .placeholder(placeholder)
                            .default_value(text)
                    });
                    textareas.insert(name, entity);
                }
                _ => {
                    let text = initial.as_ref().and_then(scalar_text).unwrap_or_default();
                    if readonly {
                        values.insert(name.clone(), Value::String(text.clone()));
                    }
                    let password = kind == "password";
                    let entity = cx.new(|cx| {
                        InputState::new(w, cx)
                            .placeholder(placeholder)
                            .masked(password)
                            .default_value(text)
                    });
                    inputs.insert(name, entity);
                }
            }
        }
        self.dialog = Some(DialogState {
            cmd: cmd.clone(),
            ctx,
            load_result,
            fields,
            inputs,
            textareas,
            values,
            file_names,
            error: None,
            busy: false,
        });
        let title = form["title"]
            .as_str()
            .or_else(|| cmd["label"].as_str())
            .unwrap_or_default()
            .to_owned();
        let studio = cx.entity();
        let body = cx.new(|cx| DialogView::new(studio.clone(), cx));
        let footer = cx.new(|cx| DialogFooterButtons::new(studio.clone(), cx));
        let weak = cx.weak_entity();
        let title = SharedString::from(title);
        w.open_dialog(cx, move |dialog, _, _| {
            let weak = weak.clone();
            dialog
                .title(title.clone())
                .child(body.clone())
                .footer(DialogFooter::new().child(footer.clone()))
                .on_close(move |_, _, cx| {
                    if let Some(view) = weak.upgrade() {
                        view.update(cx, |s, cx| {
                            s.dialog = None;
                            cx.notify();
                        });
                    }
                })
        });
        cx.notify();
    }

    pub(super) fn submit_dialog(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let Some(dialog) = &mut self.dialog else {
            return;
        };
        if dialog.busy {
            return;
        }
        let fields = dialog.fields.clone();
        let target = FieldTarget::Dialog;
        let form = match self.collect_form(&target, &fields, cx) {
            Ok(values) => values,
            Err(error) => {
                if let Some(dialog) = &mut self.dialog {
                    dialog.error = Some(error);
                }
                cx.notify();
                return;
            }
        };
        let Some(dialog) = &mut self.dialog else {
            return;
        };
        dialog.error = None;
        dialog.busy = true;
        let cmd = dialog.cmd.clone();
        let ctx = dialog.ctx.clone();
        let loaded = dialog.load_result.clone();
        cx.notify();
        self.proceed_command(cmd, ctx, Some(form), loaded, Some(true), w, cx);
    }

    /// 弹窗流程中的错误保留在对话框中；命令结束后关闭弹窗。
    pub(super) fn dialog_finished(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.dialog = None;
        w.close_dialog(cx);
        cx.notify();
    }

    pub(super) fn dialog_failed(&mut self, error: String, w: &mut Window, cx: &mut Context<Self>) {
        if self
            .source
            .connection()
            .is_some_and(|conn| !conn.api.signed_in())
        {
            // 凭据失效时关闭对话框并进入重新验证，错误不能只留在弹窗里。
            if self.dialog.is_some() {
                self.dialog_finished(w, cx);
            }
            login::unauthorized(self, w, cx);
            return;
        }
        if let Some(dialog) = &mut self.dialog {
            dialog.busy = false;
            dialog.error = Some(error);
            cx.notify();
        } else {
            self.report_error(error, w, cx);
        }
    }

    pub(super) fn submit_inline(
        &mut self,
        submit: &Value,
        page: &str,
        path: &str,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let target = FieldTarget::Inline {
            path: path.to_owned(),
        };
        let Some(fields) = self
            .catalog
            .page(page)
            .and_then(|page| find_form_fields(&page.blocks, path))
        else {
            return;
        };
        let form = match self.collect_form(&target, &fields, cx) {
            Ok(values) => values,
            Err(error) => {
                self.report_error(error, w, cx);
                return;
            }
        };
        let ctx = CmdContext {
            page: page.to_owned(),
            table: None,
            row: None,
        };
        self.proceed_command(submit.clone(), ctx, Some(form), None, Some(false), w, cx);
    }

    pub(super) fn trigger_command(
        &mut self,
        cmd: &Value,
        ctx: CmdContext,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if cmd["requires_selection"].as_bool() == Some(true) {
            let empty = ctx
                .table
                .as_ref()
                .and_then(|path| self.tables.get(path))
                .is_none_or(|table| table.selected.is_empty());
            if empty {
                w.push_notification(Notification::warning("请先勾选要操作的项"), cx);
                return;
            }
        }
        if let Some(load) = cmd.get("load").filter(|value| !value.is_null()) {
            let bindings = self.bindings_for(&ctx, None, None);
            let prepared = match self.prepare_request(load, &bindings) {
                Ok(prepared) => prepared,
                Err(error) => {
                    self.report_error(error, w, cx);
                    return;
                }
            };
            let (source, app) = (self.source.clone(), self.app.clone());
            let cmd = cmd.clone();
            self.run_async(
                w,
                cx,
                move || call_prepared(&source, &app, &prepared),
                move |s, result, w, cx| match result {
                    Ok(value) => s.proceed_command(cmd, ctx, None, Some(value), None, w, cx),
                    Err(error) => s.report_error(error, w, cx),
                },
            );
            return;
        }
        self.proceed_command(cmd.clone(), ctx, None, None, None, w, cx);
    }

    /// from_dialog: None 表示普通命令，Some(true) 来自对话框提交，Some(false) 来自页内表单。
    #[expect(
        clippy::too_many_arguments,
        reason = "命令执行携带上下文、表单、加载结果和对话框状态"
    )]
    fn proceed_command(
        &mut self,
        cmd: Value,
        ctx: CmdContext,
        form: Option<HashMap<String, Value>>,
        loaded: Option<Value>,
        from_dialog: Option<bool>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if from_dialog.is_none() && cmd["form"].is_object() {
            self.open_dialog(cmd, ctx, loaded, w, cx);
            return;
        }
        let bindings = self.bindings_for(&ctx, form.as_ref(), loaded.as_ref());
        if let Some(preflight) = cmd.get("preflight").filter(|value| !value.is_null()) {
            let prepared = match self.prepare_request(preflight, &bindings) {
                Ok(prepared) => prepared,
                Err(error) => {
                    if from_dialog == Some(true) {
                        self.dialog_failed(error, w, cx);
                    } else {
                        self.report_error(error, w, cx);
                    }
                    return;
                }
            };
            let (source, app) = (self.source.clone(), self.app.clone());
            self.run_async(
                w,
                cx,
                move || call_prepared(&source, &app, &prepared),
                move |s, result, w, cx| match result {
                    Ok(preflight) => {
                        s.confirm_or_execute(cmd, ctx, form, Some(preflight), from_dialog, w, cx)
                    }
                    Err(error) => {
                        if from_dialog == Some(true) {
                            s.dialog_failed(error, w, cx);
                        } else {
                            s.report_error(error, w, cx);
                        }
                    }
                },
            );
            return;
        }
        self.confirm_or_execute(cmd, ctx, form, loaded, from_dialog, w, cx);
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "命令执行携带上下文、表单、确认结果和对话框状态"
    )]
    fn confirm_or_execute(
        &mut self,
        cmd: Value,
        ctx: CmdContext,
        form: Option<HashMap<String, Value>>,
        result_ctx: Option<Value>,
        from_dialog: Option<bool>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Some(confirm) = cmd["confirm"].as_str() {
            let bindings = self.bindings_for(&ctx, form.as_ref(), result_ctx.as_ref());
            let text = interpolate(confirm, &bindings);
            let studio = cx.entity();
            let danger = cmd["tone"].as_str() == Some("danger");
            let ok_text = cmd["label"].as_str().unwrap_or("确认").to_owned();
            w.open_alert_dialog(cx, move |alert, _, _| {
                let studio = studio.clone();
                let cancel_studio = studio.clone();
                let cmd = cmd.clone();
                let ctx = ctx.clone();
                let form = form.clone();
                let result_ctx = result_ctx.clone();
                alert
                    .title(text.clone())
                    .show_cancel(true)
                    .ok_text(ok_text.clone())
                    .cancel_text("取消")
                    .when(danger, |alert| alert.ok_variant(ButtonVariant::Danger))
                    .on_ok(move |_, w, cx| {
                        let cmd = cmd.clone();
                        let ctx = ctx.clone();
                        let form = form.clone();
                        let result_ctx = result_ctx.clone();
                        studio.update(cx, |s, cx| {
                            s.execute(cmd, ctx, form, result_ctx, from_dialog, w, cx);
                        });
                        true
                    })
                    .on_cancel(move |_, _, cx| {
                        // 取消确认后回到对话框继续编辑，提交按钮要恢复可用。
                        if from_dialog == Some(true) {
                            cancel_studio.update(cx, |s, cx| {
                                if let Some(dialog) = &mut s.dialog {
                                    dialog.busy = false;
                                    cx.notify();
                                }
                            });
                        }
                        true
                    })
            });
            return;
        }
        self.execute(cmd, ctx, form, result_ctx, from_dialog, w, cx);
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "命令执行携带上下文、表单、确认结果和对话框状态"
    )]
    fn execute(
        &mut self,
        cmd: Value,
        ctx: CmdContext,
        form: Option<HashMap<String, Value>>,
        result_ctx: Option<Value>,
        from_dialog: Option<bool>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let bindings = self.bindings_for(&ctx, form.as_ref(), result_ctx.as_ref());
        let prepared = match self.prepare_request(&cmd["request"], &bindings) {
            Ok(prepared) => prepared,
            Err(error) => {
                if from_dialog == Some(true) {
                    self.dialog_failed(error, w, cx);
                } else {
                    self.report_error(error, w, cx);
                }
                return;
            }
        };
        if is_host_op(&prepared.op) {
            if from_dialog == Some(true) {
                self.dialog_finished(w, cx);
            }
            if let Err(error) = self.run_host_op(&prepared, w, cx) {
                self.report_error(error, w, cx);
            }
            return;
        }
        let result_mode = cmd["result"].as_str().unwrap_or("toast").to_owned();
        let success = cmd["success"].as_str().map(str::to_owned);
        let title = cmd["label"].as_str().unwrap_or_default().to_owned();
        let op = prepared.op.clone();
        let chunk = cmd["chunk"].as_u64().map(|value| value as usize);
        let ids = prepared
            .input
            .as_ref()
            .and_then(|input| input.get("ids"))
            .and_then(Value::as_array)
            .and_then(|ids| {
                ids.iter()
                    .map(|id| id.as_str().map(str::to_owned))
                    .collect::<Option<Vec<_>>>()
            });
        let (source, app) = (self.source.clone(), self.app.clone());
        if from_dialog == Some(true)
            && let Some(dialog) = &mut self.dialog
        {
            dialog.busy = true;
            dialog.error = None;
            cx.notify();
        }
        let chunked = match (chunk, ids) {
            (Some(size), Some(ids)) if ids.len() > size => Some((ids, size)),
            (Some(_), Some(ids)) if ids.is_empty() => {
                let error = "请先选择要操作的项".to_owned();
                if from_dialog == Some(true) {
                    self.dialog_failed(error, w, cx);
                } else {
                    self.report_error(error, w, cx);
                }
                return;
            }
            _ => None,
        };
        let key = prepared.key();
        if !self.pending.insert(key.clone()) {
            if from_dialog == Some(true)
                && let Some(dialog) = &mut self.dialog
            {
                dialog.busy = false;
                cx.notify();
            }
            return;
        }
        match chunked {
            Some((ids, size)) => {
                self.run_async(
                    w,
                    cx,
                    move || {
                        let mut done = 0usize;
                        for part in ids.chunks(size) {
                            let mut part_prepared = prepared.clone();
                            if let Some(object) =
                                part_prepared.input.as_mut().and_then(Value::as_object_mut)
                            {
                                object.insert("ids".into(), json!(part));
                            }
                            if let Err(error) = call_prepared(&source, &app, &part_prepared) {
                                return Err(format!("已处理 {done} 项，随后失败：{error}"));
                            }
                            done += part.len();
                        }
                        Ok(done)
                    },
                    move |s, result, w, cx| {
                        s.pending.remove(&key);
                        if from_dialog == Some(true) {
                            s.dialog_finished(w, cx);
                        }
                        match result {
                            Ok(done) => {
                                let text = format!(
                                    "{} {done} 项",
                                    success.clone().unwrap_or_else(|| "已处理".into())
                                );
                                s.toast(text, w, cx);
                                s.after_op_success(&op, &ctx, w, cx);
                            }
                            Err(error) => s.report_error(error, w, cx),
                        }
                    },
                );
            }
            None => {
                self.run_async(
                    w,
                    cx,
                    move || call_prepared(&source, &app, &prepared),
                    move |s, result, w, cx| {
                        s.pending.remove(&key);
                        match result {
                            Ok(value) => {
                                if from_dialog == Some(true) {
                                    s.dialog_finished(w, cx);
                                }
                                if let Err(error) = s.check_app_result(&op, &value, &ctx) {
                                    s.report_error(error, w, cx);
                                    return;
                                }
                                match result_mode.as_str() {
                                    "sheet" => {
                                        s.open_result_sheet(title.clone(), value.clone(), w, cx)
                                    }
                                    "none" => {}
                                    _ => {
                                        let message =
                                            success.clone().unwrap_or_else(|| "操作已完成".into());
                                        s.toast(message, w, cx);
                                    }
                                }
                                s.after_op_success(&op, &ctx, w, cx);
                            }
                            Err(error) => {
                                if from_dialog == Some(true) {
                                    s.dialog_failed(error, w, cx);
                                } else {
                                    s.report_error(error, w, cx);
                                }
                            }
                        }
                    },
                );
            }
        }
    }

    fn check_app_result(
        &mut self,
        op: &str,
        value: &Value,
        _ctx: &CmdContext,
    ) -> Result<(), String> {
        match op {
            "create" => crate::remote::check_summary(value, &value["id"])
                .map_err(|_| "创建结果不完整，请刷新列表核对".to_owned()),
            "edit" | "enable" if matches!(self.source, Workspace::Cloud(..)) => {
                let expected = self.app["id"].clone();
                crate::remote::check_summary(value, &expected)?;
                self.app = value.clone();
                Ok(())
            }
            "edit" | "enable" => crate::remote::check_summary(value, &value["id"]),
            _ => Ok(()),
        }
    }

    fn after_op_success(
        &mut self,
        op: &str,
        ctx: &CmdContext,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if op == "delete" && matches!(self.source, Workspace::Cloud(..)) {
            self.open_center(w, cx);
            return;
        }
        if self.page == ctx.page {
            self.refresh_page(w, cx);
        }
    }

    fn run_host_op(
        &mut self,
        prepared: &Prepared,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<(), String> {
        let input = prepared.input.clone().unwrap_or_else(|| json!({}));
        match prepared.op.as_str() {
            "copy" => {
                let text = match &input {
                    Value::Object(map) => map.get("text").and_then(scalar_text).unwrap_or_default(),
                    other => scalar_text(other).unwrap_or_default(),
                };
                if text.is_empty() {
                    return Err("没有可复制的内容".into());
                }
                cx.write_to_clipboard(ClipboardItem::new_string(text));
                self.toast("已复制", w, cx);
                Ok(())
            }
            "navigate" => {
                let page = input["page"].as_str().ok_or("缺少目标页面")?.to_owned();
                if self.catalog.page(&page).is_none() {
                    return Err("目标页面不存在".into());
                }
                let filters = input.get("filters").and_then(Value::as_object).map(|map| {
                    map.iter()
                        .filter_map(|(name, value)| {
                            value.as_str().map(|value| (name.clone(), value.to_owned()))
                        })
                        .collect::<HashMap<_, _>>()
                });
                self.navigate(page, filters, w, cx);
                Ok(())
            }
            "open_software" => {
                let id = input["id"].as_str().ok_or("缺少软件 ID")?.to_owned();
                self.open_software(id, w, cx);
                Ok(())
            }
            "open_center" => {
                self.open_center(w, cx);
                Ok(())
            }
            "open_maintenance" => {
                self.open_maintenance(w, cx);
                Ok(())
            }
            "open_resource" => {
                let path = input["path"].as_str().ok_or("缺少资源路径")?.to_owned();
                let line = input["line"].as_u64().and_then(|n| u32::try_from(n).ok());
                self.open_resource(path, line, w, cx);
                Ok(())
            }
            "disconnect" => {
                self.disconnect(w, cx);
                Ok(())
            }
            other => Err(format!("不支持的客户端操作 {other}")),
        }
    }

    pub(super) fn open_result_sheet(
        &mut self,
        title: String,
        result: Value,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.sheet = Some(SheetState::Result { result });
        let studio = cx.entity();
        let body = cx.new(|cx| SheetView::new(studio.clone(), cx));
        let title = SharedString::from(title);
        let weak = cx.weak_entity();
        w.open_sheet(cx, move |sheet, _, _| {
            let weak = weak.clone();
            sheet
                .title(title.clone())
                .size(DefiniteLength::Absolute(px(520.).into()))
                .child(body.clone())
                .on_close(move |_, _, cx| {
                    if let Some(view) = weak.upgrade() {
                        view.update(cx, |s, cx| {
                            s.sheet = None;
                            cx.notify();
                        });
                    }
                })
        });
        cx.notify();
    }

    pub(super) fn open_detail_sheet(
        &mut self,
        title: String,
        fields: Vec<Value>,
        row: Value,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.sheet = Some(SheetState::Detail { fields, row });
        let studio = cx.entity();
        let body = cx.new(|cx| SheetView::new(studio.clone(), cx));
        let title = SharedString::from(title);
        let weak = cx.weak_entity();
        w.open_sheet(cx, move |sheet, _, _| {
            let weak = weak.clone();
            sheet
                .title(title.clone())
                .size(DefiniteLength::Absolute(px(440.).into()))
                .child(body.clone())
                .on_close(move |_, _, cx| {
                    if let Some(view) = weak.upgrade() {
                        view.update(cx, |s, cx| {
                            s.sheet = None;
                            cx.notify();
                        });
                    }
                })
        });
        cx.notify();
    }
}

fn find_form_fields(blocks: &[Value], target: &str) -> Option<Vec<Value>> {
    fn walk(blocks: &[Value], path: &str, target: &str) -> Option<Vec<Value>> {
        for (index, block) in blocks.iter().enumerate() {
            let at = child_path(path, index);
            match block["kind"].as_str() {
                Some("section" | "row") => {
                    if let Some(found) = walk(block["blocks"].as_array()?, &at, target) {
                        return Some(found);
                    }
                }
                Some("split") => {
                    for (part, key) in ["main", "side"].into_iter().enumerate() {
                        if let Some(found) =
                            walk(block[key].as_array()?, &child_path(&at, part), target)
                        {
                            return Some(found);
                        }
                    }
                }
                Some("form") if at == target => {
                    return Some(block["fields"].as_array().cloned().unwrap_or_default());
                }
                _ => {}
            }
        }
        None
    }
    walk(blocks, "", target)
}

pub(super) enum FieldState {
    Toggle(bool),
    Select {
        current: String,
        options: Vec<(String, String)>,
    },
    File(String),
    Textarea(Entity<TextareaState>),
    Input(Entity<InputState>),
    Missing,
}

pub(super) fn field_state(s: &Studio, def: &Value, target: &FieldTarget) -> FieldState {
    let name = def["name"].as_str().unwrap_or_default();
    let kind = def["type"].as_str().unwrap_or("text");
    let placeholder = def["placeholder"].as_str().unwrap_or("");
    match kind {
        "toggle" => FieldState::Toggle(
            s.field_value(target, name)
                .and_then(|value| value.as_bool())
                .unwrap_or(false),
        ),
        "select" => {
            let current = s
                .field_value(target, name)
                .and_then(|value| value.as_str().map(str::to_owned))
                .unwrap_or_default();
            let options = def["options"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|pair| {
                    Some((pair[0].as_str()?.to_owned(), pair[1].as_str()?.to_owned()))
                })
                .collect();
            FieldState::Select { current, options }
        }
        "file" => {
            let file_name = match target {
                FieldTarget::Dialog => s
                    .dialog
                    .as_ref()
                    .and_then(|dialog| dialog.file_names.get(name).cloned()),
                FieldTarget::Inline { .. } => None,
            };
            let content_set = s
                .field_value(target, name)
                .is_some_and(|value| value.as_str().is_some_and(|text| !text.is_empty()));
            let caption = file_name.unwrap_or_else(|| {
                if content_set {
                    "已选择文件".to_owned()
                } else if placeholder.is_empty() {
                    "选择文件".to_owned()
                } else {
                    placeholder.to_owned()
                }
            });
            FieldState::File(caption)
        }
        "textarea" | "json" => match s.textarea_entity(target, name) {
            Some(entity) => FieldState::Textarea(entity),
            None => FieldState::Missing,
        },
        _ => match s.input_entity(target, name) {
            Some(entity) => FieldState::Input(entity),
            None => FieldState::Missing,
        },
    }
}

pub(super) fn field_element(
    def: &Value,
    target: &FieldTarget,
    state: FieldState,
    studio: &Entity<Studio>,
) -> gpui_kit::component::form::Field {
    let name = def["name"].as_str().unwrap_or_default().to_owned();
    let kind = def["type"].as_str().unwrap_or("text").to_owned();
    let label = def["label"].as_str().unwrap_or_default().to_owned();
    let readonly = def["readonly"].as_bool() == Some(true);
    let mut wrapper = field().label(label.clone());
    if let Some(help) = def["help"].as_str() {
        wrapper = wrapper.description(help.to_owned());
    }
    if def["wide"].as_bool() == Some(true) {
        wrapper = wrapper.col_span(2);
    }
    match state {
        FieldState::Toggle(checked) => {
            let (studio2, target2, name2) = (studio.clone(), target.clone(), name.clone());
            let checkbox = Checkbox::new(SharedString::from(format!("field-{name}")))
                .small()
                .label(label)
                .checked(checked)
                .on_change(move |value: &bool, _, cx| {
                    let value = *value;
                    let (studio, target, name) = (studio2.clone(), target2.clone(), name2.clone());
                    studio.update(cx, |s, cx| {
                        s.set_field_value(&target, &name, Value::Bool(value));
                        cx.notify();
                    });
                });
            wrapper = wrapper.child(checkbox);
        }
        FieldState::Select { current, options } => {
            let current_label = options
                .iter()
                .find(|(value, _)| *value == current)
                .map(|(_, caption)| caption.clone())
                .unwrap_or(current);
            let (studio2, target2, name2) = (studio.clone(), target.clone(), name.clone());
            let button = Button::new(SharedString::from(format!("select-{name}")))
                .small()
                .label(current_label)
                .icon(IconName::ChevronDown)
                .accessibility_label(label)
                .dropdown_menu(move |mut menu, _, _| {
                    for (value, caption) in &options {
                        let value = value.clone();
                        let (studio, target, name) =
                            (studio2.clone(), target2.clone(), name2.clone());
                        menu = menu.item(PopupMenuItem::new(caption.clone()).on_click(
                            move |_, _, cx| {
                                let value = value.clone();
                                let (studio, target, name) =
                                    (studio.clone(), target.clone(), name.clone());
                                studio.update(cx, |s, cx| {
                                    s.set_field_value(&target, &name, Value::String(value));
                                    cx.notify();
                                });
                            },
                        ));
                    }
                    menu
                });
            wrapper = wrapper.child(button);
        }
        FieldState::File(caption) => {
            let (studio2, target2, name2, label2) =
                (studio.clone(), target.clone(), name.clone(), label);
            let button = Button::new(SharedString::from(format!("file-{name}")))
                .small()
                .icon(IconName::FolderOpen)
                .label(caption)
                .on_click(move |_, w, cx| {
                    let (studio, target, name, label) = (
                        studio2.clone(),
                        target2.clone(),
                        name2.clone(),
                        label2.clone(),
                    );
                    studio.update(cx, |s, cx| {
                        s.begin_pick_file(target.clone(), name.clone(), label.clone(), w, cx)
                    });
                });
            wrapper = wrapper.child(button);
        }
        FieldState::Textarea(entity) => {
            wrapper = wrapper.child(
                Textarea::new(&entity)
                    .small()
                    .aria_label(label)
                    .disabled(readonly),
            );
        }
        FieldState::Input(entity) => {
            let input = Input::new(&entity).small().aria_label(label);
            let input = if kind == "password" {
                input.mask_toggle()
            } else {
                input
            };
            wrapper = wrapper.child(input.disabled(readonly));
        }
        FieldState::Missing => {}
    }
    wrapper
}

pub(super) fn read_upload(path: &std::path::Path) -> Result<(String, String), String> {
    let meta = fs::metadata(path).map_err(|e| e.to_string())?;
    if !meta.is_file() {
        return Err("请选择普通文件".into());
    }
    if meta.len() > 2 * 1024 * 1024 {
        return Err("文件超过 2 MiB，请拆分后导入".into());
    }
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    let text = String::from_utf8(bytes).map_err(|_| "文件需要是 UTF-8 文本".to_owned())?;
    Ok((name, text))
}

impl Studio {
    pub(super) fn begin_pick_file(
        &mut self,
        target: FieldTarget,
        name: String,
        label: String,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let origin = self.source.clone();
        let picked = cx.prompt_for_paths(PathPromptOptions {
            files: true,
            directories: false,
            multiple: false,
            prompt: Some(label.into()),
        });
        cx.spawn_in(w, async move |weak, cx| {
            let paths = picked
                .await
                .map_err(|e| e.to_string())
                .and_then(|result| result.map_err(|e| e.to_string()));
            match paths {
                Ok(Some(paths)) => {
                    if let Some(path) = paths.into_iter().next() {
                        let task = cx
                            .background_executor()
                            .spawn(async move { read_upload(&path) });
                        let outcome = task.await;
                        Studio::settle(weak, cx, &origin, |s, w, cx| {
                            s.apply_dialog_file(&target, &name, outcome, w, cx)
                        });
                    }
                }
                Ok(None) => {}
                Err(error) => {
                    Studio::settle(weak, cx, &origin, |s, w, cx| s.dialog_failed(error, w, cx))
                }
            }
        })
        .detach();
    }

    pub(super) fn apply_dialog_file(
        &mut self,
        target: &FieldTarget,
        name: &str,
        outcome: Result<(String, String), String>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        match outcome {
            Ok((file_name, text)) => {
                self.set_field_value(target, name, Value::String(text));
                if let Some(dialog) = &mut self.dialog {
                    dialog.file_names.insert(name.to_owned(), file_name);
                    dialog.error = None;
                }
                cx.notify();
            }
            Err(error) => self.dialog_failed(error, w, cx),
        }
    }
}

pub(super) struct DialogView {
    studio: Entity<Studio>,
}

impl DialogView {
    pub(super) fn new(studio: Entity<Studio>, cx: &mut Context<Self>) -> Self {
        cx.observe(&studio, |_, _, cx| cx.notify()).detach();
        Self { studio }
    }
}

impl Render for DialogView {
    fn render(&mut self, _w: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let (fields, states, description, error) = {
            let studio = self.studio.read(cx);
            let Some(dialog) = studio.dialog.as_ref() else {
                return v_flex().into_any_element();
            };
            let states = dialog
                .fields
                .iter()
                .map(|def| field_state(studio, def, &FieldTarget::Dialog))
                .collect::<Vec<_>>();
            (
                dialog.fields.clone(),
                states,
                dialog.cmd["form"]["description"]
                    .as_str()
                    .map(str::to_owned),
                dialog.error.clone(),
            )
        };
        let mut body = v_flex().gap_3();
        if let Some(description) = description {
            body = body.child(Label::new(description).text_color(cx.theme().muted_foreground));
        }
        for (def, state) in fields.iter().zip(states) {
            body = body.child(field_element(
                def,
                &FieldTarget::Dialog,
                state,
                &self.studio,
            ));
        }
        if let Some(error) = error {
            body = body.child(Alert::error("dialog-error", error));
        }
        body.into_any_element()
    }
}

pub(super) struct DialogFooterButtons {
    studio: Entity<Studio>,
}

impl DialogFooterButtons {
    pub(super) fn new(studio: Entity<Studio>, cx: &mut Context<Self>) -> Self {
        cx.observe(&studio, |_, _, cx| cx.notify()).detach();
        Self { studio }
    }
}

impl Render for DialogFooterButtons {
    fn render(&mut self, _w: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let (label, busy, danger) = {
            let studio = self.studio.read(cx);
            let Some(dialog) = studio.dialog.as_ref() else {
                return h_flex().into_any_element();
            };
            (
                dialog.cmd["label"].as_str().unwrap_or_default().to_owned(),
                dialog.busy,
                dialog.cmd["tone"].as_str() == Some("danger"),
            )
        };
        let studio = self.studio.clone();
        h_flex()
            .gap_2()
            .child(
                Button::new("dialog-cancel")
                    .label("取消")
                    .on_click(|_, w, cx| w.close_dialog(cx)),
            )
            .child(
                Button::new("dialog-submit")
                    .primary()
                    .disabled(busy)
                    .when(danger, |button| button.danger())
                    .label(label)
                    .on_click(move |_, w, cx| {
                        let studio = studio.clone();
                        studio.update(cx, |s, cx| s.submit_dialog(w, cx));
                    }),
            )
            .into_any_element()
    }
}

pub(super) struct SheetView {
    studio: Entity<Studio>,
}

impl SheetView {
    pub(super) fn new(studio: Entity<Studio>, cx: &mut Context<Self>) -> Self {
        cx.observe(&studio, |_, _, cx| cx.notify()).detach();
        Self { studio }
    }
}

impl Render for SheetView {
    fn render(&mut self, _w: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let sheet = {
            let studio = self.studio.read(cx);
            let Some(sheet) = studio.sheet.as_ref() else {
                return v_flex().into_any_element();
            };
            match sheet {
                SheetState::Detail { fields, row } => Ok((fields.clone(), row.clone())),
                SheetState::Result { result } => Err(result.clone()),
            }
        };
        match sheet {
            Ok((fields, row)) => {
                let mut list = v_flex().gap_3();
                for pair in &fields {
                    let label = pair[1].as_str().unwrap_or_default().to_owned();
                    let value = render::info_value(pair, &row);
                    list = list.child(
                        v_flex()
                            .gap_1()
                            .child(
                                Label::new(label)
                                    .text_color(cx.theme().muted_foreground)
                                    .text_sm(),
                            )
                            .child(Label::new(value).selectable(true).whitespace_normal()),
                    );
                }
                v_flex().gap_2().child(list).into_any_element()
            }
            Err(result) => {
                let text = serde_json::to_string_pretty(&result).unwrap_or_default();
                let copy = text.clone();
                v_flex()
                    .gap_3()
                    .child(Label::new(text).selectable(true).whitespace_normal())
                    .child(
                        Button::new("copy-result")
                            .small()
                            .label("复制完整结果")
                            .on_click(move |_, _, cx| {
                                cx.write_to_clipboard(ClipboardItem::new_string(copy.clone()));
                            }),
                    )
                    .into_any_element()
            }
        }
    }
}

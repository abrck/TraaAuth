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
    /// 打开对话框时分配的代次，用于丢弃旧对话框实例的在途结果。
    pub(super) id: u64,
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

/// 命令声明的文本分批设置；字段名、批次上限与汇总字段都来自页面配置。
#[derive(Clone)]
struct BatchSpec {
    fields: Vec<String>,
    max_items: usize,
    max_bytes: usize,
    max_total: Option<usize>,
    sum: Vec<String>,
    join: Vec<String>,
}

#[derive(Debug)]
struct BatchPart {
    text: String,
    items: usize,
}

#[derive(Debug)]
struct BatchForm {
    form: HashMap<String, Value>,
    items: usize,
}

/// 已确认的分批命令：每批自己的表单与预估结果，以及只用于确认/展示的汇总结果。
#[derive(Clone)]
struct BatchRun {
    forms: Vec<HashMap<String, Value>>,
    items: Vec<usize>,
    previews: Vec<Value>,
    aggregate: Value,
}

#[derive(Clone)]
enum ResultCtx {
    Plain(Value),
    Batch(BatchRun),
}

impl ResultCtx {
    fn value(&self) -> &Value {
        match self {
            Self::Plain(value) => value,
            Self::Batch(run) => &run.aggregate,
        }
    }
}

/// 命令的发起来源：普通页面命令、页内表单或某个具体的对话框实例。
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Origin {
    Command,
    Inline,
    Dialog(u64),
}

impl Origin {
    fn is_dialog(self) -> bool {
        matches!(self, Self::Dialog(_))
    }

    /// 对话框来源的命令只有在同一个对话框实例仍打开时才提交结果。
    fn live(self, dialog: Option<&DialogState>) -> bool {
        match self {
            Self::Dialog(id) => dialog.is_some_and(|dialog| dialog.id == id),
            _ => true,
        }
    }
}

/// 在途守卫键：chunk 命令忽略本次勾选的 ids，换勾选后仍视为同一个在途操作。
fn pending_key(prepared: &Prepared, chunked: bool) -> String {
    if !chunked {
        return prepared.key();
    }
    let mut guard = prepared.clone();
    if let Some(object) = guard.input.as_mut().and_then(Value::as_object_mut) {
        object.remove("ids");
    }
    guard.key()
}

fn batch_spec(cmd: &Value) -> Result<Option<BatchSpec>, String> {
    let Some(batch) = cmd.get("batch") else {
        return Ok(None);
    };
    let invalid = || "命令批处理设置无效".to_owned();
    let batch = batch.as_object().ok_or_else(invalid)?;
    let fields = batch
        .get("fields")
        .and_then(Value::as_array)
        .ok_or_else(invalid)?
        .iter()
        .map(|name| {
            name.as_str()
                .filter(|name| !name.is_empty())
                .map(str::to_owned)
                .ok_or_else(invalid)
        })
        .collect::<Result<Vec<_>, _>>()?;
    if fields.is_empty() {
        return Err(invalid());
    }
    let limit = |key: &str| {
        batch
            .get(key)
            .and_then(Value::as_u64)
            .and_then(|value| usize::try_from(value).ok())
            .filter(|value| *value > 0)
    };
    let names = |key: &str| -> Result<Vec<String>, String> {
        let Some(value) = batch.get(key) else {
            return Ok(Vec::new());
        };
        value
            .as_array()
            .ok_or_else(invalid)?
            .iter()
            .map(|name| {
                name.as_str()
                    .filter(|name| !name.is_empty())
                    .map(str::to_owned)
                    .ok_or_else(invalid)
            })
            .collect()
    };
    Ok(Some(BatchSpec {
        fields,
        max_items: limit("max_items").ok_or_else(invalid)?,
        max_bytes: limit("max_bytes").ok_or_else(invalid)?,
        max_total: match batch.get("max_total") {
            Some(_) => Some(limit("max_total").ok_or_else(invalid)?),
            None => None,
        },
        sum: names("sum")?,
        join: names("join")?,
    }))
}

/// 在表单中按声明顺序取第一个非空内容字段并切批；没有内容时返回 None，由服务端校验提示。
fn batch_forms(
    spec: &BatchSpec,
    form: Option<&HashMap<String, Value>>,
) -> Result<Option<Vec<BatchForm>>, String> {
    let Some(form) = form else {
        return Ok(None);
    };
    let Some((field, content)) = spec.fields.iter().find_map(|name| {
        form.get(name)
            .and_then(Value::as_str)
            .filter(|text| !text.is_empty())
            .map(|text| (name.clone(), text.to_owned()))
    }) else {
        return Ok(None);
    };
    if let Some(limit) = spec.max_total
        && content.len() > limit
    {
        return Err(format!(
            "内容共 {} 字节，超过每次 {} 字节的上限，请分批导入",
            content.len(),
            limit
        ));
    }
    let parts = split_content(&content, spec.max_items, spec.max_bytes)?;
    // 每批要么装满条数要么放不下下一条，因此批次数由总量与每批上限推导有界。
    let budget = spec.max_total.unwrap_or(content.len());
    let max_batches = (budget / spec.max_items)
        .saturating_add((budget / spec.max_bytes).saturating_mul(2))
        .saturating_add(4);
    if parts.len() > max_batches {
        return Err(format!(
            "内容需要 {} 批，超过单次 {} 批的分批上限，请缩小内容后导入",
            parts.len(),
            max_batches
        ));
    }
    let mut forms = Vec::with_capacity(parts.len());
    for part in parts {
        let mut batch = form.clone();
        for name in &spec.fields {
            batch.remove(name);
        }
        batch.insert(field.clone(), Value::String(part.text));
        forms.push(BatchForm {
            form: batch,
            items: part.items,
        });
    }
    Ok(Some(forms))
}

/// 按条数与字节上限切分导入内容；每批都是可独立解析的完整文本。
fn split_content(text: &str, max_items: usize, max_bytes: usize) -> Result<Vec<BatchPart>, String> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let trimmed = text.trim_start();
    if trimmed.starts_with('[') || trimmed.starts_with('{') {
        split_json(text, max_items, max_bytes)
    } else {
        split_records(text, max_items, max_bytes)
    }
}

fn render_json_batch(
    wrapper: &Option<serde_json::Map<String, Value>>,
    batch: &[Value],
) -> Result<String, String> {
    match wrapper {
        Some(wrapper) => {
            let mut object = wrapper.clone();
            object.insert("items".into(), Value::Array(batch.to_vec()));
            serde_json::to_string(&Value::Object(object)).map_err(|e| e.to_string())
        }
        None => serde_json::to_string(&Value::Array(batch.to_vec())).map_err(|e| e.to_string()),
    }
}

/// JSON 顶层数组或带 items 数组的对象按条目切批；对象保留全部顶层默认参数。
fn split_json(text: &str, max_items: usize, max_bytes: usize) -> Result<Vec<BatchPart>, String> {
    let Ok(doc) = serde_json::from_str::<Value>(text) else {
        // 无法解析时不能安全切分，交给服务端给出格式或大小错误。
        return Ok(vec![BatchPart {
            text: text.to_owned(),
            items: 0,
        }]);
    };
    let (items, wrapper) = match doc {
        Value::Array(items) => (items, None),
        Value::Object(mut object) => match object.remove("items") {
            Some(Value::Array(items)) => (items, Some(object)),
            _ => {
                return Ok(vec![BatchPart {
                    text: text.to_owned(),
                    items: 0,
                }]);
            }
        },
        _ => {
            return Ok(vec![BatchPart {
                text: text.to_owned(),
                items: 0,
            }]);
        }
    };
    if items.is_empty() {
        return Ok(vec![BatchPart {
            text: text.to_owned(),
            items: 0,
        }]);
    }
    if text.len() <= max_bytes && items.len() <= max_items {
        return Ok(vec![BatchPart {
            text: text.to_owned(),
            items: items.len(),
        }]);
    }
    let overhead = render_json_batch(&wrapper, &[])?.len();
    let mut lengths = Vec::with_capacity(items.len());
    for item in &items {
        lengths.push(
            serde_json::to_string(item)
                .map_err(|e| e.to_string())?
                .len(),
        );
    }
    let mut chunks: Vec<(usize, usize)> = Vec::new();
    let mut start = 0usize;
    let mut count = 0usize;
    let mut used = overhead;
    for (index, length) in lengths.iter().enumerate() {
        if count > 0 && (count >= max_items || used + 1 + length > max_bytes) {
            chunks.push((start, index));
            start = index;
            count = 0;
            used = overhead;
        }
        if count == 0 {
            if overhead + length > max_bytes {
                return Err(format!(
                    "第 {} 条记录超过单批 {} 字节上限，无法分批",
                    index + 1,
                    max_bytes
                ));
            }
            used = overhead + length;
        } else {
            used += 1 + length;
        }
        count += 1;
    }
    if count > 0 {
        chunks.push((start, items.len()));
    }
    let mut parts = Vec::with_capacity(chunks.len());
    for (start, end) in chunks {
        let batch = &items[start..end];
        parts.push(BatchPart {
            text: render_json_batch(&wrapper, batch)?,
            items: batch.len(),
        });
    }
    Ok(parts)
}

/// 按行切分并保留每行的原始换行符。
fn line_segments(text: &str) -> Vec<(&str, &str)> {
    let mut out = Vec::new();
    let bytes = text.as_bytes();
    let mut start = 0usize;
    let mut index = 0usize;
    while index < bytes.len() {
        if bytes[index] == b'\r' || bytes[index] == b'\n' {
            let end = index;
            if bytes[index] == b'\r' && bytes.get(index + 1) == Some(&b'\n') {
                index += 2;
            } else {
                index += 1;
            }
            out.push((&text[start..end], &text[end..index]));
            start = index;
        } else {
            index += 1;
        }
    }
    if start < text.len() {
        out.push((&text[start..], ""));
    }
    out
}

/// CSV/TSV 记录按引号规则切成原始文本（含换行），引号字段内的换行不拆。
fn delimited_records(text: &str, delimiter: char) -> Vec<String> {
    let chars: Vec<(usize, char)> = text.char_indices().collect();
    let mut records = Vec::new();
    let mut start = 0usize;
    let mut position = 0usize;
    let mut field_empty = true;
    let mut quoted = false;
    while position < chars.len() {
        let (byte, ch) = chars[position];
        if quoted {
            if ch == '"' {
                if chars
                    .get(position + 1)
                    .is_some_and(|(_, next)| *next == '"')
                {
                    position += 2;
                    continue;
                }
                quoted = false;
            }
            position += 1;
            continue;
        }
        match ch {
            '"' if field_empty => {
                quoted = true;
                field_empty = false;
            }
            c if c == delimiter => field_empty = true,
            '\r' | '\n' => {
                let mut end = byte + ch.len_utf8();
                if ch == '\r' && text[end..].starts_with('\n') {
                    end += 1;
                }
                records.push(text[start..end].to_owned());
                start = end;
                field_empty = true;
                while position < chars.len() && chars[position].0 < end {
                    position += 1;
                }
                continue;
            }
            _ => field_empty = false,
        }
        position += 1;
    }
    if start < text.len() {
        records.push(text[start..].to_owned());
    }
    records
}

/// 单列文本按行、多列文本按带表头的记录切批，表头在每批重复。
fn split_records(text: &str, max_items: usize, max_bytes: usize) -> Result<Vec<BatchPart>, String> {
    let head = text
        .split(['\n', '\r'])
        .find(|line| !line.trim().is_empty())
        .unwrap_or_default();
    let delimited = head.contains(',') || head.contains('\t');
    let raw: Vec<String> = if delimited {
        delimited_records(text, if head.contains('\t') { '\t' } else { ',' })
    } else {
        line_segments(text)
            .into_iter()
            .map(|(line, ending)| format!("{line}{ending}"))
            .collect()
    };
    let mut header: Option<String> = None;
    let mut data = Vec::new();
    for record in raw {
        if record.trim().is_empty() {
            continue;
        }
        if delimited && header.is_none() {
            header = Some(record);
        } else {
            data.push(record);
        }
    }
    let total = data.len();
    if total == 0 {
        return Ok(vec![BatchPart {
            text: text.to_owned(),
            items: 0,
        }]);
    }
    if total <= max_items && text.len() <= max_bytes {
        return Ok(vec![BatchPart {
            text: text.to_owned(),
            items: total,
        }]);
    }
    if header
        .as_ref()
        .is_some_and(|header| header.len() > max_bytes)
    {
        return Err(format!("表头超过单批 {max_bytes} 字节上限，无法分批"));
    }
    let mut parts = Vec::new();
    let mut current = String::new();
    let mut count = 0usize;
    for (index, record) in data.iter().enumerate() {
        if count > 0 && (count >= max_items || current.len() + record.len() > max_bytes) {
            parts.push(BatchPart {
                text: std::mem::take(&mut current),
                items: count,
            });
            count = 0;
        }
        if count == 0
            && let Some(header) = &header
        {
            current.push_str(header);
        }
        if current.len() + record.len() > max_bytes {
            return Err(format!(
                "第 {} 条记录超过单批 {} 字节上限，无法分批",
                index + 1,
                max_bytes
            ));
        }
        current.push_str(record);
        count += 1;
    }
    if count > 0 {
        parts.push(BatchPart {
            text: current,
            items: count,
        });
    }
    Ok(parts)
}

/// 只用于确认框等展示的汇总：声明的数字字段求和，字符串字段按批拼接。
fn aggregate_previews(results: &[Value], sum: &[String], join: &[String]) -> Value {
    let mut out = serde_json::Map::new();
    for name in sum {
        let mut integer = 0i128;
        let mut float = 0.0f64;
        let mut only_integers = true;
        for result in results {
            match result.get(name) {
                None => {}
                Some(value) => match value.as_i64() {
                    Some(value) => {
                        integer += i128::from(value);
                        float += value as f64;
                    }
                    None => {
                        only_integers = false;
                        float += value.as_f64().unwrap_or(0.0);
                    }
                },
            }
        }
        let value = if only_integers {
            i64::try_from(integer).map_or_else(|_| json!(float), |value| json!(value))
        } else {
            json!(float)
        };
        out.insert(name.clone(), value);
    }
    for name in join {
        let text = results
            .iter()
            .filter_map(|result| result.get(name).and_then(Value::as_str))
            .collect::<String>();
        out.insert(name.clone(), Value::String(text));
    }
    Value::Object(out)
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

/// 只读字段初值按字段类型保存：number 保留数字，其他字段仍为文本。
pub(super) fn initial_value(kind: &str, initial: &Option<Value>, text: &str) -> Value {
    if kind != "number" {
        return Value::String(text.to_owned());
    }
    match initial {
        Some(value @ Value::Number(_)) => value.clone(),
        Some(Value::String(raw)) => raw
            .trim()
            .parse::<i64>()
            .map(|number| json!(number))
            .ok()
            .or_else(|| {
                raw.trim()
                    .parse::<f64>()
                    .ok()
                    .filter(|number| number.is_finite())
                    .map(|number| json!(number))
            })
            .unwrap_or_else(|| Value::String(text.to_owned())),
        _ => Value::String(text.to_owned()),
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
    let unknown = || format!("未知的绑定 {text}");
    let single = |rest: &str| !rest.is_empty() && !rest.contains('.');
    let value = match source {
        "form" => {
            if !single(rest) {
                return Err(unknown());
            }
            match bindings.form.as_ref() {
                None => return Err(format!("$form.{rest} 只能在表单中使用")),
                Some(form) => form.get(rest).cloned(),
            }
        }
        "row" => bindings.row.as_ref().and_then(|row| get_path(row, rest)),
        "result" => bindings
            .result
            .as_ref()
            .and_then(|value| get_path(value, rest)),
        "context" => get_path(&bindings.context, rest),
        "filter" => {
            if !single(rest) {
                return Err(unknown());
            }
            bindings
                .filters
                .get(rest)
                .filter(|value| !value.is_empty())
                .cloned()
                .map(Value::String)
        }
        "local" => {
            // 本地搜索以组件路径（child_path 产物，如 "0.1"）为键。
            if rest.is_empty()
                || !rest
                    .split('.')
                    .all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
            {
                return Err(unknown());
            }
            bindings
                .local_search
                .get(rest)
                .filter(|value| !value.is_empty())
                .cloned()
                .map(Value::String)
        }
        "selected" => {
            if !rest.is_empty() {
                return Err(unknown());
            }
            bindings
                .selected
                .clone()
                .map(|ids| Value::Array(ids.into_iter().map(Value::String).collect()))
        }
        "cursor" => {
            if !rest.is_empty() {
                return Err(unknown());
            }
            bindings.cursor.clone()
        }
        _ => return Err(unknown()),
    };
    Ok(value)
}

/// 分批确认时提示跨批重复项只能以实际提交结果为准。
fn batch_confirm_text(text: String, batches: usize) -> String {
    if batches > 1 {
        format!("{text}（分批提交，跨批重复项以实际提交为准）")
    } else {
        text
    }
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
                        values.insert(name.clone(), initial_value(kind, &initial, &text));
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
        self.dialog_seq += 1;
        let id = self.dialog_seq;
        self.dialog = Some(DialogState {
            id,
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
                            if s.dialog.as_ref().is_some_and(|dialog| dialog.id == id) {
                                s.dialog = None;
                                s.dialog_seq += 1;
                                cx.notify();
                            }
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
        let origin = Origin::Dialog(dialog.id);
        let cmd = dialog.cmd.clone();
        let ctx = dialog.ctx.clone();
        let loaded = dialog.load_result.clone();
        cx.notify();
        self.proceed_command(cmd, ctx, Some(form), loaded, origin, w, cx);
    }

    /// 取消对话框：立即作废在途命令并关闭窗口上的对话框。
    pub(super) fn dismiss_dialog(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.dialog.take().is_some() {
            self.dialog_seq += 1;
            w.close_dialog(cx);
            cx.notify();
        }
    }

    /// 弹窗流程成功结束：只关闭仍属于本次提交的对话框，不关闭后来打开的新对话框。
    pub(super) fn dialog_finished(
        &mut self,
        origin: Origin,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Origin::Dialog(id) = origin
            && self.dialog.as_ref().is_some_and(|dialog| dialog.id == id)
        {
            self.dialog = None;
            self.dialog_seq += 1;
            w.close_dialog(cx);
            cx.notify();
        }
    }

    pub(super) fn dialog_failed(
        &mut self,
        origin: Origin,
        error: String,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self
            .source
            .connection()
            .is_some_and(|conn| !conn.api.signed_in())
        {
            // 凭据失效时关闭对话框并进入重新验证，错误不能只留在弹窗里。
            if let Origin::Dialog(id) = origin
                && self.dialog.as_ref().is_some_and(|dialog| dialog.id == id)
            {
                self.dialog_finished(origin, w, cx);
            }
            login::unauthorized(self, w, cx);
            return;
        }
        if let Origin::Dialog(id) = origin
            && let Some(dialog) = self.dialog.as_mut().filter(|dialog| dialog.id == id)
        {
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
        self.proceed_command(submit.clone(), ctx, Some(form), None, Origin::Inline, w, cx);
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
                move |s, result, w, cx| {
                    if s.page != ctx.page {
                        return;
                    }
                    match result {
                        Ok(value) => {
                            s.proceed_command(cmd, ctx, None, Some(value), Origin::Command, w, cx)
                        }
                        Err(error) => s.report_error(error, w, cx),
                    }
                },
            );
            return;
        }
        self.proceed_command(cmd.clone(), ctx, None, None, Origin::Command, w, cx);
    }

    /// origin: None 表示普通命令，Some(true) 来自对话框提交，Some(false) 来自页内表单。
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
        origin: Origin,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if origin == Origin::Command && cmd["form"].is_object() {
            self.open_dialog(cmd, ctx, loaded, w, cx);
            return;
        }
        let bindings = self.bindings_for(&ctx, form.as_ref(), loaded.as_ref());
        if let Some(preflight) = cmd.get("preflight").filter(|value| !value.is_null()) {
            let spec = match batch_spec(&cmd) {
                Ok(spec) => spec,
                Err(error) => {
                    self.fail_command(error, origin, w, cx);
                    return;
                }
            };
            let batches = match spec.as_ref() {
                Some(spec) => match batch_forms(spec, form.as_ref()) {
                    Ok(batches) => batches,
                    Err(error) => {
                        self.fail_command(error, origin, w, cx);
                        return;
                    }
                },
                None => None,
            };
            if let (Some(spec), Some(batches)) = (spec, batches) {
                let mut prepared = Vec::with_capacity(batches.len());
                for batch in &batches {
                    let batch_bindings =
                        self.bindings_for(&ctx, Some(&batch.form), loaded.as_ref());
                    match self.prepare_request(preflight, &batch_bindings) {
                        Ok(request) => prepared.push(request),
                        Err(error) => {
                            self.fail_command(error, origin, w, cx);
                            return;
                        }
                    }
                }
                let (batch_forms_values, batch_items): (Vec<_>, Vec<_>) = batches
                    .into_iter()
                    .map(|batch| (batch.form, batch.items))
                    .unzip();
                let (source, app) = (self.source.clone(), self.app.clone());
                self.run_async(
                    w,
                    cx,
                    move || {
                        let mut results = Vec::with_capacity(prepared.len());
                        for (index, request) in prepared.iter().enumerate() {
                            match call_prepared(&source, &app, request) {
                                Ok(value) => results.push(value),
                                Err(error) => {
                                    return Err(format!(
                                        "第 {} 批预估失败（前 {} 批已通过）：{error}",
                                        index + 1,
                                        index
                                    ));
                                }
                            }
                        }
                        Ok(results)
                    },
                    move |s, result, w, cx| {
                        if !origin.live(s.dialog.as_ref()) {
                            return;
                        }
                        if s.page != ctx.page {
                            if origin.is_dialog() {
                                s.dialog_failed(origin, "页面已切换，请重新操作".into(), w, cx);
                            }
                            return;
                        }
                        match result {
                            Ok(previews) => {
                                let aggregate =
                                    aggregate_previews(&previews, &spec.sum, &spec.join);
                                let run = BatchRun {
                                    forms: batch_forms_values,
                                    items: batch_items,
                                    previews,
                                    aggregate,
                                };
                                s.confirm_or_execute(
                                    cmd,
                                    ctx,
                                    form,
                                    Some(ResultCtx::Batch(run)),
                                    origin,
                                    w,
                                    cx,
                                );
                            }
                            Err(error) => s.fail_command(error, origin, w, cx),
                        }
                    },
                );
                return;
            }
            let prepared = match self.prepare_request(preflight, &bindings) {
                Ok(prepared) => prepared,
                Err(error) => {
                    self.fail_command(error, origin, w, cx);
                    return;
                }
            };
            let (source, app) = (self.source.clone(), self.app.clone());
            self.run_async(
                w,
                cx,
                move || call_prepared(&source, &app, &prepared),
                move |s, result, w, cx| {
                    if !origin.live(s.dialog.as_ref()) {
                        return;
                    }
                    if s.page != ctx.page {
                        if origin.is_dialog() {
                            s.dialog_failed(origin, "页面已切换，请重新操作".into(), w, cx);
                        }
                        return;
                    }
                    match result {
                        Ok(preflight) => s.confirm_or_execute(
                            cmd,
                            ctx,
                            form,
                            Some(ResultCtx::Plain(preflight)),
                            origin,
                            w,
                            cx,
                        ),
                        Err(error) => {
                            s.fail_command(error, origin, w, cx);
                        }
                    }
                },
            );
            return;
        }
        self.confirm_or_execute(cmd, ctx, form, loaded.map(ResultCtx::Plain), origin, w, cx);
    }

    fn fail_command(
        &mut self,
        error: String,
        origin: Origin,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if origin.is_dialog() {
            self.dialog_failed(origin, error, w, cx);
        } else {
            self.report_error(error, w, cx);
        }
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
        result_ctx: Option<ResultCtx>,
        origin: Origin,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Some(confirm) = cmd["confirm"].as_str() {
            let bindings = self.bindings_for(
                &ctx,
                form.as_ref(),
                result_ctx.as_ref().map(ResultCtx::value),
            );
            let mut text = interpolate(confirm, &bindings);
            if let Some(ResultCtx::Batch(run)) = &result_ctx {
                text = batch_confirm_text(text, run.forms.len());
            }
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
                            s.execute(cmd, ctx, form, result_ctx, origin, w, cx);
                        });
                        true
                    })
                    .on_cancel(move |_, _, cx| {
                        // 取消确认后回到对话框继续编辑，提交按钮要恢复可用。
                        if let Origin::Dialog(id) = origin {
                            cancel_studio.update(cx, |s, cx| {
                                if let Some(dialog) =
                                    s.dialog.as_mut().filter(|dialog| dialog.id == id)
                                {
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
        self.execute(cmd, ctx, form, result_ctx, origin, w, cx);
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
        result_ctx: Option<ResultCtx>,
        origin: Origin,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !origin.live(self.dialog.as_ref()) {
            return;
        }
        let bindings = self.bindings_for(
            &ctx,
            form.as_ref(),
            result_ctx.as_ref().map(ResultCtx::value),
        );
        let prepared = match self.prepare_request(&cmd["request"], &bindings) {
            Ok(prepared) => prepared,
            Err(error) => {
                self.fail_command(error, origin, w, cx);
                return;
            }
        };
        if is_host_op(&prepared.op) {
            if origin.is_dialog() {
                self.dialog_finished(origin, w, cx);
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
        if origin.is_dialog()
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
                if origin.is_dialog() {
                    self.dialog_failed(origin, error, w, cx);
                } else {
                    self.report_error(error, w, cx);
                }
                return;
            }
            _ => None,
        };
        let key = pending_key(&prepared, chunk.is_some());
        if !self.pending.insert(key.clone()) {
            if origin.is_dialog()
                && let Some(dialog) = &mut self.dialog
            {
                dialog.busy = false;
                cx.notify();
            }
            return;
        }
        if let Some(ResultCtx::Batch(run)) = result_ctx {
            let mut prepared_batches = Vec::with_capacity(run.previews.len());
            for (batch_form, preview) in run.forms.iter().zip(&run.previews) {
                let bindings = self.bindings_for(&ctx, Some(batch_form), Some(preview));
                match self.prepare_request(&cmd["request"], &bindings) {
                    Ok(request) => prepared_batches.push(request),
                    Err(error) => {
                        self.pending.remove(&key);
                        self.fail_command(error, origin, w, cx);
                        return;
                    }
                }
            }
            let (sum, join) = batch_spec(&cmd)
                .ok()
                .flatten()
                .map(|spec| (spec.sum, spec.join))
                .unwrap_or_default();
            let total = prepared_batches.len();
            let items = run.items;
            self.run_async(
                w,
                cx,
                move || {
                    let mut responses = Vec::with_capacity(prepared_batches.len());
                    let mut done_batches = 0usize;
                    let mut done_items = 0usize;
                    for (index, request) in prepared_batches.iter().enumerate() {
                        match call_prepared(&source, &app, request) {
                            Ok(value) => {
                                done_batches += 1;
                                done_items += items.get(index).copied().unwrap_or(0);
                                responses.push(value);
                            }
                            Err(error) => {
                                return Ok(Err(format!(
                                    "已处理 {done_batches}/{total} 批、{done_items} 条，第 {} 批失败：{error}",
                                    index + 1
                                )));
                            }
                        }
                    }
                    Ok(Ok(responses))
                },
                move |s, result, w, cx| {
                    s.pending.remove(&key);
                    match result {
                        Ok(Ok(responses)) => {
                            if origin.is_dialog() {
                                s.dialog_finished(origin, w, cx);
                            }
                            let value = aggregate_previews(&responses, &sum, &join);
                            match result_mode.as_str() {
                                "sheet" => s.open_result_sheet(title.clone(), value, w, cx),
                                "none" => {}
                                _ => {
                                    let message =
                                        success.clone().unwrap_or_else(|| "操作已完成".into());
                                    s.toast(message, w, cx);
                                }
                            }
                            s.after_op_success(&op, &ctx, w, cx);
                        }
                        Ok(Err(error)) => {
                            // 已导入的批次已落库，刷新数据保留未完成状态；对话框保留错误可修改后重试。
                            s.load_page_data(w, cx);
                            s.dialog_failed(origin, error, w, cx);
                        }
                        Err(error) => s.dialog_failed(origin, error, w, cx),
                    }
                },
            );
            return;
        }
        match chunked {
            Some((ids, size)) => {
                let processed = ids.clone();
                let table = ctx.table.clone();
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
                                return Ok(Err((done, error)));
                            }
                            done += part.len();
                        }
                        Ok(Ok(done))
                    },
                    move |s, result, w, cx| {
                        s.pending.remove(&key);
                        match result {
                            Ok(Ok(done)) => {
                                if origin.is_dialog() {
                                    s.dialog_finished(origin, w, cx);
                                }
                                let text = format!(
                                    "{} {done} 项",
                                    success.clone().unwrap_or_else(|| "已处理".into())
                                );
                                s.toast(text, w, cx);
                                s.after_op_success(&op, &ctx, w, cx);
                            }
                            Ok(Err((done, error))) => {
                                // 已成功的批次取消勾选，失败后保持勾选的只是未完成的项。
                                if let Some(at) = &table
                                    && let Some(state) = s.tables.get_mut(at)
                                {
                                    for id in &processed[..done] {
                                        state.unselect(id);
                                    }
                                }
                                s.load_page_data(w, cx);
                                s.dialog_failed(
                                    origin,
                                    format!("已处理 {done} 项，随后失败：{error}"),
                                    w,
                                    cx,
                                );
                            }
                            Err(error) => s.dialog_failed(origin, error, w, cx),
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
                                if origin.is_dialog() {
                                    s.dialog_finished(origin, w, cx);
                                }
                                if let Err(error) = s.check_app_result(&op, &value, cx) {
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
                                s.dialog_failed(origin, error, w, cx);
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
        cx: &mut Context<Self>,
    ) -> Result<(), String> {
        match op {
            "create" => crate::remote::check_summary(value, &value["id"])
                .map_err(|_| "创建结果不完整，请刷新列表核对".to_owned()),
            "edit" | "enable" if matches!(self.source, Workspace::Cloud(..)) => {
                let expected = self.app["id"].clone();
                crate::remote::check_summary(value, &expected)?;
                self.apply_summary(value.clone(), cx);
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
            self.refresh_page_data(w, cx);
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
    // 复选框自带可见标签，字段容器不再重复显示同一名称。
    let mut wrapper = field();
    if kind != "toggle" {
        wrapper = wrapper.label(label.clone());
    }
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
        let origin_kind = self
            .dialog
            .as_ref()
            .map_or(Origin::Inline, |dialog| Origin::Dialog(dialog.id));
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
                            s.apply_dialog_file(&target, &name, outcome, origin_kind, w, cx)
                        });
                    }
                }
                Ok(None) => {}
                Err(error) => Studio::settle(weak, cx, &origin, |s, w, cx| {
                    s.dialog_failed(origin_kind, error, w, cx)
                }),
            }
        })
        .detach();
    }

    pub(super) fn apply_dialog_file(
        &mut self,
        target: &FieldTarget,
        name: &str,
        outcome: Result<(String, String), String>,
        origin: Origin,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !origin.live(self.dialog.as_ref()) {
            return;
        }
        match outcome {
            Ok((file_name, text)) => {
                self.set_field_value(target, name, Value::String(text));
                if let Origin::Dialog(id) = origin
                    && let Some(dialog) = self.dialog.as_mut().filter(|dialog| dialog.id == id)
                {
                    dialog.file_names.insert(name.to_owned(), file_name);
                    dialog.error = None;
                }
                cx.notify();
            }
            Err(error) => self.dialog_failed(origin, error, w, cx),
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
        let cancel_studio = studio.clone();
        h_flex()
            .gap_2()
            .child(
                Button::new("dialog-cancel")
                    .label("取消")
                    .on_click(move |_, w, cx| {
                        cancel_studio.update(cx, |s, cx| s.dismiss_dialog(w, cx));
                    }),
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

#[cfg(test)]
mod tests {
    use super::{
        aggregate_previews, batch_confirm_text, batch_forms, batch_spec, initial_value,
        render_json_batch, resolve_binding, split_content,
    };
    use serde_json::{Value, json};
    use std::collections::HashMap;

    fn ids(parts: &[super::BatchPart]) -> Vec<usize> {
        parts.iter().map(|part| part.items).collect()
    }

    #[test]
    fn plain_lines_split_on_bytes_items_crlf_and_bom() {
        let parts = split_content("\u{feff}a\r\nb\r\nc\r\n", 10, 6).expect("切批");
        assert_eq!(ids(&parts), [2, 1]);
        assert_eq!(parts[0].text, "a\r\nb\r\n");
        assert_eq!(parts[1].text, "c\r\n");
        // 字节上限按 UTF-8 计算，多字节字符不被拆开。
        let text = "卡密一\n卡密二\n卡密三\n";
        let parts = split_content(text, 10, 22).expect("切批");
        assert_eq!(ids(&parts), [2, 1]);
        assert_eq!(
            parts
                .iter()
                .map(|part| part.text.as_str())
                .collect::<String>(),
            text
        );
        // 条数上限：5 行按每批 2 条切分。
        let parts = split_content("1\n2\n3\n4\n5\n", 2, 1024).expect("切批");
        assert_eq!(ids(&parts), [2, 2, 1]);
        assert_eq!(
            format!("{}{}{}", parts[0].text, parts[1].text, parts[2].text),
            "1\n2\n3\n4\n5\n"
        );
        // 单条记录超过单批字节上限时直接报错，不拆坏记录。
        let error = split_content("123456\n7\n", 10, 5).expect_err("超限");
        assert!(error.contains("第 1 条记录"), "{error}");
        // 空白内容交给服务端校验。
        let parts = split_content(" \n\n", 10, 1024).expect("空白");
        assert_eq!(ids(&parts), [0]);
    }

    #[test]
    fn csv_split_repeats_header_and_keeps_quoted_newlines() {
        let csv = "\u{feff}key,note\r\nA,\"x\r\ny\"\r\nB,\"z\"\r\nC,plain\r\n";
        let parts = split_content(csv, 2, 1024).expect("切批");
        assert_eq!(ids(&parts), [2, 1]);
        assert_eq!(parts[0].text, "key,note\r\nA,\"x\r\ny\"\r\nB,\"z\"\r\n");
        assert_eq!(parts[1].text, "key,note\r\nC,plain\r\n");
        for part in &parts {
            assert!(part.text.starts_with("key,note\r\n"));
            assert!(part.text.len() <= 1024);
        }
        // TSV 同样保留表头；未超限时保持原文不变。
        let tsv = "key\tnote\nA\t1\nB\t2\n";
        let parts = split_content(tsv, 10, 1024).expect("切批");
        assert_eq!(parts.len(), 1);
        assert_eq!(parts[0].text, tsv);
        assert_eq!(ids(&parts), [2]);
        // 多字节记录按字节切批且不截断字符。
        let text = "key,note\n之一,甲\n之二,乙\n之三,丙\n";
        let parts = split_content(text, 10, 20).expect("切批");
        for part in &parts {
            assert!(part.text.starts_with("key,note\n"));
            assert!(part.text.len() <= 20);
        }
    }

    #[test]
    fn json_split_keeps_wrapper_defaults_and_item_bytes() {
        let content = r#"{"items":[{"key":"a"},{"key":"b"},{"key":"c"}],"days":7,"hours":2,"note":"n","include_expired":true,"infer":false}"#;
        let doc: Value = serde_json::from_str(content).expect("JSON");
        let mut wrapper = doc.as_object().cloned().expect("对象");
        let items = match wrapper.remove("items") {
            Some(Value::Array(items)) => items,
            _ => panic!("items"),
        };
        let parts = split_content(content, 2, 1024).expect("切批");
        assert_eq!(ids(&parts), [2, 1]);
        for part in &parts {
            let batch: Value = serde_json::from_str(&part.text).expect("批次 JSON");
            assert_eq!(batch["days"], json!(7));
            assert_eq!(batch["hours"], json!(2));
            assert_eq!(batch["note"], json!("n"));
            assert_eq!(batch["include_expired"], json!(true));
            assert_eq!(batch["infer"], json!(false));
        }
        let first: Value = serde_json::from_str(&parts[0].text).expect("批次 JSON");
        assert_eq!(first["items"], json!([{"key":"a"},{"key":"b"}]));
        let second: Value = serde_json::from_str(&parts[1].text).expect("批次 JSON");
        assert_eq!(second["items"], json!([{"key":"c"}]));
        // 顶层数组按条目序列化切批，字节计算含包装括号与分隔逗号。
        let array = r#"[{"key":"a"},{"key":"b"},{"key":"c"}]"#;
        let single = render_json_batch(&None, &[items[0].clone()])
            .expect("条目")
            .len();
        let parts = split_content(array, 10, single + 1).expect("切批");
        assert_eq!(ids(&parts), [1, 1, 1]);
        for part in &parts {
            assert!(part.text.len() <= single + 1);
        }
        // 单批不超限时保留原文格式；空数组交给服务端处理。
        let parts = split_content(array, 10, 1024).expect("切批");
        assert_eq!(parts.len(), 1);
        assert_eq!(parts[0].text, array);
        let parts = split_content("[]", 10, 1024).expect("切批");
        assert_eq!(ids(&parts), [0]);
        assert_eq!(parts[0].text, "[]");
        // 对象顶层选项经 JSON 往返后仍逐批保留。
        let rendered = render_json_batch(&Some(wrapper), &items[..1]).expect("渲染");
        let batch: Value = serde_json::from_str(&rendered).expect("批次 JSON");
        assert_eq!(batch["items"], json!([{"key":"a"}]));
        assert_eq!(batch["days"], json!(7));
    }

    #[test]
    fn batch_forms_takes_first_content_field_and_sets_total_limit() {
        let command = json!({"batch": {
            "fields": ["file", "text"],
            "max_items": 2,
            "max_bytes": 1024,
            "max_total": 4096,
            "sum": ["count", "skipped"],
            "join": ["plan"]
        }});
        let spec = batch_spec(&command).expect("解析").expect("声明");
        let mut form = HashMap::new();
        form.insert("file".to_owned(), json!("A\nB\nC\n"));
        form.insert("text".to_owned(), json!("忽略的粘贴内容"));
        let forms = batch_forms(&spec, Some(&form))
            .expect("切批")
            .expect("内容");
        assert_eq!(forms.len(), 2);
        assert_eq!(forms[0].items, 2);
        assert_eq!(forms[0].form["file"], json!("A\nB\n"));
        assert_eq!(forms[1].form["file"], json!("C\n"));
        assert!(!forms[0].form.contains_key("text"));
        // 只有粘贴内容时使用 text 字段，其他声明字段被移除。
        let mut form = HashMap::new();
        form.insert("text".to_owned(), json!("X\n"));
        let forms = batch_forms(&spec, Some(&form))
            .expect("切批")
            .expect("内容");
        assert_eq!(forms.len(), 1);
        assert_eq!(forms[0].form["text"], json!("X\n"));
        assert!(!forms[0].form.contains_key("file"));
        // 没有内容时不做分批，由服务端返回「请选择文件或粘贴导入内容」。
        let mut form = HashMap::new();
        form.insert("file".to_owned(), json!(""));
        assert!(batch_forms(&spec, Some(&form)).expect("切批").is_none());
        assert!(batch_forms(&spec, None).expect("切批").is_none());
        // 总量上限在切批前拦截。
        let mut form = HashMap::new();
        form.insert("file".to_owned(), json!("A\nB\nC\n"));
        let error = batch_forms(&spec, Some(&form));
        assert!(error.is_ok());
        let mut small = command;
        small["batch"]["max_total"] = json!(3);
        let small = batch_spec(&small).expect("解析").expect("声明");
        let mut form = HashMap::new();
        form.insert("file".to_owned(), json!("A\nB\nC\n"));
        let error = batch_forms(&small, Some(&form)).expect_err("超限");
        assert!(error.contains("超过每次 3 字节"), "{error}");
        // 声明不完整时客户端拒绝执行，不按单次提交。
        assert!(batch_spec(&json!({"batch": {"fields": []}})).is_err());
        assert!(batch_spec(&json!({"batch": {"fields": ["file"], "max_items": 1}})).is_err());
    }

    #[test]
    fn preview_aggregate_sums_and_joins_declared_fields() {
        let results = [
            json!({"count": 2, "skipped": 1, "plan": "10", "total": 3}),
            json!({"count": 3, "skipped": 0, "plan": "1"}),
        ];
        let aggregate = aggregate_previews(
            &results,
            &["count".to_owned(), "skipped".to_owned()],
            &["plan".to_owned()],
        );
        assert_eq!(aggregate, json!({"count": 5, "skipped": 1, "plan": "101"}));
        // 非整数按小数汇总；缺失字段不贡献。
        let aggregate = aggregate_previews(
            &[json!({"count": 1.5}), json!({}), json!({"count": 2})],
            &["count".to_owned()],
            &[],
        );
        assert_eq!(aggregate, json!({"count": 3.5}));
    }

    #[test]
    fn readonly_numbers_keep_numeric_type() {
        assert_eq!(initial_value("number", &Some(json!(42)), "42"), json!(42));
        assert_eq!(initial_value("number", &Some(json!("12")), "12"), json!(12));
        assert_eq!(
            initial_value("number", &Some(json!("1.5")), "1.5"),
            json!(1.5)
        );
        assert_eq!(initial_value("number", &Some(json!("x")), "x"), json!("x"));
        assert_eq!(initial_value("number", &None, ""), json!(""));
        assert_eq!(initial_value("text", &Some(json!(42)), "42"), json!("42"));
    }

    #[test]
    fn binding_paths_are_tightened() {
        let bindings = super::Bindings {
            form: Some(HashMap::from([
                ("a".to_owned(), json!(1)),
                ("a.b".to_owned(), json!(2)),
            ])),
            filters: HashMap::from([("status".to_owned(), "active".to_owned())]),
            local_search: HashMap::from([("0.1".to_owned(), "search".to_owned())]),
            cursor: Some(json!("cursor-token")),
            selected: Some(vec!["x".to_owned()]),
            context: json!({"app": {"name": "A"}}),
            row: Some(json!({"id": "r"})),
            result: Some(json!({"plan": "11"})),
        };
        assert_eq!(
            resolve_binding("$form.a", &bindings).expect("form"),
            Some(json!(1))
        );
        assert!(resolve_binding("$form.a.b", &bindings).is_err());
        assert!(resolve_binding("$form", &bindings).is_err());
        assert_eq!(
            resolve_binding("$filter.status", &bindings).expect("filter"),
            Some(json!("active"))
        );
        assert!(resolve_binding("$filter.a.b", &bindings).is_err());
        assert_eq!(
            resolve_binding("$local.0.1", &bindings).expect("local"),
            Some(json!("search"))
        );
        assert!(
            resolve_binding("$local.0", &bindings)
                .expect("local")
                .is_none()
        );
        assert!(resolve_binding("$local.abc", &bindings).is_err());
        assert!(resolve_binding("$local", &bindings).is_err());
        assert_eq!(
            resolve_binding("$cursor", &bindings).expect("cursor"),
            Some(json!("cursor-token"))
        );
        assert!(resolve_binding("$cursor.id", &bindings).is_err());
        assert!(resolve_binding("$selected.x", &bindings).is_err());
        assert_eq!(
            resolve_binding("$row.id", &bindings).expect("row"),
            Some(json!("r"))
        );
        assert_eq!(
            resolve_binding("$context.app.name", &bindings).expect("context"),
            Some(json!("A"))
        );
        assert_eq!(
            resolve_binding("$result.plan", &bindings).expect("result"),
            Some(json!("11"))
        );
        assert!(resolve_binding("$bogus.x", &bindings).is_err());
    }

    #[test]
    fn batch_confirmation_mentions_actual_submission() {
        assert_eq!(batch_confirm_text("确认？".into(), 1), "确认？");
        assert_eq!(
            batch_confirm_text("确认？".into(), 3),
            "确认？（分批提交，跨批重复项以实际提交为准）"
        );
    }
}

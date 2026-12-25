use super::*;
use std::collections::{BTreeMap, HashSet};

const BATCH: usize = 100;
pub(crate) const INPUTS: &[(&str, &str)] = &[
    ("issue_key", ""),
    ("issue_prefix", ""),
    ("issue_length", "16"),
    ("issue_devices", "1"),
    ("issue_sessions", "1"),
    ("issue_unbinds", "1"),
    ("issue_note", ""),
    ("edit_hours", "24"),
    ("edit_devices", ""),
    ("edit_sessions", ""),
    ("edit_unbinds", ""),
    ("edit_note", ""),
    ("import_hours", "24"),
    ("import_devices", ""),
    ("import_sessions", ""),
    ("import_unbinds", ""),
    ("import_note", ""),
];

const CHARSETS: &[(&str, &str)] = &[
    ("alnum", "字母和数字"),
    ("upper", "大写字母和数字"),
    ("lower", "小写字母和数字"),
    ("letters", "仅字母"),
    ("digits", "仅数字"),
];
const ADJUSTMENTS: &[(&str, &str)] = &[
    ("add", "续期"),
    ("subtract", "减时"),
    ("set", "重设时长"),
    ("keep", "保留时长"),
];

#[derive(Default)]
pub(crate) struct Cards {
    charset: usize,
    permanent: bool,
    import_permanent: bool,
    include_expired: bool,
    infer: bool,
    adjust: usize,
    clear_note: bool,
    target: Option<(String, String)>,
    file: Option<PathBuf>,
    preview: Option<Preview>,
    generated: Vec<(String, String)>,
}

#[derive(PartialEq)]
struct ImportSource {
    file: Option<PathBuf>,
    text: String,
    defaults: Value,
    revision: Value,
}

struct Preview {
    source: ImportSource,
    text: Option<String>,
    plan: String,
    count: usize,
    skipped: usize,
}

struct Import {
    options: Value,
    items: Vec<Value>,
    duplicates: usize,
}

fn read_cards(path: &std::path::Path) -> Result<String, String> {
    fs::read_to_string(path).map_err(|e| format!("读取导入文件失败，请选择 UTF-8 文本：{e}"))
}

fn import_column(name: &str) -> &str {
    match name.trim() {
        "卡密" => "key",
        "备注" => "note",
        "有效小时" | "有效时长（小时）" => "hours",
        "有效天数" => "days",
        "设备上限" => "max_devices",
        "会话上限" => "max_sessions",
        "解绑次数" | "可解绑次数" => "unbinds",
        "到期时间" => "expires",
        "激活时间" => "activated",
        "永久卡" => "permanent",
        "固定到期" => "fixed",
        field => field,
    }
}

fn parse_text(text: &str, csv_file: bool) -> Result<Vec<Value>, String> {
    let first = text
        .lines()
        .find(|row| !row.trim().is_empty())
        .ok_or("文件为空")?;
    let tab = first.contains('\t');
    if !csv_file && !tab && !first.contains(',') {
        return Ok(text
            .lines()
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(|v| json!({"key":v}))
            .collect());
    }
    let mut reader = csv::ReaderBuilder::new()
        .delimiter(if tab { b'\t' } else { b',' })
        .has_headers(false)
        .from_reader(text.as_bytes());
    let mut headers = Vec::new();
    let mut items = Vec::new();
    for (i, record) in reader.records().enumerate() {
        let row = record.map_err(|e| format!("第 {} 条记录格式错误：{e}", i + 1))?;
        if i == 0 {
            if row.iter().any(|name| import_column(name) == "key") {
                for name in &row {
                    let field = import_column(name);
                    if !matches!(
                        field,
                        "key"
                            | "id"
                            | "note"
                            | "hours"
                            | "days"
                            | "max_devices"
                            | "max_sessions"
                            | "unbinds"
                            | "activated"
                            | "expires"
                            | "permanent"
                            | "fixed"
                    ) {
                        return Err(format!("不支持的列名：{name}"));
                    }
                    if headers.iter().any(|old| old == field) {
                        return Err(format!("列名重复：{name}"));
                    }
                    headers.push(field.to_owned());
                }
                continue;
            }
            if row.len() != 1 {
                return Err("详细 TXT 或 CSV 第一行须包含 key 或卡密列名".into());
            }
            headers.push("key".to_owned());
        }
        let mut item = json!({});
        for (name, raw) in headers.iter().zip(row.iter()) {
            let value = raw.trim();
            if value.is_empty() || name == "id" {
                continue;
            }
            item[name.as_str()] = match name.as_str() {
                "key" => {
                    // 简单 CSV 导出会转义以公式字符开头的卡密。
                    let key = if headers == ["id", "key"] {
                        value
                            .strip_prefix('\'')
                            .filter(|v| v.starts_with(['+', '-', '=', '@']))
                            .unwrap_or(value)
                    } else {
                        value
                    };
                    json!(key)
                }
                "note" => json!(raw),
                "permanent" | "fixed" => match value {
                    "1" | "true" | "是" => json!(true),
                    "0" | "false" | "否" => json!(false),
                    _ => return Err(format!("第 {} 条记录的 {name} 请填 true 或 false", i + 1)),
                },
                "activated" | "expires" => json!(
                    value
                        .parse::<f64>()
                        .map_err(|_| format!("第 {} 条记录的 {name} 请填 Unix 秒", i + 1))?
                ),
                _ => json!(
                    value
                        .parse::<u64>()
                        .map_err(|_| format!("第 {} 条记录的 {name} 请填非负整数", i + 1))?
                ),
            };
        }
        items.push(item);
    }
    Ok(items)
}

impl ImportSource {
    fn parse(&self, file_text: Option<&str>) -> Result<Import, String> {
        let text = file_text
            .unwrap_or(&self.text)
            .trim_start_matches('\u{feff}');
        let ext = self
            .file
            .as_ref()
            .and_then(|p| p.extension())
            .and_then(|e| e.to_str())
            .unwrap_or("json")
            .to_ascii_lowercase();
        let mut options = self.defaults.clone();
        let mut items = match ext.as_str() {
            "json" => {
                let mut doc = serde_json::from_str::<Value>(text)
                    .map_err(|e| format!("导入 JSON 格式错误：{e}"))?;
                if doc.is_object() {
                    let rows = doc["items"].take();
                    if !doc["days"].is_null() {
                        options.as_object_mut().expect("导入选项").remove("hours");
                    }
                    for key in [
                        "hours",
                        "days",
                        "max_devices",
                        "max_sessions",
                        "unbinds",
                        "note",
                        "include_expired",
                        "infer",
                    ] {
                        if let Some(value) = doc.get(key) {
                            options[key] = value.clone();
                        }
                    }
                    doc = rows;
                }
                match doc {
                    Value::Array(rows) => rows,
                    _ => return Err("请选择 JSON 数组，或带 items 数组的对象".into()),
                }
            }
            "txt" | "csv" => parse_text(text, ext == "csv")?,
            _ => return Err("请选择 TXT、CSV 或 JSON 文件".into()),
        };
        if items.is_empty() {
            return Err("没有可导入的卡密".into());
        }
        for (index, row) in items.iter_mut().enumerate() {
            if let Some(key) = row.as_str() {
                *row = json!({"key":key});
            }
            if row["key"].as_str().is_none_or(str::is_empty) {
                return Err(format!("第 {} 条记录缺少卡密", index + 1));
            }
        }
        // 预览不写库，后续批次无法看到前一批的重复项。统一保留源文件中的第一条。
        let original = items.len();
        let mut seen = HashSet::new();
        items.retain(|row| seen.insert(row["key"].as_str().expect("已验证卡密").to_owned()));
        Ok(Import {
            options,
            duplicates: original - items.len(),
            items,
        })
    }
}

fn validate_plan(result: &Value, size: usize) -> Result<&str, String> {
    let plan = result["plan"]
        .as_str()
        .ok_or("导入结果缺少计划，请重新预览")?;
    let count = plan.bytes().filter(|&b| b == b'1').count();
    if plan.len() != size
        || !plan.bytes().all(|b| matches!(b, b'0' | b'1'))
        || result["count"] != count
        || result["skipped"] != size - count
    {
        return Err("导入结果与数量不符，请核对服务器记录".into());
    }
    Ok(plan)
}

struct CardApi {
    api: Remote,
    id: Value,
    revision: Value,
}
impl CardApi {
    fn call(&self, action: &str, input: Value) -> Result<Value, String> {
        self.api.call(
            "invoke",
            json!({"id":self.id,"revision":self.revision,"action":action,"input":input}),
        )
    }
    fn preview(&self, source: ImportSource) -> Result<Preview, String> {
        let text = source.file.as_deref().map(read_cards).transpose()?;
        let import = source.parse(text.as_deref())?;
        let mut plan = String::with_capacity(import.items.len());
        let mut input = import.options;
        for rows in import.items.chunks(BATCH) {
            input["items"] = json!(rows);
            let result = self.call("import_preview", input.clone())?;
            plan.push_str(validate_plan(&result, rows.len())?);
        }
        let count = plan.bytes().filter(|&b| b == b'1').count();
        Ok(Preview {
            source,
            text,
            plan,
            count,
            skipped: import.items.len() + import.duplicates - count,
        })
    }
    fn import(&self, preview: Preview) -> Result<String, String> {
        let text = preview.source.file.as_deref().map(read_cards).transpose()?;
        if text != preview.text {
            return Err("导入文件已变更，请重新预览".into());
        }
        let import = preview.source.parse(text.as_deref())?;
        let mut input = import.options;
        let mut committed = 0u64;
        for (i, rows) in import.items.chunks(BATCH).enumerate() {
            let start = i * BATCH;
            let plan = &preview.plan[start..start + rows.len()];
            input["items"] = json!(rows);
            input["plan"] = json!(plan);
            let batch = self.call("import_cards", input.clone()).and_then(|result| {
                if validate_plan(&result, rows.len())? != plan {
                    return Err("提交结果与预览不符".into());
                }
                result["count"]
                    .as_u64()
                    .ok_or_else(|| "缺少成功数量".into())
            });
            match batch {
                Ok(n) => committed += n,
                Err(e) => {
                    let pending = plan.bytes().filter(|&b| b == b'1').count();
                    let unsent = preview.count - committed as usize - pending;
                    return Ok(format!(
                        "已导入 {committed} 张，第 {} 批待核对 {pending} 张，未提交 {unsent} 张。请核对后重新预览。{e}",
                        i + 1
                    ));
                }
            }
        }
        Ok(format!(
            "已导入 {committed} 张，跳过 {} 张",
            preview.skipped
        ))
    }
    fn issue(&self, mut input: Value) -> (Vec<(String, String)>, String) {
        let count = input["count"].as_u64().expect("已校验数量") as usize;
        let mut generated = Vec::with_capacity(count);
        for offset in (0..count).step_by(BATCH) {
            let n = (count - offset).min(BATCH);
            input["count"] = json!(n);
            let result = self.call("issue_many", input.clone()).and_then(|result| {
                let items = result["items"]
                    .as_array()
                    .filter(|rows| rows.len() == n)
                    .ok_or("发卡返回数量不符")?;
                items
                    .iter()
                    .map(|item| {
                        Ok((
                            item["id"].as_str().ok_or("卡密缺少 ID")?.to_owned(),
                            item["key"].as_str().ok_or("卡密缺少原文")?.to_owned(),
                        ))
                    })
                    .collect::<Result<Vec<_>, String>>()
            });
            match result {
                Ok(batch) => generated.extend(batch),
                Err(e) => {
                    return (
                        generated,
                        format!(
                            "已生成 {offset} 张，第 {} 批待核对 {n} 张，未提交 {} 张。请先核对卡密列表，避免重复发卡。{e}",
                            offset / BATCH + 1,
                            count - offset - n
                        ),
                    );
                }
            }
        }
        (generated, format!("已生成 {count} 张卡密"))
    }
    fn edit(&self, mut input: Value) -> (Vec<String>, String) {
        let ids = input["ids"].take();
        let mut done = Vec::new();
        let mut changed = 0;
        let ids = ids.as_array().expect("已选择卡密");
        for batch in ids.chunks(20) {
            input["ids"] = json!(batch);
            let result = self.call("edit_license", input.clone()).and_then(|r| {
                r["changed"]
                    .as_u64()
                    .filter(|n| *n <= batch.len() as u64)
                    .ok_or_else(|| "编辑结果数量无效".to_owned())
            });
            match result {
                Ok(n) => {
                    changed += n;
                    done.extend(batch.iter().map(literal));
                }
                Err(e) => {
                    let msg = format!(
                        "已处理 {} 张，变更 {changed} 张。本批待核对 {} 张，未提交 {} 张。请先核对卡密状态和到期时间。{e}",
                        done.len(),
                        batch.len(),
                        ids.len() - done.len() - batch.len()
                    );
                    return (done, msg);
                }
            }
        }
        let mut msg = format!("已处理 {} 张，变更 {changed} 张", done.len());
        if input["adjust"] == "add" && changed > 0 {
            msg.push_str("。过期卡从原到期时间续算，续期后仍可能过期，请核对到期时间。");
        }
        (done, msg)
    }
}

fn detail(row: &Value) -> Result<Value, String> {
    let mut item = json!({"key":row["key"].as_str().ok_or("导出记录缺少卡密原文")?});
    for key in [
        "hours",
        "days",
        "max_devices",
        "max_sessions",
        "unbinds",
        "note",
        "activated",
        "expires",
    ] {
        if !row[key].is_null() {
            item[key] = row[key].clone();
        }
    }
    if item["hours"].is_null() && item["days"].is_null() {
        let flag = if item["expires"].is_null() {
            "permanent"
        } else {
            "fixed"
        };
        item[flag] = json!(true);
    }
    Ok(item)
}

enum ExportScope {
    All,
    Selected(HashSet<String>),
}

impl ExportScope {
    fn new(all: bool, selected: &BTreeMap<String, String>) -> Result<Self, String> {
        if all {
            Ok(Self::All)
        } else if selected.is_empty() {
            Err("请先勾选要导出的卡密".into())
        } else {
            Ok(Self::Selected(selected.keys().cloned().collect()))
        }
    }

    fn take(&mut self, id: &str) -> bool {
        match self {
            Self::All => true,
            Self::Selected(ids) => ids.remove(id),
        }
    }
}

impl CardApi {
    fn export(&self, mut scope: ExportScope, path: PathBuf) -> Result<usize, String> {
        use std::io::{BufWriter, Write};
        let mut file = tempfile::NamedTempFile::new_in(path.parent().ok_or("请选择导出目录")?)
            .map_err(|e| e.to_string())?;
        let mut count = 0;
        let mut input = json!({});
        {
            let mut writer = BufWriter::new(&mut file);
            writer.write_all(b"[\n").map_err(|e| e.to_string())?;
            loop {
                let page = self.call("catalog", input.clone())?;
                let rows = page["items"].as_array().ok_or("卡密目录缺少记录")?;
                for row in rows {
                    let id = row["id"].as_str().ok_or("卡密目录缺少 ID")?;
                    if !scope.take(id) {
                        continue;
                    }
                    if count != 0 {
                        writer.write_all(b",\n").map_err(|e| e.to_string())?;
                    }
                    serde_json::to_writer(&mut writer, &detail(row)?).map_err(|e| e.to_string())?;
                    count += 1;
                }
                if page["after"].is_null()
                    || matches!(&scope, ExportScope::Selected(ids) if ids.is_empty())
                {
                    break;
                }
                let cursor = page["after"].as_str().ok_or("卡密目录游标无效")?;
                if input["after"].as_str().is_some_and(|old| old >= cursor) {
                    return Err("卡密目录游标未前进，请重新导出".into());
                }
                input["after"] = json!(cursor);
            }
            if let ExportScope::Selected(selected) = scope
                && !selected.is_empty()
            {
                return Err(format!(
                    "有 {} 张卡密已不存在，未导出。请刷新后重选",
                    selected.len()
                ));
            }
            writer
                .write_all(b"\n]\n")
                .and_then(|()| writer.flush())
                .map_err(|e| e.to_string())?;
        }
        file.persist_noclobber(path)
            .map_err(|e| format!("导出失败，请选择新文件名。{e}"))?;
        Ok(count)
    }
}

fn submit_directly(action: &str, input: &Value) -> bool {
    matches!(action, "preview_license" | "import_preview")
        || (action == "issue_many" && input["count"] == 1 && input["hours"].is_u64())
}

fn positive(text: &str, label: &str, max: u64) -> Result<u64, String> {
    text.trim()
        .parse::<u64>()
        .ok()
        .filter(|n| (1..=max).contains(n))
        .ok_or_else(|| format!("{label}需为 1–{max} 的整数"))
}

impl Studio {
    fn card_api(&self) -> Result<CardApi, String> {
        Ok(CardApi {
            api: self.current.as_ref().ok_or("请先连接服务器")?.api.clone(),
            id: self.app["id"].clone(),
            revision: self.app["revision"].clone(),
        })
    }
    fn card_properties(&self, group: &str, cx: &App) -> Result<Value, String> {
        let mut input = json!({});
        for (key, name, label) in [
            ("devices", "max_devices", "设备上限"),
            ("sessions", "max_sessions", "会话上限"),
            ("unbinds", "unbinds", "解绑次数"),
        ] {
            let raw = self.get(&format!("{group}_{key}"), cx);
            if !raw.trim().is_empty() {
                let value = raw
                    .trim()
                    .parse::<u64>()
                    .map_err(|_| format!("{label}请填写非负整数"))?;
                input[name] = json!(value);
            }
        }
        let note = self.get(&format!("{group}_note"), cx);
        if group == "edit" && self.cards.clear_note {
            input["note"] = json!("");
        } else if !note.is_empty() {
            input["note"] = json!(note);
        }
        Ok(input)
    }
    fn import_source(&self, cx: &App) -> Result<ImportSource, String> {
        let mut defaults = self.card_properties("import", cx)?;
        if !self.cards.import_permanent {
            defaults["hours"] = json!(positive(&self.get("import_hours", cx), "有效小时", 876000)?);
        }
        defaults["include_expired"] = json!(self.cards.include_expired);
        defaults["infer"] = json!(self.cards.infer);
        let file = self.cards.file.clone();
        let text = if file.is_none() {
            self.get("import_args", cx)
        } else {
            String::new()
        };
        Ok(ImportSource {
            file,
            text,
            defaults,
            revision: self.app["revision"].clone(),
        })
    }

    pub(super) fn start_card_edit(
        &mut self,
        target: Option<(String, String)>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.cards.target = target;
        self.cards.adjust = 0;
        self.cards.clear_note = false;
        self.confirm = None;
        self.output.clear();
        self.license_panel = Some("renew");
        for key in ["edit_devices", "edit_sessions", "edit_unbinds", "edit_note"] {
            self.set(key, String::new(), w, cx);
        }
        self.set("edit_hours", "24".to_owned(), w, cx);
        self.inputs["edit_hours"].update(cx, |t, cx| t.focus(w, cx));
        cx.notify();
    }

    fn cards_request(&self, label: &str, action: &str, cx: &App) -> Result<Request, String> {
        let (input, title) = match action {
            "issue_many" => {
                let count = positive(&self.get("count", cx), "发卡数量", 10000)?;
                let mut input = self.card_properties("issue", cx)?;
                input["count"] = json!(count);
                let key = self.get("issue_key", cx);
                if !key.is_empty() {
                    if count != 1 {
                        return Err("指定卡密时数量请填 1".into());
                    }
                    input["key"] = json!(key);
                } else {
                    input["length"] =
                        json!(positive(&self.get("issue_length", cx), "卡密长度", 64)?);
                    input["prefix"] = json!(self.get("issue_prefix", cx));
                    input["charset"] = json!(CHARSETS[self.cards.charset].0);
                }
                let duration = if self.cards.permanent {
                    "永久".into()
                } else {
                    let hours = positive(&self.get("hours", cx), "有效小时", 876000)?;
                    input["hours"] = json!(hours);
                    format!("{hours} 小时")
                };
                (input, format!("生成 {count} 张卡密，有效期为{duration}？"))
            }
            "edit_license" | "preview_license" => {
                let mut input = self.card_properties("edit", cx)?;
                let (adjust, verb) = ADJUSTMENTS[self.cards.adjust];
                if adjust == "keep" && input == json!({}) {
                    return Err("请选择要修改的卡密属性".into());
                }
                input["adjust"] = json!(adjust);
                let mut title = verb.to_owned();
                if adjust != "keep" {
                    let amount = positive(&self.get("edit_hours", cx), "调整小时", 876000)?;
                    input["amount"] = json!(amount);
                    title = format!("{verb} {amount} 小时");
                }
                let first = self
                    .cards
                    .target
                    .as_ref()
                    .map(|(id, _)| id)
                    .or_else(|| self.selected.keys().next())
                    .ok_or("请先选择卡密")?;
                let count = if self.cards.target.is_some() {
                    1
                } else {
                    self.selected.len()
                };
                if action == "preview_license" {
                    input["id"] = json!(first);
                } else if self.cards.target.is_some() {
                    input["ids"] = json!([first]);
                } else {
                    input["ids"] = json!(self.selected.keys().collect::<Vec<_>>());
                }
                let mut confirm = format!("确认编辑 {count} 张卡密，{title}？");
                if adjust == "add" {
                    confirm.push_str("过期卡从原到期时间续算。");
                }
                if matches!(adjust, "set" | "subtract")
                    || ["max_devices", "max_sessions", "unbinds"]
                        .iter()
                        .any(|k| input.get(*k).is_some())
                {
                    confirm.push_str("修改限额、缩短或重设时长会结束当前会话。");
                }
                (input, confirm)
            }
            "import_preview" => (json!({}), label.to_owned()),
            "import_cards" => {
                let preview = self.cards.preview.as_ref().ok_or("请先预览导入")?;
                if self.import_source(cx)? != preview.source {
                    return Err("导入内容或条件已变更，请重新预览".into());
                }
                if preview.count == 0 {
                    return Err("没有可导入的新卡密".into());
                }
                (
                    json!({"plan":preview.plan}),
                    format!(
                        "确认导入 {} 张、跳过 {} 张？",
                        preview.count, preview.skipped
                    ),
                )
            }
            _ => return Err("不支持的卡密操作".into()),
        };
        Ok(Request {
            label: title,
            op: format!("cards/{action}"),
            params: json!({"id":self.app["id"],"revision":self.app["revision"],"input":input}),
        })
    }

    pub(super) fn prepare_cards(
        &mut self,
        label: &str,
        action: &str,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        if !matches!(
            action,
            "issue_many" | "edit_license" | "preview_license" | "import_preview" | "import_cards"
        ) {
            return false;
        }
        self.confirm = None;
        self.output.clear();
        match self.cards_request(label, action, cx) {
            Ok(req) if submit_directly(action, &req.params["input"]) => {
                self.execute_cards(&req, w, cx);
            }
            Ok(req) => {
                self.message.clear();
                self.confirm = Some(req);
            }
            Err(e) => self.message = e,
        }
        cx.notify();
        true
    }

    pub(super) fn execute_cards(
        &mut self,
        req: &Request,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let Some(action) = req.op.strip_prefix("cards/") else {
            return false;
        };
        if let Err(e) = self.run_cards(action, req, w, cx) {
            self.message = e;
            cx.notify();
        }
        true
    }

    fn run_cards(
        &mut self,
        action: &str,
        req: &Request,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<(), String> {
        let api = self.card_api()?;
        if req.params != self.cards_request("", action, cx)?.params {
            return Err("提交内容已更改，请重新确认".into());
        }
        let input = req.params["input"].clone();
        match action {
            "import_preview" => {
                self.cards.preview = None;
                let source = self.import_source(cx)?;
                self.run_named(
                    "正在预览导入",
                    w,
                    cx,
                    move || api.preview(source),
                    |s, p, _, cx| {
                        if s.import_source(cx).is_ok_and(|v| v == p.source) {
                            s.output = json!({"count":p.count,"skipped":p.skipped,"plan":p.plan})
                                .to_string();
                            s.cards.preview = Some(p);
                        } else {
                            s.message = "导入内容已变更，请重新预览".into();
                        }
                    },
                );
            }
            "import_cards" => {
                let preview = self.cards.preview.take().ok_or("请先预览导入")?;
                self.run_named(
                    "正在分批导入卡密",
                    w,
                    cx,
                    move || api.import(preview),
                    |s, message, w, cx| {
                        s.output = message;
                        s.invalidate_management("licenses");
                        s.refresh_page("licenses", w, cx);
                    },
                );
            }
            "issue_many" => self.run_named(
                "正在生成卡密",
                w,
                cx,
                move || Ok(api.issue(input)),
                |s, (generated, message), w, cx| {
                    s.cards.generated = generated;
                    if !s.cards.generated.is_empty() {
                        s.set("issue_key", String::new(), w, cx);
                    }
                    s.output = message;
                    s.invalidate_management("licenses");
                    s.refresh_page("licenses", w, cx);
                },
            ),
            "edit_license" => self.run_named(
                "正在编辑卡密",
                w,
                cx,
                move || Ok(api.edit(input)),
                |s, (done, message), w, cx| {
                    for id in done {
                        s.selected.remove(&id);
                    }
                    s.license_panel = None;
                    s.cards.target = None;
                    s.output = message;
                    s.invalidate_management("licenses");
                    s.refresh_page("licenses", w, cx);
                },
            ),
            "preview_license" => {
                let prefix = if self.cards.target.is_none() && self.selected.len() > 1 {
                    "仅预览首张 "
                } else {
                    ""
                };
                let suffix = self
                    .cards
                    .target
                    .as_ref()
                    .map(|(_, key)| key)
                    .or_else(|| self.selected.values().next())
                    .map(|key| card_value(&json!({"key":key}), "/key"))
                    .unwrap_or_default();
                self.run_named(
                    "正在预览卡密变更",
                    w,
                    cx,
                    move || {
                        let result = api.call("preview_license", input)?;
                        // 未激活卡续期时，Lua 会省略值为 nil 的 invalidate。
                        if !result["changed"].is_boolean()
                            || result.get("invalidate").is_some_and(|v| !v.is_boolean())
                        {
                            return Err("卡密预览结果无效".into());
                        }
                        let duration = if let Some(seconds) = result["expires"].as_f64() {
                            let date = jiff::Timestamp::from_second(seconds as i64)
                                .map_err(|e| e.to_string())?;
                            format!(
                                "到期时间 {}",
                                date.to_zoned_datetime(jiff::tz::TimeZone::system())
                                    .strftime("%Y-%m-%d %H:%M:%S")
                            )
                        } else if let Some(n) = result["hours"].as_u64() {
                            format!("有效期 {n} 小时")
                        } else if let Some(n) = result["days"].as_u64() {
                            format!("有效期 {n} 天")
                        } else {
                            "永久有效".to_owned()
                        };
                        let impact = if result["changed"] == false {
                            "无变更"
                        } else if result["invalidate"] == true {
                            "将结束当前会话"
                        } else {
                            "保留当前会话"
                        };
                        Ok(format!("{prefix}{suffix} · {duration} · {impact}"))
                    },
                    |s, msg, _, _| s.output = msg,
                );
            }
            _ => return Err("不支持的卡密操作".into()),
        }
        Ok(())
    }

    fn choose_card_file(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let picker = cx.prompt_for_paths(PathPromptOptions {
            files: true,
            directories: false,
            multiple: false,
            prompt: Some("导入卡密".into()),
        });
        cx.spawn_in(w, async move |weak, cx| {
            let choice = picker
                .await
                .map_err(|e| e.to_string())
                .and_then(|v| v.map_err(|e| e.to_string()));
            if let Some(view) = weak.upgrade()
                && let Err(e) = cx.update(|_, cx| {
                    view.update(cx, |s, cx| {
                        match choice {
                            Ok(Some(paths)) => {
                                if let Some(path) = paths.into_iter().next() {
                                    s.cards.file = Some(path);
                                    s.cards.preview = None;
                                    s.confirm = None;
                                    s.output.clear();
                                    s.message.clear();
                                }
                            }
                            Ok(None) => return,
                            Err(e) => s.message = e,
                        }
                        cx.notify();
                    })
                })
            {
                eprintln!("导入窗口已关闭，{e}");
            }
        })
        .detach();
    }

    pub(super) fn export_details(&mut self, all: bool, w: &mut Window, cx: &mut Context<Self>) {
        let export = ExportScope::new(all, &self.selected)
            .and_then(|scope| self.card_api().map(|api| (scope, api)));
        let (scope, api) = match export {
            Ok(export) => export,
            Err(e) => {
                self.message = e;
                cx.notify();
                return;
            }
        };
        let picker = cx.prompt_for_new_path(&data_dir(), Some("licenses.json"));
        cx.spawn_in(w, async move |weak, cx| {
            let choice = picker
                .await
                .map_err(|e| e.to_string())
                .and_then(|v| v.map_err(|e| e.to_string()));
            if let Some(view) = weak.upgrade()
                && let Err(e) = cx.update(|w, cx| {
                    view.update(cx, |s, cx| match choice {
                        Ok(Some(path)) => s.run_named(
                            "正在导出卡密详情",
                            w,
                            cx,
                            move || api.export(scope, path),
                            |s, n, _, _| s.message = format!("已导出 {n} 张卡密及授权参数"),
                        ),
                        Ok(None) => {}
                        Err(e) => {
                            s.message = e;
                            cx.notify();
                        }
                    })
                })
            {
                eprintln!("导出窗口已关闭，{e}");
            }
        })
        .detach();
    }

    pub(super) fn card_panel(&self, kind: &str, cx: &mut Context<Self>) -> AnyElement {
        let close = Button::new("close-card-panel")
            .small()
            .ghost()
            .label("关闭")
            .on_click(cx.listener(|s, _, _, cx| {
                s.license_panel = None;
                s.confirm = None;
                s.cards.preview = None;
                s.cards.target = None;
                s.output.clear();
                cx.notify();
            }));
        let mut panel = GroupBox::new().id("card-parameters").fill().flex_shrink_0();
        match kind {
            "issue" => {
                let weak = cx.weak_entity();
                let selected = self.cards.charset;
                let charset = Button::new("issue-charset")
                    .small()
                    .label(CHARSETS[selected].1)
                    .icon(IconName::ChevronDown)
                    .accessibility_label("随机卡密字符集")
                    .dropdown_menu(move |mut menu, _, _| {
                        for (index, &(_, title)) in CHARSETS.iter().enumerate() {
                            let weak = weak.clone();
                            menu = menu.item(
                                PopupMenuItem::new(title)
                                    .checked(index == selected)
                                    .on_click(move |_, _, cx| {
                                        if let Some(view) = weak.upgrade() {
                                            view.update(cx, |s, cx| {
                                                s.cards.charset = index;
                                                cx.notify();
                                            });
                                        }
                                    }),
                            );
                        }
                        menu
                    });
                let entry = |id: &'static str, label: &'static str| {
                    field().label(label).child(
                        Input::new(&self.inputs[id])
                            .small()
                            .aria_label(label)
                            .disabled(self.busy()),
                    )
                };
                panel = panel
                    .child(
                        v_form()
                            .small()
                            .columns(4)
                            .child(entry("count", "发卡数量"))
                            .child(entry("issue_key", "指定卡密（可选）"))
                            .when(!self.cards.permanent, |form| {
                                form.child(entry("hours", "有效时长（小时）"))
                            })
                            .child(
                                field().label("有效期").child(
                                    Checkbox::new("issue-permanent")
                                        .small()
                                        .label("永久卡")
                                        .checked(self.cards.permanent)
                                        .disabled(self.busy())
                                        .on_change(cx.listener(|s, v: &bool, _, cx| {
                                            s.cards.permanent = *v;
                                            s.confirm = None;
                                            cx.notify()
                                        })),
                                ),
                            ),
                    )
                    .child(
                        v_form()
                            .small()
                            .columns(4)
                            .child(entry("issue_prefix", "随机前缀"))
                            .child(entry("issue_length", "含前缀总长度"))
                            .child(field().label("字符集").child(charset)),
                    )
                    .child(self.fields(&[
                        ("issue_devices", "设备上限"),
                        ("issue_sessions", "会话上限"),
                        ("issue_unbinds", "自助解绑次数"),
                        ("issue_note", "备注"),
                    ]))
                    .child(
                        h_flex()
                            .flex_wrap()
                            .child(self.actions(&[("issue_many", "生成")], cx))
                            .child(close)
                            .when(!self.cards.permanent, |v| {
                                v.child(Label::new("首次成功登录开始计时"))
                            })
                            .when(!self.cards.generated.is_empty() && !self.busy(), |v| {
                                v.child(Label::new(format!(
                                    "上次确认生成 {} 张",
                                    self.cards.generated.len()
                                )))
                                .child(
                                    Button::new("copy-issued")
                                        .small()
                                        .label("复制新卡密")
                                        .on_click(cx.listener(|s, _, _, cx| {
                                            let text = s
                                                .cards
                                                .generated
                                                .iter()
                                                .map(|(_, key)| key.as_str())
                                                .collect::<Vec<_>>()
                                                .join("\n");
                                            cx.write_to_clipboard(ClipboardItem::new_string(text));
                                        })),
                                )
                                .child(
                                    Button::new("export-issued")
                                        .small()
                                        .label("导出新卡密")
                                        .on_click(cx.listener(|s, _, w, cx| {
                                            s.export(s.cards.generated.clone(), w, cx);
                                        })),
                                )
                            }),
                    );
            }
            "import" => {
                let mut file = Toolbar::new("import-source").small().flex_wrap().content(
                    Button::new("pick-card-file")
                        .small()
                        .label("选择文件")
                        .disabled(self.busy())
                        .on_click(cx.listener(|s, _, w, cx| s.choose_card_file(w, cx))),
                );
                if let Some(path) = &self.cards.file {
                    file = file
                        .content(
                            Label::new(
                                path.file_name()
                                    .unwrap_or_default()
                                    .to_string_lossy()
                                    .into_owned(),
                            )
                            .truncate(),
                        )
                        .child(
                            Button::new("clear-card-file")
                                .small()
                                .ghost()
                                .label("移除文件")
                                .on_click(cx.listener(|s, _, _, cx| {
                                    s.cards.file = None;
                                    s.cards.preview = None;
                                    s.confirm = None;
                                    s.output.clear();
                                    cx.notify();
                                })),
                        );
                } else {
                    file = file.content(Label::new("TXT、CSV 或 JSON")).content(
                        h_flex()
                            .flex_1()
                            .child(self.fields(&[("import_args", "或粘贴 JSON")])),
                    );
                }
                panel =
                    panel
                        .child(file)
                        .child(Label::new(
                            "文件参数优先，重复项保留首条，不覆盖已有卡密。导入不恢复设备、历史和冻结封禁状态，迁移服务器请用备份。",
                        ))
                        .child(
                            Toolbar::new("import-policy")
                                .small()
                                .flex_wrap()
                                .when(!self.cards.import_permanent, |v| {
                                    v.content(h_flex().flex_1().child(
                                        self.fields(&[("import_hours", "默认时长（小时）")]),
                                    ))
                                })
                                .child(
                                    Checkbox::new("import-permanent")
                                        .small()
                                        .label("默认永久")
                                        .checked(self.cards.import_permanent)
                                        .on_change(cx.listener(|s, v: &bool, _, cx| {
                                            s.cards.import_permanent = *v;
                                            s.cards.preview = None;
                                            cx.notify();
                                        })),
                                )
                                .child(
                                    Checkbox::new("expired")
                                        .small()
                                        .label("包含已过期卡密")
                                        .checked(self.cards.include_expired)
                                        .on_change(cx.listener(|s, v: &bool, _, cx| {
                                            s.cards.include_expired = *v;
                                            s.cards.preview = None;
                                            cx.notify();
                                        })),
                                )
                                .child(
                                    Checkbox::new("infer")
                                        .small()
                                        .label("推算激活时间")
                                        .checked(self.cards.infer)
                                        .on_change(cx.listener(|s, v: &bool, _, cx| {
                                            s.cards.infer = *v;
                                            s.cards.preview = None;
                                            cx.notify();
                                        })),
                                ),
                        )
                        .child(self.fields(&[
                            ("import_devices", "设备上限"),
                            ("import_sessions", "会话上限"),
                            ("import_unbinds", "自助解绑次数"),
                            ("import_note", "备注"),
                        ]))
                        .child(
                            h_flex()
                                .flex_wrap()
                                .child(self.actions(&[("import_preview", "预览导入")], cx))
                                .when_some(self.cards.preview.as_ref(), |v, p| {
                                    v.child(Label::new(format!(
                                        "可导入 {} 张，跳过 {} 张",
                                        p.count, p.skipped
                                    )))
                                    .when(p.count > 0, |v| {
                                        v.child(self.actions(&[("import_cards", "导入卡密")], cx))
                                    })
                                })
                                .child(close),
                        );
            }
            "renew" => {
                let count = if self.cards.target.is_some() {
                    1
                } else {
                    self.selected.len()
                };
                let title = self.cards.target.as_ref().map_or_else(
                    || format!("已选 {count} 张"),
                    |(_, key)| format!("编辑 {}", card_value(&json!({"key":key}), "/key")),
                );
                let mut controls = h_flex().flex_wrap().child(Label::new(title));
                for (index, &(id, verb)) in ADJUSTMENTS.iter().enumerate() {
                    controls = controls.child(
                        Button::new(id)
                            .small()
                            .label(verb)
                            .selected(index == self.cards.adjust)
                            .on_click(cx.listener(move |s, _, _, cx| {
                                s.cards.adjust = index;
                                s.output.clear();
                                s.confirm = None;
                                cx.notify();
                            })),
                    );
                }
                if ADJUSTMENTS[self.cards.adjust].0 != "keep" {
                    controls = controls.child(
                        h_flex()
                            .flex_1()
                            .child(self.fields(&[("edit_hours", "调整时长（小时）")])),
                    );
                }
                panel = panel
                    .child(controls)
                    .child(Label::new("以下字段留空则保留原值。"))
                    .child(
                        h_flex()
                            .child(h_flex().flex_1().child(self.fields(&[
                                ("edit_devices", "设备上限"),
                                ("edit_sessions", "会话上限"),
                                ("edit_unbinds", "自助解绑次数"),
                            ])))
                            .when(!self.cards.clear_note, |v| {
                                v.child(
                                    h_flex()
                                        .flex_1()
                                        .child(self.fields(&[("edit_note", "备注")])),
                                )
                            })
                            .child(
                                Checkbox::new("clear-note")
                                    .small()
                                    .label("清空备注")
                                    .checked(self.cards.clear_note)
                                    .on_change(cx.listener(|s, v: &bool, _, cx| {
                                        s.cards.clear_note = *v;
                                        cx.notify();
                                    })),
                            ),
                    )
                    .child(
                        h_flex()
                            .flex_wrap()
                            .child(self.actions(
                                &[
                                    (
                                        "preview_license",
                                        if count > 1 {
                                            "预览首张"
                                        } else {
                                            "预览变更"
                                        },
                                    ),
                                    ("edit_license", "提交变更"),
                                ],
                                cx,
                            ))
                            .child(close),
                    );
            }
            _ => {}
        }
        v_flex()
            .min_h_0()
            .w_full()
            .id("card-panel-scroll")
            .overflow_y_scroll()
            .child(panel)
            .into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use super::{
        BATCH, ExportScope, ImportSource, detail, parse_text, submit_directly, validate_plan,
    };
    use serde_json::json;
    use std::collections::BTreeMap;
    fn source(text: &str) -> ImportSource {
        ImportSource {
            file: None,
            text: text.into(),
            defaults: json!({"hours":24}),
            revision: json!(1),
        }
    }

    #[test]
    fn detail_export_requires_an_explicit_scope() {
        let mut selection = BTreeMap::new();
        assert!(ExportScope::new(false, &selection).is_err());
        assert!(matches!(
            ExportScope::new(true, &selection),
            Ok(ExportScope::All)
        ));
        selection.insert("card-a".into(), "sample".into());
        let mut selected = ExportScope::new(false, &selection).expect("所选");
        assert!(!selected.take("card-b"));
        assert!(selected.take("card-a"));
        assert!(!selected.take("card-a"));
        assert!(!selected.take("card-b"));
        let mut all = ExportScope::new(true, &selection).expect("全部");
        assert!(all.take("card-a"));
        assert!(all.take("card-b"));
    }

    #[test]
    fn only_single_timed_issuance_skips_confirmation() {
        let one = json!({"count":1,"hours":24});
        assert!(submit_directly("issue_many", &one));
        assert!(!submit_directly("issue_many", &json!({"count":1})));
        assert!(!submit_directly(
            "issue_many",
            &json!({"count":2,"hours":24})
        ));
        assert!(!submit_directly("import_cards", &one));
        assert!(!submit_directly("edit_license", &one));
    }

    #[test]
    fn import_reads_typed_columns_and_escaped_csv() {
        let sample = "key,note,permanent,unbinds\r\nsample,\"有,逗号\",true,0\r\n";
        let rows = parse_text(sample, true).expect("CSV");
        assert_eq!(
            rows[0],
            json!({"key":"sample","note":"有,逗号","permanent":true,"unbinds":0})
        );
        assert_eq!(
            parse_text("id,key\nsample,'+fixture", true).expect("CSV")[0]["key"],
            "+fixture"
        );
        assert_eq!(
            parse_text("卡密\t有效天数\nsample\t3", false).expect("TXT")[0]["days"],
            3
        );
        assert_eq!(parse_text("a\n\nb\n", false).expect("TXT").len(), 2);
        assert!(parse_text("key,days\nsample,nan", true).is_err());
    }

    #[test]
    fn import_deduplicates_across_batches_and_checks_plan() {
        let mut rows: Vec<_> = (0..=BATCH)
            .map(|i| json!({"key":format!("fixture{i}")}))
            .collect();
        rows.push(rows[0].clone());
        let doc = json!({"days":2,"items":rows});
        let parsed = source(&doc.to_string()).parse(None).expect("import");
        assert_eq!(parsed.duplicates, 1);
        assert_eq!(parsed.items.len(), 101);
        assert_eq!(
            parsed
                .items
                .chunks(BATCH)
                .map(|c| c.len())
                .collect::<Vec<_>>(),
            [100, 1]
        );
        assert_eq!(parsed.options, json!({"days":2}));
        let plan = json!({"count":1,"skipped":2,"plan":"010"});
        assert_eq!(validate_plan(&plan, 3).expect("valid"), "010");
        assert!(validate_plan(&plan, 2).is_err());
        assert!(validate_plan(&json!({"count":1,"skipped":2,"plan":"011"}), 3).is_err());
    }

    #[test]
    fn detail_preserves_import_fields_without_device_or_session_records() {
        let limited = json!({"key":"sample","hours":5,"max_sessions":2,"unbinds":0,"note":"sample","sessions":2,"devices":[],"banned":true,"frozen":10});
        let fixed = json!({"key":"fixed-test","activated":10,"expires":20});
        let forever = json!({"key":"forever-test","activated":5});
        let rows = [limited, fixed, forever]
            .iter()
            .map(detail)
            .collect::<Result<Vec<_>, _>>()
            .expect("export");
        let parsed = source(&json!(rows).to_string())
            .parse(None)
            .expect("import");
        assert_eq!(
            parsed.items[0],
            json!({"key":"sample","hours":5,"max_sessions":2,"unbinds":0,"note":"sample"})
        );
        assert_eq!(parsed.items[1]["fixed"], true);
        assert_eq!(parsed.items[2]["permanent"], true);
    }
}

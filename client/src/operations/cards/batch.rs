use super::*;
const BATCH: usize = 100;
#[derive(PartialEq)]
pub(super) struct ImportSource {
    pub(super) file: Option<PathBuf>,
    pub(super) text: String,
    pub(super) defaults: Value,
    pub(super) revision: Value,
}

pub(super) struct Preview {
    pub(super) source: ImportSource,
    text: Option<String>,
    pub(super) plan: String,
    pub(super) count: usize,
    pub(super) skipped: usize,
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

pub(super) struct CardApi {
    pub(super) api: Remote,
    pub(super) id: Value,
    pub(super) revision: Value,
}
impl CardApi {
    pub(super) fn call(&self, action: &str, input: Value) -> Result<Value, String> {
        self.api.call(
            "invoke",
            json!({"id":self.id,"revision":self.revision,"action":action,"input":input}),
        )
    }
    pub(super) fn preview(&self, source: ImportSource) -> Result<Preview, String> {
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
    pub(super) fn import(&self, preview: Preview) -> Result<String, String> {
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
    pub(super) fn issue(&self, mut input: Value) -> (Vec<(String, String)>, String) {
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
    pub(super) fn edit(&self, mut input: Value) -> (Vec<String>, String) {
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

pub(super) enum ExportScope {
    All,
    Selected(HashSet<String>),
}

impl ExportScope {
    pub(super) fn new(all: bool, selected: &BTreeMap<String, String>) -> Result<Self, String> {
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
    pub(super) fn export(&self, mut scope: ExportScope, path: PathBuf) -> Result<usize, String> {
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

#[cfg(test)]
mod tests {
    use super::{BATCH, ExportScope, ImportSource, detail, parse_text, validate_plan};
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

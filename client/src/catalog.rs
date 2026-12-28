use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};

use serde::Deserialize;
use serde_json::Value;

type Groups = Vec<(String, Vec<usize>)>;

fn groups<'a>(labels: impl Iterator<Item = &'a str>) -> Groups {
    let mut groups = Groups::new();
    for (index, label) in labels.enumerate() {
        if let Some((_, items)) = groups.iter_mut().find(|(name, _)| name == label) {
            items.push(index);
        } else {
            groups.push((label.to_owned(), vec![index]));
        }
    }
    groups
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Login {
    pub brand: String,
    pub blocks: Vec<Value>,
}

// 认证前使用与普通页面相同的布局渲染器，但只允许展示与一个宿主凭据控件。
pub fn login(value: Value) -> Result<Login, String> {
    fn check(blocks: &[Value], depth: usize, count: &mut usize) -> Result<usize, String> {
        if blocks.is_empty() || depth > 4 {
            return Err("登录布局无效".into());
        }
        let mut inputs = 0;
        for block in blocks {
            *count += 1;
            if *count > 32 {
                return Err("登录组件过多".into());
            }
            let fields = block.as_object().ok_or("登录组件格式错误")?;
            let kind = block["kind"].as_str().ok_or("登录组件缺少类型")?;
            let caption = |key: &str| block[key].as_str().is_some_and(|s| !s.trim().is_empty());
            let only = |allowed: &[&str]| fields.keys().all(|k| allowed.contains(&k.as_str()));
            let valid = match kind {
                "credentials" => only(&["kind", "label"]) && caption("label"),
                "text" => only(&["kind", "text", "muted", "selectable"]) && caption("text"),
                "notice" => only(&["kind", "text", "tone"]) && caption("text"),
                "section" => {
                    only(&["kind", "title", "description", "blocks"])
                        && fields
                            .get("title")
                            .is_none_or(|v| v.as_str().is_some_and(|s| !s.trim().is_empty()))
                }
                "row" => only(&["kind", "blocks"]),
                _ => false,
            };
            if !valid {
                return Err("登录界面包含不允许的组件或字段".into());
            }
            if kind == "section" || kind == "row" {
                inputs += check(
                    block["blocks"].as_array().ok_or("缺少登录子项")?,
                    depth + 1,
                    count,
                )?;
            } else if kind == "credentials" {
                inputs += 1;
            }
        }
        Ok(inputs)
    }
    let page: Login = serde_json::from_value(value).map_err(|_| "登录描述格式无效")?;
    if page.brand.trim().is_empty()
        || page.brand.len() > 96
        || page.brand.chars().any(char::is_control)
        || check(&page.blocks, 1, &mut 0)? != 1
    {
        return Err("登录页面必须有名称和唯一的凭据控件".into());
    }
    Ok(page)
}

#[derive(Default)]
pub struct Catalog {
    pub version: String,
    pub home: String,
    pub pages: Vec<Page>,
    pub groups: Groups,
}

pub struct Page {
    pub id: String,
    pub label: String,
    pub group: String,
    pub icon: Option<String>,
    pub description: Option<String>,
    pub blocks: Arc<[Value]>,
    pub path: String,
}

impl Catalog {
    pub fn page(&self, id: &str) -> Option<&Page> {
        self.pages.iter().find(|page| page.id == id)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RuntimeConfig {
    home: String,
    navigation: Vec<Navigation>,
    bindings: HashMap<String, Vec<Value>>,
    delta: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Navigation {
    id: String,
    label: String,
    group: String,
    icon: Option<String>,
    description: Option<String>,
    path: String,
}

fn valid_path(name: &str) -> bool {
    !name.contains(['\\', ':', '\0'])
        && name
            .split('/')
            .all(|s| !s.is_empty() && !s.starts_with('.'))
}

fn valid_name(name: &str) -> bool {
    let mut chars = name.chars();
    chars
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

fn valid_icon(name: &str) -> bool {
    let mut chars = name.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphabetic())
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '-')
}

pub(crate) fn check_binding(value: &str) -> bool {
    let Some(body) = value.strip_prefix('$') else {
        return true;
    };
    !body.is_empty()
        && body.chars().next().is_some_and(|c| c.is_ascii_alphabetic())
        && !body.ends_with('.')
        && !body.contains("..")
        && body.split('.').all(|part| {
            !part.is_empty()
                && part
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        })
}

fn check_template(value: &Value, depth: usize) -> Result<(), String> {
    if depth > 6 {
        return Err("参数嵌套过深".into());
    }
    match value {
        Value::String(text) => {
            if check_binding(text) {
                Ok(())
            } else {
                Err(format!("绑定表达式无效：{text}"))
            }
        }
        Value::Object(map) => map.values().try_for_each(|v| check_template(v, depth + 1)),
        Value::Array(items) => items.iter().try_for_each(|v| check_template(v, depth + 1)),
        Value::Null | Value::Bool(_) | Value::Number(_) => Ok(()),
    }
}

fn check_request(request: &Value, label: &str) -> Result<(), String> {
    let object = request.as_object().ok_or(format!("{label}缺少请求"))?;
    if object
        .keys()
        .any(|k| !matches!(k.as_str(), "op" | "action" | "input"))
    {
        return Err(format!("{label}请求包含未知字段"));
    }
    if !object
        .get("op")
        .and_then(Value::as_str)
        .is_some_and(valid_name)
    {
        return Err(format!("{label}缺少有效操作"));
    }
    if let Some(action) = object.get("action") {
        let action = action.as_str().ok_or(format!("{label}操作名无效"))?;
        if !valid_name(action) && !(action.starts_with('$') && check_binding(action)) {
            return Err(format!("{label}操作名无效"));
        }
    }
    match object.get("input") {
        None => Ok(()),
        Some(Value::String(text)) if text.starts_with('$') && check_binding(text) => Ok(()),
        Some(Value::Object(map)) => map.values().try_for_each(|v| check_template(v, 0)),
        _ => Err(format!("{label}参数应为对象或绑定表达式")),
    }
}

fn check_options(options: &Value, label: &str) -> Result<(), String> {
    let options = options
        .as_array()
        .filter(|options| !options.is_empty())
        .ok_or(format!("{label}选项无效"))?;
    for pair in options {
        if !pair
            .as_array()
            .is_some_and(|pair| pair.len() == 2 && pair[0].is_string() && pair[1].is_string())
        {
            return Err(format!("{label}选项无效"));
        }
    }
    Ok(())
}

fn check_fields(fields: &Value, label: &str) -> Result<(), String> {
    let fields = fields
        .as_array()
        .filter(|fields| !fields.is_empty())
        .ok_or(format!("{label}缺少字段"))?;
    let mut names = HashSet::new();
    for field in fields {
        let object = field.as_object().ok_or(format!("{label}字段格式无效"))?;
        if object.keys().any(|k| {
            !matches!(
                k.as_str(),
                "name"
                    | "label"
                    | "type"
                    | "default"
                    | "placeholder"
                    | "help"
                    | "options"
                    | "required"
                    | "wide"
                    | "readonly"
                    | "keep_empty"
            )
        }) {
            return Err(format!("{label}字段包含未知字段"));
        }
        let name = object
            .get("name")
            .and_then(Value::as_str)
            .filter(|name| valid_name(name))
            .ok_or(format!("{label}字段名称无效"))?;
        if !names.insert(name.to_owned()) {
            return Err(format!("{label}字段重复 {name}"));
        }
        if !object
            .get("label")
            .and_then(Value::as_str)
            .is_some_and(|label| !label.trim().is_empty())
        {
            return Err(format!("{label}字段缺少标签"));
        }
        let kind = object.get("type").and_then(Value::as_str).unwrap_or("text");
        if !matches!(
            kind,
            "text" | "number" | "textarea" | "toggle" | "select" | "password" | "json" | "file"
        ) {
            return Err(format!("{label}字段类型无效"));
        }
        if let Some(default) = object.get("default")
            && !(default.is_string() || default.is_number() || default.is_boolean())
        {
            return Err(format!("{label}字段初值类型无效"));
        }
        if let Some(options) = object.get("options") {
            if kind != "select" {
                return Err(format!("{label}只有下拉字段可以设置选项"));
            }
            check_options(options, &format!("{label}字段"))?;
        }
    }
    Ok(())
}

fn check_command(command: &Value, label: &str) -> Result<(), String> {
    let object = command.as_object().ok_or(format!("{label}格式无效"))?;
    if object.keys().any(|k| {
        !matches!(
            k.as_str(),
            "label"
                | "id"
                | "tone"
                | "icon"
                | "confirm"
                | "form"
                | "load"
                | "preflight"
                | "request"
                | "result"
                | "success"
                | "chunk"
                | "requires_selection"
        )
    }) {
        return Err(format!("{label}包含未知字段"));
    }
    if !object
        .get("label")
        .and_then(Value::as_str)
        .is_some_and(|label| !label.trim().is_empty())
    {
        return Err(format!("{label}缺少按钮名称"));
    }
    if let Some(id) = object.get("id")
        && !id.as_str().is_some_and(|id| {
            !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        })
    {
        return Err(format!("{label} ID 无效"));
    }
    if let Some(tone) = object.get("tone")
        && !matches!(tone.as_str(), Some("default" | "primary" | "danger"))
    {
        return Err(format!("{label}样式无效"));
    }
    if let Some(load) = object.get("load") {
        check_request(load, &format!("{label}加载"))?;
    }
    if let Some(preflight) = object.get("preflight") {
        if object.get("form").is_none() {
            return Err(format!("{label}预检需要表单"));
        }
        check_request(preflight, &format!("{label}预检"))?;
    }
    if let Some(form) = object.get("form") {
        let form = form.as_object().ok_or(format!("{label}表单格式无效"))?;
        if form
            .keys()
            .any(|k| !matches!(k.as_str(), "title" | "description" | "fields"))
        {
            return Err(format!("{label}表单包含未知字段"));
        }
        check_fields(
            form.get("fields").ok_or(format!("{label}表单缺少字段"))?,
            label,
        )?;
    }
    if let Some(result) = object.get("result")
        && !matches!(result.as_str(), Some("sheet" | "toast" | "none"))
    {
        return Err(format!("{label}结果方式无效"));
    }
    if let Some(chunk) = object.get("chunk")
        && !chunk.as_u64().is_some_and(|n| (1..=100).contains(&n))
    {
        return Err(format!("{label}分批数量无效"));
    }
    check_request(
        object.get("request").ok_or(format!("{label}缺少请求"))?,
        label,
    )
}

fn check_column(column: &Value, label: &str) -> Result<(), String> {
    let object = column.as_object().ok_or(format!("{label}列格式无效"))?;
    if object.keys().any(|k| {
        !matches!(
            k.as_str(),
            "label" | "path" | "format" | "values" | "span" | "of" | "sep"
        )
    }) {
        return Err(format!("{label}列包含未知字段"));
    }
    if !object
        .get("label")
        .and_then(Value::as_str)
        .is_some_and(|label| !label.trim().is_empty())
    {
        return Err(format!("{label}列缺少名称"));
    }
    let path = object
        .get("path")
        .and_then(Value::as_str)
        .ok_or(format!("{label}列路径无效"))?;
    if !path.is_empty() && !pointer_valid(path) {
        return Err(format!("{label}列路径无效"));
    }
    let format = object
        .get("format")
        .and_then(Value::as_str)
        .unwrap_or("text");
    if !matches!(
        format,
        "text" | "code" | "time" | "date" | "bool" | "tag" | "secret" | "logtime" | "list"
    ) {
        return Err(format!("{label}列格式无效"));
    }
    if format == "list"
        && object
            .get("of")
            .and_then(Value::as_array)
            .is_none_or(Vec::is_empty)
    {
        return Err(format!("{label}列表列缺少子路径"));
    }
    if let Some(values) = object.get("values") {
        let values = values.as_object().ok_or(format!("{label}列取值映射无效"))?;
        for value in values.values() {
            let valid = value.as_str().is_some_and(|s| !s.trim().is_empty())
                || value.as_array().is_some_and(|pair| {
                    pair.len() == 2
                        && pair[0].as_str().is_some_and(|s| !s.trim().is_empty())
                        && matches!(
                            pair[1].as_str(),
                            Some("default" | "info" | "success" | "warning" | "danger")
                        )
                });
            if !valid {
                return Err(format!("{label}列取值映射无效"));
            }
        }
    }
    Ok(())
}

fn check_info_fields(fields: &Value, label: &str) -> Result<(), String> {
    let fields = fields
        .as_array()
        .filter(|fields| !fields.is_empty())
        .ok_or(format!("{label}缺少字段"))?;
    for pair in fields {
        let pair = pair.as_array().ok_or(format!("{label}字段格式无效"))?;
        if !(2..=4).contains(&pair.len()) || !pair[0].is_string() || !pair[1].is_string() {
            return Err(format!("{label}字段格式无效"));
        }
    }
    Ok(())
}

fn pointer_valid(path: &str) -> bool {
    path == "/"
        || (path.starts_with('/')
            && !path.contains("//")
            && path[1..].split('/').all(|s| {
                !s.is_empty()
                    && s.chars()
                        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
            }))
}

struct Validate {
    tables: HashSet<String>,
    count: usize,
}

fn validate_blocks(
    blocks: &[Value],
    ids: &HashSet<&str>,
    state: &mut Validate,
    depth: usize,
) -> Result<(), String> {
    if blocks.is_empty() {
        return Err("页面缺少组件".into());
    }
    if depth > 8 {
        return Err("页面组件嵌套过深".into());
    }
    for block in blocks {
        state.count += 1;
        if state.count > 512 {
            return Err("页面组件过多".into());
        }
        let kind = block["kind"].as_str().ok_or("缺少组件类型")?;
        match kind {
            "section" | "row" => {
                validate_blocks(
                    block["blocks"].as_array().ok_or("缺少子组件")?,
                    ids,
                    state,
                    depth + 1,
                )?;
            }
            "split" => {
                validate_blocks(
                    block["main"].as_array().ok_or("分栏缺少主栏组件")?,
                    ids,
                    state,
                    depth + 1,
                )?;
                validate_blocks(
                    block["side"].as_array().ok_or("分栏缺少侧栏组件")?,
                    ids,
                    state,
                    depth + 1,
                )?;
            }
            "text" | "notice" => {
                if !block["text"].as_str().is_some_and(|s| !s.trim().is_empty()) {
                    return Err("文本组件缺少内容".into());
                }
            }
            "link" => {
                if !block["label"]
                    .as_str()
                    .is_some_and(|s| !s.trim().is_empty())
                {
                    return Err("链接缺少名称".into());
                }
                if !block["page"].as_str().is_some_and(|s| ids.contains(s)) {
                    return Err("链接指向的页面不存在".into());
                }
            }
            "image" => {
                if !block["path"]
                    .as_str()
                    .is_some_and(|s| s.starts_with("resources/") && valid_path(s))
                {
                    return Err("图片应位于当前项目的 resources 目录".into());
                }
            }
            "filter" => {
                if !block["name"].as_str().is_some_and(valid_name) {
                    return Err("筛选名称无效".into());
                }
                if !block["label"]
                    .as_str()
                    .is_some_and(|s| !s.trim().is_empty())
                {
                    return Err("筛选缺少标签".into());
                }
                let kind = block["type"].as_str().unwrap_or("text");
                if !matches!(kind, "text" | "select") {
                    return Err("筛选类型无效".into());
                }
                if kind == "select" {
                    check_options(&block["options"], "筛选")?;
                } else if block.get("options").is_some() {
                    return Err("文本筛选不需要选项".into());
                }
            }
            "metrics" | "description" => {
                check_request(&block["data"], "数据块")?;
                check_info_fields(&block["fields"], "数据块")?;
            }
            "chart" => {
                check_request(&block["data"], "图表")?;
                if block["series"].as_array().is_none_or(Vec::is_empty) {
                    return Err("图表缺少数据系列".into());
                }
                for pair in block["series"].as_array().into_iter().flatten() {
                    let pair = pair.as_array().filter(|pair| pair.len() == 2);
                    if !pair.is_some_and(|pair| {
                        pair[0].as_str().is_some_and(pointer_valid)
                            && pair[1].as_str().is_some_and(|s| !s.trim().is_empty())
                    }) {
                        return Err("图表数据系列无效".into());
                    }
                }
            }
            "code" => {
                check_request(&block["data"], "代码块")?;
                if !block["path"].as_str().is_some_and(pointer_valid) {
                    return Err("代码块路径无效".into());
                }
            }
            "table" => {
                let id = block["id"].as_str().ok_or("列表缺少 ID")?;
                if !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
                    || !state.tables.insert(id.to_owned())
                {
                    return Err("列表 ID 无效或重复".into());
                }
                check_request(&block["data"], "列表")?;
                let columns = block["columns"]
                    .as_array()
                    .filter(|columns| !columns.is_empty())
                    .ok_or("列表缺少列")?;
                columns
                    .iter()
                    .try_for_each(|column| check_column(column, "列表"))?;
                if let Some(filters) = block.get("filters") {
                    let filters = filters.as_array().ok_or("列表筛选格式无效")?;
                    for filter in filters {
                        let object = filter.as_object().ok_or("列表筛选格式无效")?;
                        if object.keys().any(|k| {
                            !matches!(k.as_str(), "name" | "label" | "options" | "default")
                        }) {
                            return Err("列表筛选包含未知字段".into());
                        }
                        if !object
                            .get("name")
                            .and_then(Value::as_str)
                            .is_some_and(valid_name)
                        {
                            return Err("列表筛选名称无效".into());
                        }
                        if !object
                            .get("label")
                            .and_then(Value::as_str)
                            .is_some_and(|s| !s.trim().is_empty())
                        {
                            return Err("列表筛选缺少标签".into());
                        }
                        check_options(
                            object.get("options").ok_or("列表筛选选项无效")?,
                            "列表筛选",
                        )?;
                        if let Some(default) = object.get("default")
                            && !default.is_string()
                        {
                            return Err("列表筛选初值应为字符串".into());
                        }
                    }
                }
                if let Some(rows) = block["rows"].as_str()
                    && !rows.is_empty()
                    && !pointer_valid(rows)
                {
                    return Err("列表行路径无效".into());
                }
                if let Some(actions) = block["actions"].as_array() {
                    actions
                        .iter()
                        .try_for_each(|cmd| check_command(cmd, "列表操作"))?;
                }
                if let Some(actions) = block["row_actions"].as_array() {
                    actions
                        .iter()
                        .try_for_each(|cmd| check_command(cmd, "行操作"))?;
                }
                if let Some(open) = block.get("row_open")
                    && !open.is_null()
                {
                    check_command(open, "行主操作")?;
                }
                if let Some(detail) = block.get("row_detail")
                    && !detail.is_null()
                {
                    check_info_fields(&detail["fields"], "行详情")?;
                }
                if let Some(exports) = block["exports"].as_array() {
                    for export in exports {
                        let object = export.as_object().ok_or("导出格式无效")?;
                        if !object
                            .get("name")
                            .and_then(Value::as_str)
                            .is_some_and(|name| valid_path(name) && !name.ends_with('/'))
                        {
                            return Err("导出文件名无效".into());
                        }
                        for column in object
                            .get("columns")
                            .and_then(Value::as_array)
                            .ok_or("导出缺少列")?
                        {
                            check_column(column, "导出")?;
                        }
                    }
                }
            }
            "list" => {
                let id = block["id"].as_str().ok_or("列表缺少 ID")?;
                if !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
                    || !state.tables.insert(id.to_owned())
                {
                    return Err("列表 ID 无效或重复".into());
                }
                check_request(&block["data"], "列表")?;
                if !block["title"].as_str().is_some_and(pointer_valid) {
                    return Err("条目列表缺少标题路径".into());
                }
                for key in ["rows", "id_path", "subtitle"] {
                    if let Some(path) = block.get(key).and_then(Value::as_str)
                        && !(key == "rows" && path.is_empty())
                        && !pointer_valid(path)
                    {
                        return Err("列表路径无效".into());
                    }
                }
                if let Some(status) = block.get("status").filter(|value| value.is_object()) {
                    check_column(status, "列表状态")?;
                }
                if let Some(actions) = block["row_actions"].as_array() {
                    actions
                        .iter()
                        .try_for_each(|cmd| check_command(cmd, "行操作"))?;
                }
                if let Some(open) = block.get("row_open")
                    && !open.is_null()
                {
                    check_command(open, "行主操作")?;
                }
            }
            "menu" => {
                let items = block["items"]
                    .as_array()
                    .filter(|items| !items.is_empty())
                    .ok_or("操作菜单缺少操作")?;
                items
                    .iter()
                    .try_for_each(|command| check_command(command, "菜单操作"))?;
            }
            "button" => {
                let mut command = block.as_object().ok_or("按钮格式无效")?.clone();
                command.remove("kind");
                check_command(&Value::Object(command), "按钮")?;
            }
            "form" => {
                check_fields(&block["fields"], "表单")?;
                let submit = block["submit"].as_object().ok_or("表单缺少提交按钮")?;
                if submit.get("form").is_some() || submit.get("load").is_some() {
                    return Err("表单提交按钮不支持嵌套表单或加载".into());
                }
                check_command(&block["submit"], "表单提交")?;
            }
            "explorer" | "preferences" | "server_note" => {}
            _ => {
                return Err(format!(
                    "页面使用了已停用的旧版组件 {kind}，请参考最新模板升级 ui 页面"
                ));
            }
        }
    }
    Ok(())
}

impl Catalog {
    fn new(home: String, pages: Vec<Page>) -> Self {
        let groups = groups(pages.iter().map(|p| p.group.as_str()));
        Self {
            version: String::new(),
            home,
            pages,
            groups,
        }
    }

    pub fn maintenance(data: Value) -> Result<Self, String> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Descriptor {
            id: String,
            label: String,
            group: String,
            blocks: Vec<Value>,
        }
        let page: Descriptor = serde_json::from_value(data).map_err(|_| "维护页面格式无效")?;
        if page.id != "resources"
            || page.label.trim().is_empty()
            || page.group.trim().is_empty()
            || page.blocks != [serde_json::json!({"kind":"explorer"})]
        {
            return Err("维护页面与工作区不符".into());
        }
        Ok(Self::new(
            page.id.clone(),
            vec![Page {
                id: page.id,
                label: page.label,
                group: page.group,
                icon: None,
                description: None,
                path: String::new(),
                blocks: page.blocks.into(),
            }],
        ))
    }

    // 服务端已将界面源文件校验并投影成导航和原生组件绑定。仅保留渲染需要的配置。
    pub fn runtime(
        data: Value,
        entries: &[String],
        known: Option<&Self>,
        version: String,
    ) -> Result<Self, String> {
        let RuntimeConfig {
            home,
            navigation,
            mut bindings,
            delta,
        } = serde_json::from_value(data)
            .map_err(|e| format!("工作台配置格式无效，请检查服务端版本。{e}"))?;
        if delta && known.is_none() {
            return Err("缺少增量配置的基线，请重新连接".into());
        }
        let mut pages = Vec::with_capacity(navigation.len());
        for Navigation {
            id,
            label,
            group,
            icon,
            description,
            path,
        } in navigation
        {
            if !path.starts_with("ui/")
                || !path.ends_with(".json")
                || !valid_path(&path)
                || entries.binary_search(&path).is_err()
            {
                return Err("工作台配置关联的资源路径无效".into());
            }
            if id.is_empty()
                || !id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
                || label.trim().is_empty()
                || group.trim().is_empty()
            {
                return Err(format!("{path} 页面标识、名称或分组无效"));
            }
            if icon.as_deref().is_some_and(|name| !valid_icon(name)) {
                return Err(format!("{path} 页面图标无效"));
            }
            if description
                .as_deref()
                .is_some_and(|text| text.trim().is_empty() || text.chars().count() > 300)
            {
                return Err(format!("{path} 页面说明无效"));
            }
            let blocks = match bindings.remove(&id) {
                Some(items) => Arc::from(items),
                None if delta => known
                    .and_then(|old| old.pages.iter().find(|p| p.id == id && p.path == path))
                    .ok_or("差量配置与当前页面不匹配")?
                    .blocks
                    .clone(),
                None => return Err(format!("缺少 {id} 的组件绑定")),
            };
            pages.push(Page {
                id,
                label,
                group,
                path,
                icon,
                description,
                blocks,
            });
        }
        let ids: HashSet<_> = pages.iter().map(|p| p.id.as_str()).collect();
        if !bindings.is_empty() || ids.len() != pages.len() || !ids.contains(home.as_str()) {
            return Err("工作台配置包含未知绑定、重复标识或无效首页".into());
        }
        for page in &pages {
            let mut state = Validate {
                tables: HashSet::new(),
                count: 0,
            };
            validate_blocks(&page.blocks, &ids, &mut state, 1)
                .map_err(|e| format!("{}：{e}", page.path))?;
        }
        let mut catalog = Self::new(home, pages);
        catalog.version = version;
        Ok(catalog)
    }
}

#[derive(Deserialize, PartialEq, Eq)]
pub struct Command {
    pub id: String,
    pub title: String,
    pub keys: String,
    pub menu: String,
}

#[derive(Default, PartialEq, Eq)]
pub struct Commands {
    pub brand: String,
    pub items: Vec<Command>,
    pub menus: Groups,
}

pub fn commands(data: Value) -> Result<Commands, String> {
    let commands: Vec<Command> =
        serde_json::from_value(data).map_err(|e| format!("主工作台命令格式不正确，{e}"))?;
    if commands.is_empty() {
        return Err("主工作台缺少命令".into());
    }
    let mut ids = HashSet::new();
    let mut bindings = HashSet::new();
    for c in &commands {
        if c.menu.trim().is_empty()
            || c.title.trim().is_empty()
            || c.id.is_empty()
            || !ids.insert(&c.id)
            || (!c.keys.is_empty() && !bindings.insert(c.keys.to_ascii_lowercase()))
        {
            return Err(format!("服务端命令无效或快捷键重复：{}", c.id));
        }
    }
    let menus = groups(commands.iter().map(|c| c.menu.as_str()));
    Ok(Commands {
        brand: String::new(),
        items: commands,
        menus,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn server_config() -> Value {
        serde_json::json!({
            "home":"center","delta":false,
            "navigation":[{"id":"center","label":"软件中心","group":"工作台","path":"ui/App.json"}],
            "bindings":{"center":[{"kind":"table","id":"software","data":{"op":"list"},"rows":"/apps","columns":[{"label":"名称","path":"/name"}]}]}
        })
    }

    #[test]
    fn server_workbench_and_commands() -> Result<(), String> {
        let entries = ["ui/App.json".to_owned()];
        let app = Catalog::runtime(server_config(), &entries, None, "v1".into())?;
        assert_eq!(app.home, "center");
        assert_eq!(app.pages[0].blocks[0]["kind"], "table");
        let cmd = serde_json::json!({"menu":"文件","title":"刷新","id":"refresh","keys":"ctrl-r"});
        assert_eq!(commands(serde_json::json!([cmd]))?.items[0].keys, "ctrl-r");
        assert!(commands(serde_json::json!([cmd, cmd])).is_err());
        assert!(commands(serde_json::json!([])).is_err());
        assert!(commands(serde_json::json!("return {}")).is_err());
        Ok(())
    }

    #[test]
    fn login_only_accepts_one_host_credential() {
        let component = serde_json::json!({"kind":"credentials","label":"连接"});
        let page = |blocks: Value| serde_json::json!({"brand":"TraaAuth","blocks":blocks});
        assert!(
            login(page(serde_json::json!([
                {"kind":"section","title":"连接","blocks":[component]}
            ])))
            .is_ok()
        );
        for bad in [
            serde_json::json!([]),
            serde_json::json!([component, component]),
            serde_json::json!([{"kind":"credentials","label":"连接","url":"other"}]),
            serde_json::json!([component,{"kind":"form"}]),
            serde_json::json!([component,{"kind":"image","path":"some"}]),
            serde_json::json!([{"kind":"section","title":"f","blocks":[component,{"kind":"table","id":"x"}]}]),
        ] {
            assert!(login(page(bad)).is_err());
        }
    }

    #[test]
    fn legacy_page_kinds_are_rejected_with_upgrade_hint() {
        let entries = ["ui/App.json".to_owned()];
        let mut config = server_config();
        config["bindings"]["center"] = serde_json::json!([{"kind":"licenses"}]);
        let error = Catalog::runtime(config, &entries, None, "1".into())
            .err()
            .expect("旧组件");
        assert!(
            error.contains("已停用") && error.contains("升级"),
            "{error}"
        );
    }

    #[test]
    fn interleaved_groups_keep_first_seen_order() {
        assert_eq!(
            groups(["B", "A", "B"].into_iter()),
            [("B".into(), vec![0, 2]), ("A".into(), vec![1])]
        );
    }

    #[test]
    fn runtime_requires_a_named_group_and_rejects_page_source() {
        let entries = ["ui/App.json".to_owned()];
        let mut config = server_config();
        config["navigation"][0]["group"] = " ".into();
        assert!(Catalog::runtime(config, &entries, None, "1".into()).is_err());
        let mut config = server_config();
        config["contents"] = serde_json::json!({"ui/App.json":"{}"});
        assert!(Catalog::runtime(config, &entries, None, "1".into()).is_err());
    }

    #[test]
    fn page_icon_and_description_are_validated_and_kept() -> Result<(), String> {
        let entries = ["ui/App.json".to_owned()];
        let mut config = server_config();
        config["navigation"][0]["icon"] = "gallery-vertical-end".into();
        config["navigation"][0]["description"] = "生成和管理卡密".into();
        let app = Catalog::runtime(config, &entries, None, "1".into())?;
        assert_eq!(app.pages[0].icon.as_deref(), Some("gallery-vertical-end"));
        assert_eq!(app.pages[0].description.as_deref(), Some("生成和管理卡密"));
        for (key, value) in [
            ("icon", serde_json::json!("")),
            ("icon", serde_json::json!("1bad")),
            ("icon", serde_json::json!("bad_icon")),
            ("description", serde_json::json!("  ")),
            ("description", serde_json::json!("长".repeat(301))),
        ] {
            let mut bad = server_config();
            bad["navigation"][0][key] = value;
            assert!(
                Catalog::runtime(bad, &entries, None, "1".into()).is_err(),
                "{key}"
            );
        }
        Ok(())
    }

    #[test]
    fn software_delta_keeps_only_current_bindings() -> Result<(), String> {
        let entries = ["ui/App.json".to_owned(), "ui/List.json".to_owned()];
        let mut config = serde_json::json!({
            "home":"cards","delta":false,
            "navigation":[{"id":"cards","label":"卡密","group":"运营","path":entries[1]}],
            "bindings":{"cards":[{"kind":"table","id":"licenses","data":{"op":"invoke","action":"licenses","input":{"after":"$cursor"}},"columns":[{"label":"卡密","path":"/key","format":"secret"}]}]}
        });
        let old = Catalog::runtime(config.clone(), &entries, None, "1".into())?;
        config["delta"] = true.into();
        config["bindings"] = serde_json::json!({});
        let updated = Catalog::runtime(config.clone(), &entries, Some(&old), "2".into())?;
        assert!(Arc::ptr_eq(&old.pages[0].blocks, &updated.pages[0].blocks));
        config["navigation"][0]["path"] = entries[0].clone().into();
        assert!(Catalog::runtime(config, &entries, Some(&old), "2".into()).is_err());
        Ok(())
    }

    #[test]
    fn invalid_configuration_cannot_reference_another_scope() {
        let mut config = server_config();
        config["navigation"][0]["path"] = "ui/../App.json".into();
        let entries = ["ui/../App.json".to_owned()];
        assert!(Catalog::runtime(config, &entries, None, "1".into()).is_err());
    }

    #[test]
    fn root_pointer_and_empty_rows_are_accepted() -> Result<(), String> {
        let entries = ["ui/App.json".to_owned()];
        let home = |blocks: Value| {
            let mut config = server_config();
            config["bindings"]["center"] = blocks;
            config
        };
        for rows in ["", "/"] {
            let table = serde_json::json!({
                "kind":"table","id":"values","data":{"op":"list"},"rows":rows,
                "columns":[{"label":"值","path":"/"}],
                "filters":[{"name":"status","label":"状态","options":[["","全部"],["on","开启"]],"default":""}]
            });
            let list = serde_json::json!({
                "kind":"list","id":"items","data":{"op":"list"},"rows":rows,
                "id_path":"/","title":"/","subtitle":"/",
                "status":{"label":"状态","path":"/","format":"tag"}
            });
            let chart =
                serde_json::json!({"kind":"chart","data":{"op":"list"},"series":[["/","数量"]]});
            let code = serde_json::json!({"kind":"code","data":{"op":"list"},"path":"/"});
            Catalog::runtime(
                home(serde_json::json!([table, list, chart, code])),
                &entries,
                None,
                "1".into(),
            )?;
        }
        let bad = serde_json::json!({
            "kind":"table","id":"values","data":{"op":"list"},"rows":"values",
            "columns":[{"label":"值","path":"values"}]
        });
        assert!(
            Catalog::runtime(home(serde_json::json!([bad])), &entries, None, "1".into()).is_err()
        );
        Ok(())
    }

    #[test]
    fn filter_options_require_name_label_pairs() -> Result<(), String> {
        let entries = ["ui/App.json".to_owned()];
        let home = |blocks: Value| {
            let mut config = server_config();
            config["bindings"]["center"] = blocks;
            config
        };
        let filter = |options: Value| serde_json::json!({"kind":"filter","name":"status","label":"状态","type":"select","options":options});
        let table = |options: Value| {
            serde_json::json!({
                "kind":"table","id":"items","data":{"op":"list"},
                "columns":[{"label":"名称","path":"/name"}],
                "filters":[{"name":"status","label":"状态","options":options}]
            })
        };
        let good = serde_json::json!([["", "全部"], ["on", "开启"]]);
        Catalog::runtime(
            home(serde_json::json!([filter(good.clone()), table(good)])),
            &entries,
            None,
            "1".into(),
        )?;
        for bad in [
            serde_json::json!([["on"]]),
            serde_json::json!([["on", "开启", "多余"]]),
            serde_json::json!([["on", 1]]),
            serde_json::json!([]),
            serde_json::json!("on"),
        ] {
            assert!(
                Catalog::runtime(
                    home(serde_json::json!([filter(bad.clone())])),
                    &entries,
                    None,
                    "1".into()
                )
                .is_err()
            );
            assert!(
                Catalog::runtime(
                    home(serde_json::json!([table(bad)])),
                    &entries,
                    None,
                    "1".into()
                )
                .is_err()
            );
        }
        for bad in [
            serde_json::json!({"kind":"filter","name":"q","label":"查询","type":"select"}),
            serde_json::json!({"kind":"filter","name":"q","label":"查询","type":"radio","options":[["a","b"]]}),
            serde_json::json!({"kind":"filter","name":"q","label":"查询","type":"text","options":[["a","b"]]}),
        ] {
            assert!(
                Catalog::runtime(home(serde_json::json!([bad])), &entries, None, "1".into())
                    .is_err()
            );
        }
        Ok(())
    }

    #[test]
    fn item_list_menu_and_split_validate() -> Result<(), String> {
        let entries = ["ui/App.json".to_owned()];
        let home = |blocks: Value| {
            let mut config = server_config();
            config["bindings"]["center"] = blocks;
            config
        };
        let list = || {
            serde_json::json!({
                "kind":"list","id":"apps","data":{"op":"list"},"rows":"/apps","id_path":"/id",
                "icon":"frame","title":"/name","subtitle":"/id",
                "status":{"label":"状态","path":"/enabled","format":"tag","values":{"true":["已启用","success"]}},
                "search":{"name":"q","placeholder":"搜索","mode":"local"},
                "row_open":{"label":"进入","request":{"op":"open_software","input":{"id":"$row.id"}}},
                "row_actions":[{"label":"复制","request":{"op":"copy","input":{"text":"$row.id"}}}]
            })
        };
        let menu = || {
            serde_json::json!({"kind":"menu","items":[
                {"label":"新建","icon":"plus","tone":"primary","form":{"fields":[{"name":"name","label":"名称"}]},
                 "request":{"op":"create","input":{"name":"$form.name"}}},
                {"label":"打开","icon":"network","request":{"op":"navigate","input":{"page":"center"}}}
            ]})
        };
        let split = |main: Value, side: Value| serde_json::json!({"kind":"split","main":[main],"side":[side]});
        Catalog::runtime(
            home(serde_json::json!([split(list(), menu())])),
            &entries,
            None,
            "1".into(),
        )?;
        let mut missing_title = list();
        missing_title.as_object_mut().expect("对象").remove("title");
        let mut bad_status = list();
        bad_status["status"]["format"] = "unknown".into();
        for bad in [
            serde_json::json!({"kind":"split","main":[list()]}),
            split(list(), serde_json::json!([])),
            split(missing_title, menu()),
            split(bad_status, menu()),
            split(list(), serde_json::json!({"kind":"menu","items":[]})),
        ] {
            assert!(
                Catalog::runtime(home(serde_json::json!([bad])), &entries, None, "1".into())
                    .is_err()
            );
        }
        Ok(())
    }

    #[test]
    fn invalid_command_and_binding_are_rejected() -> Result<(), String> {
        let entries = ["ui/App.json".to_owned()];
        let mut config = server_config();
        config["bindings"]["center"][0]["actions"] = serde_json::json!([
            {"label":"新建","request":{"op":"create","input":{"name":"$form.name"}}}
        ]);
        Catalog::runtime(config.clone(), &entries, None, "1".into())?;
        config["bindings"]["center"][0]["actions"] = serde_json::json!([
            {"label":"新建","request":{"op":"create","input":{"name":"$form..name"}}}
        ]);
        assert!(Catalog::runtime(config.clone(), &entries, None, "1".into()).is_err());
        config["bindings"]["center"][0]["actions"] = serde_json::json!([
            {"label":"新建","request":{"op":"create","extra":true}}
        ]);
        assert!(Catalog::runtime(config.clone(), &entries, None, "1".into()).is_err());
        config["bindings"]["center"] = serde_json::json!([
            {"kind":"button","label":"断开连接","tone":"danger","confirm":"确认？","request":{"op":"disconnect"},"result":"none"}
        ]);
        Catalog::runtime(config.clone(), &entries, None, "1".into())?;
        config["bindings"]["center"][0]["extra"] = true.into();
        assert!(Catalog::runtime(config, &entries, None, "1".into()).is_err());
        Ok(())
    }
}

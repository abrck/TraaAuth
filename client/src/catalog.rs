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
            let boolean = |key: &str| fields.get(key).is_none_or(Value::is_boolean);
            let valid = match kind {
                "credentials" => only(&["kind", "label"]) && caption("label"),
                "text" => {
                    only(&["kind", "text", "muted", "selectable"])
                        && caption("text")
                        && boolean("muted")
                        && boolean("selectable")
                }
                "notice" => {
                    only(&["kind", "text", "tone"])
                        && caption("text")
                        && fields.get("tone").is_none_or(|v| {
                            matches!(v.as_str(), Some("info" | "success" | "warning" | "danger"))
                        })
                }
                "section" => {
                    only(&["kind", "title", "description", "blocks"])
                        && fields
                            .get("title")
                            .is_none_or(|v| v.as_str().is_some_and(|s| !s.trim().is_empty()))
                        && fields
                            .get("description")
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
    if !valid_brand(&page.brand) || check(&page.blocks, 1, &mut 0)? != 1 {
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
    let mut parts = body.split('.');
    let Some(source) = parts.next() else {
        return false;
    };
    let rest = parts.collect::<Vec<_>>();
    let valid_part = |part: &str| {
        !part.is_empty()
            && part
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    };
    match source {
        "form" | "filter" => rest.len() == 1 && valid_part(rest[0]),
        "selected" | "cursor" => rest.is_empty(),
        "row" | "result" | "context" => rest.iter().all(|part| valid_part(part)),
        "local" => {
            !rest.is_empty()
                && rest
                    .iter()
                    .all(|part| !part.is_empty() && part.chars().all(|c| c.is_ascii_digit()))
        }
        _ => false,
    }
}

// 与服务端登录描述一致：长度按字节、非空按 ASCII 空白判断，只拒绝 ASCII 控制字符。
pub(crate) fn valid_brand(brand: &str) -> bool {
    brand.len() <= 96
        && brand.chars().any(|c| !c.is_ascii_whitespace())
        && !brand.chars().any(|c| c.is_ascii_control())
}

fn valid_text(value: &Value) -> bool {
    value.as_str().is_some_and(|text| !text.trim().is_empty())
}

fn optional_text(value: Option<&Value>) -> bool {
    value.is_none_or(valid_text)
}

fn valid_search(search: &Value) -> bool {
    let Some(object) = search.as_object() else {
        return false;
    };
    if object
        .keys()
        .any(|k| !matches!(k.as_str(), "name" | "placeholder" | "mode"))
    {
        return false;
    }
    if !object
        .get("name")
        .and_then(Value::as_str)
        .is_some_and(valid_name)
    {
        return false;
    }
    if !optional_text(object.get("placeholder")) {
        return false;
    }
    matches!(
        object.get("mode").and_then(Value::as_str),
        None | Some("local" | "remote")
    )
}

fn check_values_map(values: &Value, label: &str) -> Result<(), String> {
    let values = values.as_object().ok_or(format!("{label}取值映射无效"))?;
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
            return Err(format!("{label}取值映射无效"));
        }
    }
    Ok(())
}

fn check_template(value: &Value, depth: usize) -> Result<(), String> {
    match value {
        Value::String(text) => {
            if check_binding(text) {
                Ok(())
            } else {
                Err(format!("绑定表达式无效：{text}"))
            }
        }
        Value::Object(map) => {
            if depth >= 6 {
                return Err("参数嵌套过深".into());
            }
            map.values().try_for_each(|v| check_template(v, depth + 1))
        }
        Value::Array(items) => {
            if depth >= 6 {
                return Err("参数嵌套过深".into());
            }
            items.iter().try_for_each(|v| check_template(v, depth + 1))
        }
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
        Some(Value::Object(map)) => map.values().try_for_each(|v| check_template(v, 1)),
        _ => Err(format!("{label}参数应为对象或绑定表达式")),
    }
}

fn check_options(options: &Value, label: &str) -> Result<(), String> {
    let options = options
        .as_array()
        .filter(|options| !options.is_empty())
        .ok_or(format!("{label}选项无效"))?;
    for pair in options {
        if !pair.as_array().is_some_and(|pair| {
            pair.len() == 2
                && pair[0].is_string()
                && pair[1].as_str().is_some_and(|text| !text.trim().is_empty())
        }) {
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
        if let Some(Value::String(text)) = object.get("default")
            && !check_binding(text)
        {
            return Err(format!("{label}字段初值无效"));
        }
        if !optional_text(object.get("placeholder")) || !optional_text(object.get("help")) {
            return Err(format!("{label}字段说明无效"));
        }
        for key in ["required", "wide", "readonly", "keep_empty"] {
            if object.get(key).is_some_and(|value| !value.is_boolean()) {
                return Err(format!("{label}字段开关无效"));
            }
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
                | "batch"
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
    if let Some(icon) = object.get("icon")
        && !icon.as_str().is_some_and(valid_icon)
    {
        return Err(format!("{label}图标无效"));
    }
    if !optional_text(object.get("confirm")) || !optional_text(object.get("success")) {
        return Err(format!("{label}提示文字无效"));
    }
    if object
        .get("requires_selection")
        .is_some_and(|value| !value.is_boolean())
    {
        return Err(format!("{label}选择条件无效"));
    }
    if let Some(load) = object.get("load") {
        check_request(load, &format!("{label}加载"))?;
        if load["action"]
            .as_str()
            .is_some_and(|action| action.starts_with('$'))
        {
            return Err(format!("{label}加载请求不能绑定操作名"));
        }
    }
    if let Some(preflight) = object.get("preflight") {
        if object.get("form").is_none() {
            return Err(format!("{label}预检需要表单"));
        }
        check_request(preflight, &format!("{label}预检"))?;
        if preflight["action"]
            .as_str()
            .is_some_and(|action| action.starts_with('$'))
        {
            return Err(format!("{label}预检请求不能绑定操作名"));
        }
    }
    if let Some(form) = object.get("form") {
        let form = form.as_object().ok_or(format!("{label}表单格式无效"))?;
        if form
            .keys()
            .any(|k| !matches!(k.as_str(), "title" | "description" | "fields"))
        {
            return Err(format!("{label}表单包含未知字段"));
        }
        if !optional_text(form.get("title")) || !optional_text(form.get("description")) {
            return Err(format!("{label}表单文案无效"));
        }
        check_fields(
            form.get("fields").ok_or(format!("{label}表单缺少字段"))?,
            label,
        )?;
    }
    if let Some(batch) = object.get("batch") {
        if object.get("form").is_none() || object.get("preflight").is_none() {
            return Err(format!("{label}批处理需要表单与预检"));
        }
        if object.get("chunk").is_some() {
            return Err(format!("{label}批处理不能同时设置分批数量"));
        }
        check_batch(batch, object.get("form"), label)?;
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

fn check_batch(batch: &Value, form: Option<&Value>, label: &str) -> Result<(), String> {
    let object = batch.as_object().ok_or(format!("{label}批处理格式无效"))?;
    if object.keys().any(|k| {
        !matches!(
            k.as_str(),
            "fields" | "max_items" | "max_bytes" | "max_total" | "sum" | "join"
        )
    }) {
        return Err(format!("{label}批处理包含未知字段"));
    }
    let names = form
        .and_then(|form| form.get("fields"))
        .and_then(Value::as_array)
        .ok_or(format!("{label}批处理缺少表单字段"))?
        .iter()
        .filter_map(|field| field.get("name").and_then(Value::as_str))
        .collect::<Vec<_>>();
    let fields = object
        .get("fields")
        .and_then(Value::as_array)
        .filter(|fields| !fields.is_empty())
        .ok_or(format!("{label}批处理字段无效"))?;
    let mut selected = HashSet::new();
    if !fields.iter().all(|field| {
        field
            .as_str()
            .is_some_and(|field| names.contains(&field) && selected.insert(field))
    }) {
        return Err(format!("{label}批处理字段无效"));
    }
    for key in ["max_items", "max_bytes"] {
        if !object
            .get(key)
            .and_then(Value::as_u64)
            .is_some_and(|n| n > 0)
        {
            return Err(format!("{label}批处理大小无效"));
        }
    }
    if let Some(total) = object.get("max_total")
        && !total.as_u64().is_some_and(|n| n > 0)
    {
        return Err(format!("{label}批处理总量无效"));
    }
    for key in ["sum", "join"] {
        if let Some(list) = object.get(key)
            && !list.as_array().is_some_and(|list| {
                !list.is_empty()
                    && list
                        .iter()
                        .all(|item| item.as_str().is_some_and(|item| !item.is_empty()))
            })
        {
            return Err(format!("{label}批处理字段无效"));
        }
    }
    Ok(())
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
    if let Some(span) = object.get("span")
        && !matches!(span.as_u64(), Some(1 | 2))
    {
        return Err(format!("{label}列跨度无效"));
    }
    if format == "list" {
        let of = object
            .get("of")
            .and_then(Value::as_array)
            .filter(|of| !of.is_empty())
            .ok_or(format!("{label}列表列缺少子路径"))?;
        if !of
            .iter()
            .all(|path| path.as_str().is_some_and(pointer_valid))
        {
            return Err(format!("{label}列子路径无效"));
        }
        if let Some(sep) = object.get("sep")
            && !sep.as_str().is_some_and(|sep| sep.len() <= 8)
        {
            return Err(format!("{label}列分隔无效"));
        }
    } else if object.get("of").is_some() || object.get("sep").is_some() {
        return Err(format!("{label}只有列表列可以设置子路径"));
    }
    if let Some(values) = object.get("values") {
        check_values_map(values, &format!("{label}列"))?;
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
        if !pair[0].as_str().is_some_and(pointer_valid) || !valid_text(&pair[1]) {
            return Err(format!("{label}字段格式无效"));
        }
        if let Some(format) = pair.get(2)
            && !matches!(
                format.as_str(),
                Some("text" | "code" | "time" | "date" | "bool" | "tag" | "secret" | "logtime")
            )
        {
            return Err(format!("{label}字段格式无效"));
        }
        if let Some(values) = pair.get(3) {
            check_values_map(values, &format!("{label}字段"))?;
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

fn keys_only(block: &Value, allowed: &[&str]) -> bool {
    block
        .as_object()
        .is_some_and(|object| object.keys().all(|key| allowed.contains(&key.as_str())))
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
            "section" => {
                if !keys_only(block, &["kind", "title", "description", "blocks"]) {
                    return Err("分组包含未知字段".into());
                }
                if !optional_text(block.get("title")) || !optional_text(block.get("description")) {
                    return Err("分组文案无效".into());
                }
                validate_blocks(
                    block["blocks"].as_array().ok_or("缺少子组件")?,
                    ids,
                    state,
                    depth + 1,
                )?;
            }
            "row" => {
                if !keys_only(block, &["kind", "blocks"]) {
                    return Err("行布局包含未知字段".into());
                }
                validate_blocks(
                    block["blocks"].as_array().ok_or("缺少子组件")?,
                    ids,
                    state,
                    depth + 1,
                )?;
            }
            "split" => {
                if !keys_only(block, &["kind", "main", "side"]) {
                    return Err("分栏包含未知字段".into());
                }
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
            "text" => {
                if !keys_only(block, &["kind", "text", "muted", "selectable"]) {
                    return Err("文本组件包含未知字段".into());
                }
                if !block["text"].as_str().is_some_and(|s| !s.trim().is_empty()) {
                    return Err("文本组件缺少内容".into());
                }
                for key in ["muted", "selectable"] {
                    if block.get(key).is_some_and(|value| !value.is_boolean()) {
                        return Err("文本组件开关无效".into());
                    }
                }
            }
            "notice" => {
                if !keys_only(block, &["kind", "text", "tone"]) {
                    return Err("提示组件包含未知字段".into());
                }
                if !block["text"].as_str().is_some_and(|s| !s.trim().is_empty()) {
                    return Err("文本组件缺少内容".into());
                }
                if let Some(tone) = block.get("tone")
                    && !matches!(
                        tone.as_str(),
                        Some("info" | "success" | "warning" | "danger")
                    )
                {
                    return Err("提示样式无效".into());
                }
            }
            "link" => {
                if !keys_only(block, &["kind", "label", "page", "filters"]) {
                    return Err("链接包含未知字段".into());
                }
                if !block["label"]
                    .as_str()
                    .is_some_and(|s| !s.trim().is_empty())
                {
                    return Err("链接缺少名称".into());
                }
                if !block["page"].as_str().is_some_and(|s| ids.contains(s)) {
                    return Err("链接指向的页面不存在".into());
                }
                if let Some(filters) = block.get("filters") {
                    let filters = filters.as_object().ok_or("链接筛选格式无效")?;
                    for (name, value) in filters {
                        if name.trim().is_empty() || !value.as_str().is_some_and(check_binding) {
                            return Err("链接筛选格式无效".into());
                        }
                    }
                }
            }
            "image" => {
                if !keys_only(block, &["kind", "path", "description"]) {
                    return Err("图片包含未知字段".into());
                }
                if !optional_text(block.get("description")) {
                    return Err("图片说明无效".into());
                }
                if !block["path"]
                    .as_str()
                    .is_some_and(|s| s.starts_with("resources/") && valid_path(s))
                {
                    return Err("图片应位于当前项目的 resources 目录".into());
                }
            }
            "filter" => {
                if !keys_only(
                    block,
                    &[
                        "kind",
                        "name",
                        "label",
                        "type",
                        "options",
                        "default",
                        "placeholder",
                        "help",
                    ],
                ) {
                    return Err("筛选包含未知字段".into());
                }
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
                if let Some(default) = block.get("default")
                    && !default.as_str().is_some_and(check_binding)
                {
                    return Err("筛选初值无效".into());
                }
                for key in ["placeholder", "help"] {
                    if !optional_text(block.get(key)) {
                        return Err("筛选说明无效".into());
                    }
                }
            }
            "metrics" | "description" => {
                if !keys_only(block, &["kind", "title", "data", "fields"]) {
                    return Err("数据块包含未知字段".into());
                }
                if !optional_text(block.get("title")) {
                    return Err("数据块标题无效".into());
                }
                check_request(&block["data"], "数据块")?;
                check_info_fields(&block["fields"], "数据块")?;
            }
            "chart" => {
                if !keys_only(
                    block,
                    &["kind", "title", "data", "type", "points", "label", "series"],
                ) {
                    return Err("图表包含未知字段".into());
                }
                if !optional_text(block.get("title")) {
                    return Err("图表标题无效".into());
                }
                check_request(&block["data"], "图表")?;
                if let Some(kind) = block.get("type")
                    && !matches!(kind.as_str(), Some("area" | "bar"))
                {
                    return Err("图表类型无效".into());
                }
                for key in ["points", "label"] {
                    if let Some(path) = block.get(key)
                        && !path.as_str().is_some_and(pointer_valid)
                    {
                        return Err("图表路径无效".into());
                    }
                }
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
                if !keys_only(block, &["kind", "title", "data", "path", "copy"]) {
                    return Err("代码块包含未知字段".into());
                }
                if !optional_text(block.get("title")) || !optional_text(block.get("copy")) {
                    return Err("代码块文案无效".into());
                }
                check_request(&block["data"], "代码块")?;
                if !block["path"].as_str().is_some_and(pointer_valid) {
                    return Err("代码块路径无效".into());
                }
            }
            "table" => {
                if !keys_only(
                    block,
                    &[
                        "kind",
                        "id",
                        "data",
                        "rows",
                        "id_path",
                        "columns",
                        "search",
                        "filters",
                        "actions",
                        "row_actions",
                        "row_open",
                        "row_detail",
                        "selectable",
                        "empty",
                        "exports",
                    ],
                ) {
                    return Err("列表包含未知字段".into());
                }
                let id = block["id"].as_str().ok_or("列表缺少 ID")?;
                if id.is_empty()
                    || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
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
                for key in ["rows", "id_path"] {
                    if let Some(path) = block.get(key) {
                        let path = path.as_str().ok_or("列表行路径无效")?;
                        if !(key == "rows" && path.is_empty()) && !pointer_valid(path) {
                            return Err("列表行路径无效".into());
                        }
                    }
                }
                if block
                    .get("selectable")
                    .is_some_and(|value| !value.is_boolean())
                {
                    return Err("列表选择无效".into());
                }
                if !optional_text(block.get("empty")) {
                    return Err("列表空状态无效".into());
                }
                if let Some(search) = block.get("search")
                    && !valid_search(search)
                {
                    return Err("列表搜索格式无效".into());
                }
                for (key, label) in [("actions", "列表操作"), ("row_actions", "行操作")] {
                    let Some(actions) = block.get(key) else {
                        continue;
                    };
                    let actions = actions.as_array().ok_or("列表操作格式无效")?;
                    actions
                        .iter()
                        .try_for_each(|cmd| check_command(cmd, label))?;
                }
                if let Some(open) = block.get("row_open") {
                    check_command(open, "行主操作")?;
                }
                if let Some(detail) = block.get("row_detail") {
                    let object = detail.as_object().ok_or("行详情格式无效")?;
                    if object
                        .keys()
                        .any(|k| !matches!(k.as_str(), "title" | "fields"))
                    {
                        return Err("行详情包含未知字段".into());
                    }
                    if !optional_text(object.get("title")) {
                        return Err("行详情标题无效".into());
                    }
                    check_info_fields(&detail["fields"], "行详情")?;
                }
                if let Some(exports) = block.get("exports") {
                    let exports = exports.as_array().ok_or("导出格式无效")?;
                    for export in exports {
                        let object = export.as_object().ok_or("导出格式无效")?;
                        if object
                            .keys()
                            .any(|k| !matches!(k.as_str(), "label" | "name" | "columns" | "scope"))
                        {
                            return Err("导出包含未知字段".into());
                        }
                        if !object.get("label").is_some_and(valid_text) {
                            return Err("导出缺少按钮名称".into());
                        }
                        if let Some(scope) = object.get("scope")
                            && !matches!(scope.as_str(), Some("selected" | "page" | "all"))
                        {
                            return Err("导出范围无效".into());
                        }
                        if !object
                            .get("name")
                            .and_then(Value::as_str)
                            .is_some_and(|name| valid_path(name) && !name.ends_with('/'))
                        {
                            return Err("导出文件名无效".into());
                        }
                        let columns = object
                            .get("columns")
                            .and_then(Value::as_array)
                            .filter(|columns| !columns.is_empty())
                            .ok_or("导出缺少列")?;
                        for column in columns {
                            check_column(column, "导出")?;
                        }
                    }
                }
            }
            "list" => {
                if !keys_only(
                    block,
                    &[
                        "kind",
                        "id",
                        "data",
                        "rows",
                        "id_path",
                        "icon",
                        "title",
                        "subtitle",
                        "status",
                        "search",
                        "row_actions",
                        "row_open",
                        "empty",
                    ],
                ) {
                    return Err("条目列表包含未知字段".into());
                }
                let id = block["id"].as_str().ok_or("列表缺少 ID")?;
                if id.is_empty()
                    || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
                    || !state.tables.insert(id.to_owned())
                {
                    return Err("列表 ID 无效或重复".into());
                }
                check_request(&block["data"], "列表")?;
                if !block["title"].as_str().is_some_and(pointer_valid) {
                    return Err("条目列表缺少标题路径".into());
                }
                for key in ["rows", "id_path", "subtitle"] {
                    if let Some(path) = block.get(key) {
                        let path = path.as_str().ok_or("列表路径无效")?;
                        if !(key == "rows" && path.is_empty()) && !pointer_valid(path) {
                            return Err("列表路径无效".into());
                        }
                    }
                }
                if let Some(icon) = block.get("icon")
                    && !icon.as_str().is_some_and(valid_icon)
                {
                    return Err("条目列表图标无效".into());
                }
                if !optional_text(block.get("empty")) {
                    return Err("列表空状态无效".into());
                }
                if let Some(search) = block.get("search")
                    && !valid_search(search)
                {
                    return Err("列表搜索格式无效".into());
                }
                if let Some(status) = block.get("status") {
                    check_column(status, "列表状态")?;
                }
                if let Some(actions) = block.get("row_actions") {
                    let actions = actions.as_array().ok_or("列表操作格式无效")?;
                    actions
                        .iter()
                        .try_for_each(|cmd| check_command(cmd, "行操作"))?;
                }
                if let Some(open) = block.get("row_open") {
                    check_command(open, "行主操作")?;
                }
            }
            "menu" => {
                if !keys_only(block, &["kind", "items"]) {
                    return Err("操作菜单包含未知字段".into());
                }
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
                if !keys_only(block, &["kind", "title", "description", "fields", "submit"]) {
                    return Err("表单包含未知字段".into());
                }
                if !optional_text(block.get("title")) || !optional_text(block.get("description")) {
                    return Err("表单文案无效".into());
                }
                check_fields(&block["fields"], "表单")?;
                let submit = block["submit"].as_object().ok_or("表单缺少提交按钮")?;
                if submit.get("form").is_some() || submit.get("load").is_some() {
                    return Err("表单提交按钮不支持嵌套表单或加载".into());
                }
                check_command(&block["submit"], "表单提交")?;
            }
            "explorer" => {
                if depth != 1 || blocks.len() != 1 {
                    return Err("资源管理器必须是页面的唯一顶层组件".into());
                }
                if !keys_only(block, &["kind"]) {
                    return Err("资源管理器包含未知字段".into());
                }
            }
            "preferences" => {
                let object = block.as_object().ok_or("偏好设置格式无效")?;
                if object
                    .keys()
                    .any(|k| !matches!(k.as_str(), "kind" | "title" | "system" | "light" | "dark"))
                {
                    return Err("偏好设置包含未知字段".into());
                }
                for key in ["title", "light", "dark"] {
                    if !valid_text(&block[key]) {
                        return Err("偏好设置缺少文案".into());
                    }
                }
                if !optional_text(block.get("system")) {
                    return Err("偏好设置跟随系统文案无效".into());
                }
            }
            "server_note" => {
                let object = block.as_object().ok_or("服务器备注格式无效")?;
                if object
                    .keys()
                    .any(|k| !matches!(k.as_str(), "kind" | "label" | "help" | "save"))
                {
                    return Err("服务器备注包含未知字段".into());
                }
                if !valid_text(&block["label"]) {
                    return Err("服务器备注缺少标签".into());
                }
                for key in ["help", "save"] {
                    if !optional_text(block.get(key)) {
                        return Err("服务器备注说明无效".into());
                    }
                }
            }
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
            || page.label.chars().count() > 120
            || page.group.chars().count() > 120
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
                || label.chars().count() > 120
                || group.chars().count() > 120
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
    fn batch_command_requires_form_preflight_and_valid_fields() -> Result<(), String> {
        let entries = ["ui/App.json".to_owned()];
        let home = |blocks: Value| {
            let mut config = server_config();
            config["bindings"]["center"] = blocks;
            config
        };
        let run = |command: Value| {
            Catalog::runtime(
                home(serde_json::json!([{"kind":"menu","items":[command]}])),
                &entries,
                None,
                "1".into(),
            )
        };
        let base = || {
            serde_json::json!({
                "label":"批量修改",
                "form":{"fields":[
                    {"name":"ids","label":"标识"},
                    {"name":"status","label":"状态"},
                    {"name":"count","label":"数量"},
                    {"name":"tags","label":"标签"}
                ]},
                "preflight":{"op":"actions"},
                "request":{"op":"invoke","action":"batch_update","input":{"ids":"$form.ids","status":"$form.status"}},
                "batch":{"fields":["ids"],"max_items":100,"max_bytes":4096,"max_total":10000,"sum":["count"],"join":["tags"]}
            })
        };
        run(base())?;
        let mut minimal = base();
        minimal["batch"] =
            serde_json::json!({"fields":["ids","status"],"max_items":1,"max_bytes":1});
        run(minimal)?;
        let mut unknown_key = base();
        unknown_key["batch"]["extra"] = true.into();
        assert!(run(unknown_key).is_err());
        let mut foreign_field = base();
        foreign_field["batch"]["fields"] = serde_json::json!(["ids", "missing"]);
        assert!(run(foreign_field).is_err());
        let mut empty_fields = base();
        empty_fields["batch"]["fields"] = serde_json::json!([]);
        assert!(run(empty_fields).is_err());
        let mut non_string_field = base();
        non_string_field["batch"]["fields"] = serde_json::json!([1]);
        assert!(run(non_string_field).is_err());
        let mut duplicate_field = base();
        duplicate_field["batch"]["fields"] = serde_json::json!(["ids", "ids"]);
        assert!(run(duplicate_field).is_err());
        let mut no_preflight = base();
        no_preflight
            .as_object_mut()
            .ok_or("命令对象")?
            .remove("preflight");
        assert!(run(no_preflight).is_err());
        let mut no_form = base();
        no_form.as_object_mut().ok_or("命令对象")?.remove("form");
        assert!(run(no_form).is_err());
        let mut with_chunk = base();
        with_chunk["chunk"] = 10.into();
        assert!(run(with_chunk).is_err());
        for key in ["max_items", "max_bytes", "max_total"] {
            let mut zero = base();
            zero["batch"][key] = 0.into();
            assert!(run(zero).is_err(), "{key}=0");
        }
        let mut missing_limit = base();
        missing_limit["batch"]
            .as_object_mut()
            .ok_or("批处理对象")?
            .remove("max_items");
        assert!(run(missing_limit).is_err());
        let mut float_limit = base();
        float_limit["batch"]["max_bytes"] = serde_json::json!(1.5);
        assert!(run(float_limit).is_err());
        for key in ["sum", "join"] {
            let mut empty = base();
            empty["batch"][key] = serde_json::json!([]);
            assert!(run(empty).is_err(), "{key} 空数组");
            let mut non_string = base();
            non_string["batch"][key] = serde_json::json!(["count", 1]);
            assert!(run(non_string).is_err(), "{key} 非字符串");
            let mut blank = base();
            blank["batch"][key] = serde_json::json!([""]);
            assert!(run(blank).is_err(), "{key} 空字符串");
        }
        Ok(())
    }

    #[test]
    fn page_validation_covers_render_semantics() -> Result<(), String> {
        let entries = ["ui/App.json".to_owned()];
        let home = |blocks: Value| {
            let mut config = server_config();
            config["bindings"]["center"] = blocks;
            config
        };
        let run = |block: Value| {
            Catalog::runtime(home(serde_json::json!([block])), &entries, None, "1".into())
        };
        let table = || {
            serde_json::json!({
                "kind":"table","id":"items","data":{"op":"list"},
                "columns":[{"label":"名称","path":"/name"}],
                "search":{"name":"q","placeholder":"搜索","mode":"local"},
                "exports":[{"label":"导出","name":"items.csv","columns":[{"label":"名称","path":"/name"}],"scope":"selected"}]
            })
        };
        run(table())?;
        let mut bad = table();
        bad["search"] = serde_json::json!({"name":"q","mode":"remote2"});
        assert!(run(bad).is_err());
        let mut bad = table();
        bad["search"] = serde_json::json!({"name":"q","label":"多余"});
        assert!(run(bad).is_err());
        let mut bad = table();
        bad["columns"][0]["span"] = 3.into();
        assert!(run(bad).is_err());
        let mut bad = table();
        bad["columns"][0]["of"] = serde_json::json!(["/a"]);
        assert!(run(bad).is_err());
        let mut bad = table();
        bad["columns"][0]["format"] = "list".into();
        bad["columns"][0]["of"] = serde_json::json!(["a"]);
        assert!(run(bad).is_err());
        let mut bad = table();
        bad["columns"][0]["format"] = "list".into();
        bad["columns"][0]["of"] = serde_json::json!(["/a"]);
        bad["columns"][0]["sep"] = "123456789".into();
        assert!(run(bad).is_err());
        let mut good = table();
        good["columns"][0]["format"] = "list".into();
        good["columns"][0]["of"] = serde_json::json!(["/a"]);
        good["columns"][0]["sep"] = "、".into();
        run(good)?;
        for (key, value) in [
            ("scope", serde_json::json!("everything")),
            ("label", serde_json::json!("")),
            ("extra", serde_json::json!(true)),
        ] {
            let mut bad = table();
            bad["exports"][0][key] = value;
            assert!(run(bad).is_err(), "导出 {key}");
        }
        let mut bad = table();
        bad["exports"][0]["columns"] = serde_json::json!([]);
        assert!(run(bad).is_err());
        let mut bad = table();
        bad["id"] = "".into();
        assert!(run(bad).is_err());
        let mut bad = table();
        bad["rows"] = 1.into();
        assert!(run(bad).is_err());
        let mut bad = table();
        bad["actions"] = serde_json::json!({"label":"创建","request":{"op":"create"}});
        assert!(run(bad).is_err());
        let mut bad = table();
        bad["row_open"] = Value::Null;
        assert!(run(bad).is_err());
        let mut bad = table();
        bad["row_detail"] =
            serde_json::json!({"title":"详情","fields":[["name","名称"]],"extra":1});
        assert!(run(bad).is_err());
        let mut bad = table();
        bad["row_detail"] = serde_json::json!({"fields":[["/name",""] ]});
        assert!(run(bad).is_err());
        let mut bad = table();
        bad["row_detail"] = serde_json::json!({"fields":[["/name","名称","list"]]});
        assert!(run(bad).is_err());
        assert!(run(serde_json::json!({"kind":"chart","data":{"op":"list"},"type":"pie","series":[["/","数量"]]})).is_err());
        assert!(run(serde_json::json!({"kind":"chart","data":{"op":"list"},"points":"items","series":[["/","数量"]]})).is_err());
        assert!(run(serde_json::json!({"kind":"chart","data":{"op":"list"},"type":"bar","points":"/items","label":"/day","series":[["/","数量"]]})).is_ok());
        assert!(run(serde_json::json!({"kind":"link","label":"卡密","page":"center","filters":{"status":"$row.status"}})).is_ok());
        assert!(run(serde_json::json!({"kind":"link","label":"卡密","page":"center","filters":{"status":1}})).is_err());
        assert!(
            run(serde_json::json!({"kind":"filter","name":"q","label":"查询","default":"$form.x"}))
                .is_ok()
        );
        assert!(
            run(
                serde_json::json!({"kind":"filter","name":"q","label":"查询","default":"$form..x"})
            )
            .is_err()
        );
        assert!(run(serde_json::json!({"kind":"preferences","title":"颜色主题","system":"跟随系统","light":"浅色","dark":"深色"})).is_ok());
        assert!(run(serde_json::json!({"kind":"preferences","title":"颜色主题","light":"浅色","dark":"深色","extra":"x"})).is_err());
        assert!(run(serde_json::json!({"kind":"preferences","title":"颜色主题","system":"跟随系统","light":"浅色"})).is_err());
        assert!(
            run(serde_json::json!({"kind":"server_note","label":"服务器备注","help":"本地保存"}))
                .is_ok()
        );
        assert!(run(serde_json::json!({"kind":"server_note","help":"本地保存"})).is_err());
        assert!(run(serde_json::json!({"kind":"notice","text":"提示","tone":"neutral"})).is_err());
        assert!(run(serde_json::json!({"kind":"button","label":"刷新","icon":"1bad","request":{"op":"list"}})).is_err());
        assert!(run(serde_json::json!({"kind":"button","label":"刷新","requires_selection":"yes","request":{"op":"list"}})).is_err());
        assert!(run(serde_json::json!({"kind":"button","label":"刷新","confirm":"","request":{"op":"list"}})).is_err());
        assert!(run(serde_json::json!({"kind":"button","label":"刷新","load":{"op":"list","action":"$form.ok"},"request":{"op":"list"}})).is_err());
        assert!(run(serde_json::json!({"kind":"form","fields":[{"name":"q","label":"查询","required":"yes"}],"submit":{"label":"提交","request":{"op":"list"}}})).is_err());
        assert!(run(serde_json::json!({"kind":"form","fields":[{"name":"q","label":"查询","placeholder":""}],"submit":{"label":"提交","request":{"op":"list"}}})).is_err());
        assert!(run(serde_json::json!({"kind":"form","fields":[{"name":"q","label":"查询","default":"$form..x"}],"submit":{"label":"提交","request":{"op":"list"}}})).is_err());
        assert!(run(serde_json::json!({"kind":"filter","name":"q","label":"查询","type":"select","options":[["a",""]]})).is_err());
        let mut deep = serde_json::json!(1);
        for _ in 0..6 {
            deep = serde_json::json!([deep]);
        }
        assert!(run(serde_json::json!({"kind":"table","id":"items","data":{"op":"list"},"columns":[{"label":"名称","path":"/name"}],"search":{"name":"q"}})).is_ok());
        let base = || serde_json::json!({"kind":"table","id":"items","data":{"op":"list","input":{"x":1}},"columns":[{"label":"名称","path":"/name"}]});
        assert!(run(base()).is_ok());
        let mut bad = base();
        bad["data"]["input"] = serde_json::json!({"x": deep});
        assert!(run(bad).is_err());
        let mut good = base();
        good["data"]["input"] = serde_json::json!({"x": [[[[1]]]]});
        assert!(run(good).is_ok());
        Ok(())
    }

    #[test]
    fn binding_grammar_matches_resolver() {
        for good in [
            "$form.name",
            "$form._x-1",
            "$filter.license",
            "$row",
            "$row.license",
            "$row.items.0.name",
            "$result",
            "$result.plan",
            "$context",
            "$context.app.name",
            "$selected",
            "$cursor",
            "$local.0",
            "$local.0.1",
            "hello",
            "",
        ] {
            assert!(check_binding(good), "{good}");
        }
        for bad in [
            "$",
            "$foo",
            "$foo.x",
            "$form",
            "$form.",
            "$form..x",
            "$form.a.b",
            "$filter",
            "$filter.a.b",
            "$selected.0",
            "$selected.id",
            "$cursor.id",
            "$local",
            "$local.",
            "$local.x",
            "$local.0.x",
            "$row.",
            "$row..x",
            "$result.",
            "$context.",
            "$form.a!b",
        ] {
            assert!(!check_binding(bad), "{bad}");
        }
    }

    #[test]
    fn page_structure_titles_and_brand_follow_server_contract() -> Result<(), String> {
        let entries = ["ui/App.json".to_owned()];
        let home = |blocks: Value| {
            let mut config = server_config();
            config["bindings"]["center"] = blocks;
            config
        };
        let run = |blocks: Value| Catalog::runtime(home(blocks), &entries, None, "1".into());
        run(serde_json::json!([{"kind":"explorer"}]))?;
        assert!(run(serde_json::json!([{"kind":"explorer"},{"kind":"text","text":"x"}])).is_err());
        assert!(
            run(serde_json::json!([{"kind":"section","blocks":[{"kind":"explorer"}]}])).is_err()
        );
        assert!(run(serde_json::json!([{"kind":"explorer","title":"x"}])).is_err());
        for block in [
            serde_json::json!({"kind":"section","blocks":[{"kind":"text","text":"x"}],"extra":1}),
            serde_json::json!({"kind":"row","blocks":[{"kind":"text","text":"x"}],"extra":1}),
            serde_json::json!({"kind":"split","main":[{"kind":"text","text":"x"}],"side":[{"kind":"text","text":"x"}],"extra":1}),
            serde_json::json!({"kind":"text","text":"x","extra":1}),
            serde_json::json!({"kind":"notice","text":"x","extra":1}),
            serde_json::json!({"kind":"link","label":"中心","page":"center","extra":1}),
            serde_json::json!({"kind":"image","path":"resources/a.png","extra":1}),
            serde_json::json!({"kind":"filter","name":"q","label":"查询","extra":1}),
            serde_json::json!({"kind":"metrics","data":{"op":"list"},"fields":[["/a","A"]],"extra":1}),
            serde_json::json!({"kind":"description","data":{"op":"list"},"fields":[["/a","A"]],"extra":1}),
            serde_json::json!({"kind":"chart","data":{"op":"list"},"series":[["/","数量"]],"extra":1}),
            serde_json::json!({"kind":"code","data":{"op":"list"},"path":"/a","extra":1}),
            serde_json::json!({"kind":"table","id":"t","data":{"op":"list"},"columns":[{"label":"名称","path":"/name"}],"extra":1}),
            serde_json::json!({"kind":"list","id":"l","data":{"op":"list"},"title":"/name","extra":1}),
            serde_json::json!({"kind":"menu","items":[{"label":"刷新","request":{"op":"list"}}],"extra":1}),
            serde_json::json!({"kind":"form","fields":[{"name":"q","label":"查询"}],"submit":{"label":"提交","request":{"op":"list"}},"extra":1}),
        ] {
            assert!(run(serde_json::json!([block])).is_err());
        }
        run(serde_json::json!([
            {"kind":"section","title":"分组","description":"说明","blocks":[{"kind":"text","text":"内容","muted":true,"selectable":false}]},
            {"kind":"notice","text":"提示","tone":"warning"},
            {"kind":"metrics","title":"指标","data":{"op":"list"},"fields":[["/a","A"]]},
            {"kind":"description","title":"说明","data":{"op":"list"},"fields":[["/a","A"]]},
            {"kind":"chart","title":"趋势","data":{"op":"list"},"type":"bar","points":"/items","label":"/day","series":[["/","数量"]]},
            {"kind":"code","title":"代码","copy":"复制","data":{"op":"list"},"path":"/a"},
            {"kind":"image","path":"resources/a.png","description":"图"},
            {"kind":"link","label":"去中心","page":"center","filters":{"q":"$row.id"}}
        ]))?;
        for block in [
            serde_json::json!({"kind":"chart","title":1,"data":{"op":"list"},"series":[["/","数量"]]}),
            serde_json::json!({"kind":"code","data":{"op":"list"},"path":"/a","copy":""}),
            serde_json::json!({"kind":"section","description":2,"blocks":[{"kind":"text","text":"x"}]}),
            serde_json::json!({"kind":"metrics","title":"","data":{"op":"list"},"fields":[["/a","A"]]}),
            serde_json::json!({"kind":"form","title":3,"fields":[{"name":"q","label":"查询"}],"submit":{"label":"提交","request":{"op":"list"}}}),
            serde_json::json!({"kind":"image","path":"resources/a.png","description":4}),
            serde_json::json!({"kind":"button","label":"批量","form":{"title":"","description":"","fields":[{"name":"q","label":"查询"}]},"request":{"op":"list"}}),
        ] {
            assert!(run(serde_json::json!([block])).is_err());
        }
        let mut config = server_config();
        config["navigation"][0]["label"] = "长".repeat(121).into();
        assert!(Catalog::runtime(config, &entries, None, "1".into()).is_err());
        let mut config = server_config();
        config["navigation"][0]["group"] = "长".repeat(121).into();
        assert!(Catalog::runtime(config, &entries, None, "1".into()).is_err());
        let mut config = server_config();
        config["navigation"][0]["label"] = "长".repeat(120).into();
        Catalog::runtime(config, &entries, None, "1".into())?;
        assert!(Catalog::maintenance(serde_json::json!({
            "id":"resources","label":"长".repeat(121),"group":"资源","blocks":[{"kind":"explorer"}]
        })).is_err());
        let component = serde_json::json!({"kind":"credentials","label":"连接"});
        let page =
            |brand: &str, blocks: Value| serde_json::json!({"brand": brand, "blocks": blocks});
        assert!(login(page("\u{00A0}", serde_json::json!([component]))).is_ok());
        assert!(login(page("A\u{0085}", serde_json::json!([component]))).is_ok());
        assert!(login(page("\u{3000}", serde_json::json!([component]))).is_ok());
        assert!(login(page("  ", serde_json::json!([component]))).is_err());
        assert!(login(page("A\u{0007}", serde_json::json!([component]))).is_err());
        assert!(
            login(page(
                "TraaAuth",
                serde_json::json!([{"kind":"text","text":"说明","muted":"yes"}, component])
            ))
            .is_err()
        );
        assert!(
            login(page(
                "TraaAuth",
                serde_json::json!([{"kind":"text","text":"说明","muted":true}, component])
            ))
            .is_ok()
        );
        assert!(
            login(page(
                "TraaAuth",
                serde_json::json!([{"kind":"notice","text":"说明","tone":"neutral"}, component])
            ))
            .is_err()
        );
        assert!(login(page("TraaAuth", serde_json::json!([{"kind":"section","title":"连接","description":"","blocks":[component]}]))).is_err());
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

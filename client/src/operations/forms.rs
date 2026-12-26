use super::*;
use gpui_kit::component::{
    form::{field, v_form},
    radio::{Radio, RadioGroup},
};
use std::collections::HashSet;

pub(crate) const INPUTS: &[(&str, &str)] = &[
    ("description", ""),
    ("verify_interval", ""),
    ("session_timeout", ""),
    ("unbind_hours", ""),
    ("version", ""),
    ("update_url", ""),
];

const POLICIES: [(&str, &str); 4] = [
    ("clear", "保持有效期"),
    ("reset", "重置为未激活"),
    ("add", "增加时长"),
    ("subtract", "扣减时长"),
];

#[derive(Default)]
pub(crate) struct Forms {
    advanced: bool,
    settings: Value,
    controls: HashMap<String, HashMap<String, Parameter>>,
}

struct Parameter {
    initial: Value,
    control: Control,
}

enum Control {
    Text(Entity<InputState>),
    Toggle(bool),
}

pub(crate) fn ends_sessions(previous: &Value, next: &Value) -> bool {
    ["free_mode", "session_timeout", "verify_interval"]
        .iter()
        .any(|&key| previous[key] != next[key])
        || next["verify_device"]
            .as_bool()
            .is_some_and(|value| value != previous["verify_device"].as_bool().unwrap_or(true))
}

fn text_value(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        _ => value.to_string(),
    }
}

fn number(label: &str, text: &str) -> Result<Value, String> {
    text.trim()
        .parse::<u64>()
        .map(Value::from)
        .map_err(|_| format!("「{label}」需要非负整数"))
}

fn collect_settings(base: &Value, read: impl Fn(&str) -> String) -> Result<Value, String> {
    let mut settings = base.clone();
    let values = settings
        .as_object_mut()
        .ok_or("请在高级设置中填写 JSON 对象")?;
    for &(name, _) in INPUTS {
        let text = read(name);
        if text == text_value(&base[name]) {
            continue;
        }
        let label = match name {
            "session_timeout" => "会话有效期",
            "verify_interval" => "验证间隔",
            "unbind_hours" => "调整时长",
            _ => {
                values.insert(name.into(), Value::String(text));
                continue;
            }
        };
        // 留空继承当前软件的项目默认值，不能写入 0 或由客户端填固定时间。
        if text.trim().is_empty() {
            values.remove(name);
        } else {
            values.insert(name.into(), number(label, &text)?);
        }
    }
    Ok(settings)
}

fn validate_block(block: &Value) -> Result<(), String> {
    let has_text = |v: &Value| v.as_str().is_some_and(|text| !text.trim().is_empty());
    if !has_text(&block["label"]) || !has_text(&block["action"]) {
        return Err("请填写管理操作的名称和显示标签".into());
    }
    if block.get("id").is_some_and(|id| !has_text(id)) {
        return Err("管理操作 ID 不能为空".into());
    }
    if block["kind"] == "action" && block.get("fields").is_none() {
        return Ok(());
    }
    let fields = block["fields"]
        .as_array()
        .filter(|list| !list.is_empty())
        .ok_or("表单缺少字段")?;
    let mut names = HashSet::new();
    for item in fields {
        if !has_text(&item["name"]) || !has_text(&item["label"]) {
            return Err("表单字段缺少名称或显示标签".into());
        }
        if !names.insert(item["name"].as_str().unwrap_or_default()) {
            return Err(format!("表单字段重复：{}", item["name"]));
        }
        let value = &item["value"];
        if !(value.is_u64() || value.is_boolean() || value.is_string()) {
            return Err(format!(
                "{}的初值应为字符串、布尔值或非负整数",
                literal(&item["label"])
            ));
        }
    }
    Ok(())
}

fn form_id(page: &str, block: &Value) -> String {
    let name = block.get("id").unwrap_or(&block["label"]);
    format!("form:{page}:{}:{name}", block["action"])
}

fn form_blocks(blocks: &[Value]) -> Vec<&Value> {
    fn collect<'a>(blocks: &'a [Value], out: &mut Vec<&'a Value>) {
        for block in blocks {
            match block["kind"].as_str() {
                Some("row" | "group") => {
                    if let Some(children) = block["blocks"].as_array() {
                        collect(children, out)
                    }
                }
                Some("form" | "action") => out.push(block),
                _ => {}
            }
        }
    }
    let mut forms = Vec::new();
    collect(blocks, &mut forms);
    forms
}

pub(crate) fn validate_forms(blocks: &[Value]) -> Result<(), String> {
    let mut ids = HashSet::new();
    for block in form_blocks(blocks) {
        validate_block(block)?;
        if !ids.insert(form_id("", block)) {
            return Err(format!(
                "同页的「{}」操作重复，请指定不同的 id",
                literal(&block["label"])
            ));
        }
    }
    Ok(())
}

impl Studio {
    pub(crate) fn init_forms(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let mut old = std::mem::take(&mut self.forms.controls);
        for page in &self.catalog.pages {
            for block in form_blocks(&page.blocks) {
                let id = form_id(&page.id, block);
                let mut previous = old.remove(&id).unwrap_or_default();
                let mut controls = HashMap::new();
                for item in block["fields"].as_array().into_iter().flatten() {
                    let name = literal(&item["name"]);
                    let initial = &item["value"];
                    let param = previous
                        .remove(&name)
                        .filter(|p| p.initial == *initial)
                        .unwrap_or_else(|| {
                            let control = match initial {
                                Value::Bool(value) => Control::Toggle(*value),
                                _ => Control::Text(cx.new(|cx| {
                                    InputState::new(w, cx).default_value(text_value(initial))
                                })),
                            };
                            Parameter {
                                initial: initial.clone(),
                                control,
                            }
                        });
                    controls.insert(name, param);
                }
                self.forms.controls.insert(id, controls);
            }
        }
    }

    pub(crate) fn sync_settings(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.set("title", literal(&self.app["name"]), w, cx);
        let settings = self.app["settings"].clone();
        self.set("settings", settings.to_string(), w, cx);
        self.forms.advanced = !settings.is_object();
        self.bind_settings(settings, w, cx);
    }

    fn bind_settings(&mut self, settings: Value, w: &mut Window, cx: &mut Context<Self>) {
        for &(name, _) in INPUTS {
            self.set(name, text_value(&settings[name]), w, cx);
        }
        self.forms.settings = settings;
    }

    pub(crate) fn settings_dirty(&self, cx: &App) -> bool {
        !self.app.is_null()
            && (self.get("title", cx) != literal(&self.app["name"])
                || self.edited_settings(cx).as_ref() != Ok(&self.app["settings"]))
    }

    pub(super) fn edited_settings(&self, cx: &App) -> Result<Value, String> {
        if self.forms.advanced {
            return serde_json::from_str(&self.get("settings", cx))
                .map_err(|e| format!("软件配置 JSON 无效，{e}"));
        }
        collect_settings(&self.forms.settings, |name| self.get(name, cx))
    }

    fn toggle_settings(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        match self.edited_settings(cx) {
            Err(e) => self.message = e,
            Ok(value) if self.forms.advanced && !value.is_object() => {
                self.message = "只有 JSON 对象可以切换为表单".into();
            }
            Ok(value) => {
                if self.forms.advanced {
                    self.bind_settings(value, w, cx);
                } else {
                    self.set("settings", value.to_string(), w, cx);
                }
                self.forms.advanced = !self.forms.advanced;
                self.message.clear();
                self.confirm = None;
            }
        }
        cx.notify();
    }

    pub(super) fn settings_view(&self, cx: &mut Context<Self>) -> AnyElement {
        let advanced = self.forms.advanced;
        let busy = self.busy();
        let options = &self.forms.settings;
        let mut body = GroupBox::new().id("settings-editor").child(
            Toolbar::new("software-settings")
                .small()
                .flex_wrap()
                .child(
                    Button::new("settings-layout")
                        .disabled(busy)
                        .label(if advanced {
                            "切换到表单"
                        } else {
                            "编辑 JSON"
                        })
                        .on_click(cx.listener(|s, _, w, cx| s.toggle_settings(w, cx))),
                )
                .content(h_flex().flex_1())
                .child(
                    Button::new("restore-settings")
                        .disabled(busy)
                        .label("撤销更改")
                        .on_click(cx.listener(|s, _, w, cx| {
                            s.confirm = None;
                            s.message.clear();
                            s.sync_settings(w, cx);
                            cx.notify();
                        })),
                )
                .content(
                    Button::new("save-settings")
                        .small()
                        .primary()
                        .disabled(busy)
                        .label("保存设置")
                        .on_click(cx.listener(|s, _, w, cx| s.prepare("保存设置", "edit", w, cx))),
                ),
        );
        let title = field().label("软件名称").child(
            Input::new(&self.inputs["title"])
                .small()
                .aria_label("软件名称")
                .disabled(busy),
        );
        if advanced {
            body = body.child(
                v_form().small().child(title).child(
                    field().label("软件配置 JSON").child(
                        Input::new(&self.inputs["settings"])
                            .small()
                            .aria_label("软件配置 JSON")
                            .disabled(busy),
                    ),
                ),
            );
        } else {
            let text = |name: &'static str, label: &'static str| {
                field().label(label).child(
                    Input::new(&self.inputs[name])
                        .small()
                        .aria_label(label)
                        .disabled(busy),
                )
            };
            let toggle = |name: &'static str, label: &'static str| {
                let enabled = options[name].as_bool().unwrap_or(name == "verify_device");
                Checkbox::new(name)
                    .small()
                    .label(label)
                    .checked(enabled)
                    .disabled(busy)
                    .on_change(cx.listener(move |s, value: &bool, _, cx| {
                        s.forms.settings[name] = json!(*value);
                        cx.notify();
                    }))
            };
            let policy = options["unbind_policy"].as_str().unwrap_or("clear");
            let policies = RadioGroup::horizontal("unbind-policy")
                .children(POLICIES.map(|(id, label)| Radio::new(id).small().label(label)))
                .selected_index(POLICIES.iter().position(|(id, _)| *id == policy))
                .disabled(busy)
                .on_change(cx.listener(|s, i: &usize, _, cx| {
                    s.forms.settings["unbind_policy"] = json!(POLICIES[*i].0);
                    cx.notify();
                }));
            body = body
                .child(
                    v_form()
                        .small()
                        .columns(2)
                        .child(title)
                        .child(text("description", "描述")),
                )
                .child(
                    GroupBox::new()
                        .id("sign-in")
                        .title("登录与会话")
                        .child(
                            v_form()
                                .small()
                                .columns(2)
                                .child(
                                    field()
                                        .child(toggle("free_mode", "免费模式"))
                                        .description("跳过卡密激活和设备绑定，仍需联网。"),
                                )
                                .child(field().child(toggle("verify_device", "校验设备")))
                                .child(text("verify_interval", "验证间隔（秒）"))
                                .child(text("session_timeout", "会话有效期（秒）")),
                        )
                        .footer(Label::new(
                            "时间留空沿用项目默认值。修改登录或会话策略会结束当前会话。",
                        )),
                )
                .child(
                    GroupBox::new()
                        .id("unbind-options")
                        .title("解绑策略")
                        .child(policies)
                        .when(matches!(policy, "add" | "subtract"), |group| {
                            group.child(
                                v_form()
                                    .small()
                                    .child(text("unbind_hours", "调整时长（小时）")),
                            )
                        }),
                )
                .child(
                    GroupBox::new()
                        .id("update-options")
                        .title("客户端更新")
                        .child(
                            v_form()
                                .small()
                                .columns(2)
                                .child(field().col_span(2).child(toggle("auto_update", "自动更新")))
                                .child(text("version", "版本号"))
                                .child(text("update_url", "更新地址（HTTPS）")),
                        ),
                );
        }
        let enable = if self.app["enabled"] == true {
            "停用软件"
        } else {
            "启用软件"
        };
        body.child(
            Toolbar::new("software-state")
                .small()
                .flex_wrap()
                .content(Label::new("软件状态"))
                .content(if self.app["enabled"] == true {
                    Tag::success().small().child("已启用")
                } else {
                    Tag::secondary().small().child("已停用")
                })
                .child(
                    Button::new("enable").label(enable).disabled(busy).on_click(
                        cx.listener(move |s, _, w, cx| s.prepare(enable, "enable", w, cx)),
                    ),
                )
                .content(h_flex().flex_1())
                .content(
                    Button::new("delete")
                        .small()
                        .danger()
                        .label("删除软件")
                        .disabled(busy)
                        .on_click(
                            cx.listener(|s, _, w, cx| s.prepare("删除软件", "delete", w, cx)),
                        ),
                ),
        )
        .into_any_element()
    }
}

impl Studio {
    fn form_input(&self, id: &str, cx: &App) -> Result<Value, String> {
        let params = self
            .forms
            .controls
            .get(id)
            .ok_or("表单已更新，请重新打开")?;
        let mut result = json!({});
        for (name, param) in params {
            result[name] = match &param.control {
                Control::Toggle(value) => json!(*value),
                Control::Text(input) => {
                    let text = input.read(cx).value();
                    if param.initial.is_u64() {
                        number(name, text.as_ref())?
                    } else {
                        Value::String(text.to_string())
                    }
                }
            };
        }
        Ok(result)
    }

    pub(super) fn form_view(
        &self,
        page: &str,
        block: &Value,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let label = literal(&block["label"]);
        let action = literal(&block["action"]);
        let id = form_id(page, block);
        let Some(params) = self.forms.controls.get(&id) else {
            return Label::new("表单未加载").into_any_element();
        };
        let available = self.registered(&action);
        let disabled = self.busy() || !available;
        let mut fields = v_form().small();
        for item in block["fields"].as_array().into_iter().flatten() {
            let name = literal(&item["name"]);
            let title = literal(&item["label"]);
            let Some(param) = params.get(&name) else {
                continue;
            };
            let value = match &param.control {
                Control::Text(entry) => field().label(title.clone()).child(
                    Input::new(entry)
                        .small()
                        .aria_label(title)
                        .disabled(disabled),
                ),
                Control::Toggle(enabled) => {
                    let key = id.clone();
                    field().child(
                        Checkbox::new(SharedString::from(format!("{id}:{name}")))
                            .small()
                            .label(title)
                            .checked(*enabled)
                            .disabled(disabled)
                            .on_change(cx.listener(move |s, value: &bool, _, cx| {
                                if let Some(p) = s
                                    .forms
                                    .controls
                                    .get_mut(&key)
                                    .and_then(|values| values.get_mut(&name))
                                {
                                    p.control = Control::Toggle(*value);
                                    cx.notify();
                                }
                            })),
                    )
                }
            };
            fields = fields.child(value);
        }
        v_flex()
            .when(!params.is_empty(), |body| body.child(fields))
            .child(
                h_flex().child(
                    Button::new(SharedString::from(id.clone()))
                        .small()
                        .label(label.clone())
                        .disabled(disabled)
                        .on_click(cx.listener(move |s, _, _, cx| match s.form_input(&id, cx) {
                            Ok(input) => s.prepare_registered(&label, &action, input, cx),
                            Err(e) => {
                                s.message = e;
                                cx.notify();
                            }
                        })),
                ),
            )
            .when(!available && !self.busy(), |body| {
                body.child(Label::new("此软件没有可用的对应操作"))
            })
            .into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use super::{
        collect_settings, ends_sessions, form_id, number, text_value, validate_block,
        validate_forms,
    };
    use serde_json::json;

    #[test]
    fn settings_keep_extra_values_and_allow_project_defaults() {
        let original = json!({"free_mode":false,"verify_device":false,"description":"test","session_timeout":80,
            "custom":{"other":0,"allowed":false}});
        let edited = collect_settings(&original, |name| match name {
            "description" => "新描述".into(),
            "session_timeout" => String::new(),
            "verify_interval" => "15".into(),
            _ => text_value(&original[name]),
        })
        .expect("编辑设置");
        assert_eq!(edited["custom"], original["custom"]);
        assert_eq!(edited["verify_device"], false);
        assert_eq!(edited["description"], "新描述");
        assert!(edited.get("session_timeout").is_none());
        assert_eq!(edited["verify_interval"], 15);
        assert!(ends_sessions(&original, &edited));
        let mut other = original.clone();
        other["description"] = json!("new");
        assert!(!ends_sessions(&original, &other));
        other["verify_device"] = json!(true);
        assert!(ends_sessions(&original, &other));
    }

    #[test]
    fn action_fields_preserve_types_and_scope() {
        let mut block = json!({"kind":"form","label":"同步","action":"sync","fields":[
            {"name":"name","label":"名称","value":""},
            {"name":"count","label":"数量","value":0},
            {"name":"enabled","label":"启用","value":false}
        ]});
        validate_block(&block).expect("参数类型");
        let nested = json!({"kind":"group","blocks":[{"kind":"row","blocks":[block]}]});
        assert!(validate_forms(&[block.clone(), nested.clone()]).is_err());
        let first = form_id("a", &block);
        assert_ne!(first, form_id("b", &block));
        block["id"] = json!("other");
        assert_ne!(first, form_id("a", &block));
        validate_forms(&[block.clone(), nested]).expect("不同 id 的同名表单");
        block["fields"][1]["value"] = json!(-1);
        assert!(validate_block(&block).is_err());
        block["fields"][1]["value"] = json!(1);
        block["fields"][1]["name"] = json!("name");
        assert!(validate_block(&block).is_err());
        assert_eq!(number("数量", "0"), Ok(json!(0)));
        assert!(number("数量", "-1").is_err());
    }
}

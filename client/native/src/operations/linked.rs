use super::*;
use std::collections::HashSet;

pub(crate) fn validate_row_actions(block: &Value) -> Result<(), String> {
    let Some(actions) = block.get("actions") else {
        return Ok(());
    };
    for action in actions.as_array().ok_or("行操作须为数组")? {
        for name in ["label", "action"] {
            if action[name].as_str().is_none_or(|v| v.trim().is_empty()) {
                return Err("行操作缺少显示标签或操作名".into());
            }
        }
        for (name, binding) in action["input"].as_object().ok_or("行操作缺少参数绑定")? {
            if name.trim().is_empty()
                || !(binding == "$row.id"
                    || (block["kind"] == "sessions" && binding == "$row.license"))
            {
                return Err("行操作只能使用本行 ID 或会话关联的卡密 ID".into());
            }
        }
    }
    Ok(())
}

pub(super) fn check_summary(app: &Value, id: &Value) -> Result<(), String> {
    if &app["id"] != id
        || id.as_str().is_none_or(str::is_empty)
        || !app["revision"].is_u64()
        || !app["name"].is_string()
        || !app["enabled"].is_boolean()
        || !app["settings"].is_object()
    {
        return Err("服务器返回的软件信息不完整或与当前软件不符，请刷新".into());
    }
    Ok(())
}

pub(super) fn check_result(page: &str, result: &Value, request: &Value) -> Result<(), String> {
    if !result["after"].is_null()
        && (result["after"].as_str().is_none_or(str::is_empty)
            || result["after"] == request["input"]["after"])
    {
        return Err("分页位置无效，请重新查询".into());
    }
    let valid = match page {
        "modules" => result["manage"]
            .as_array()
            .is_some_and(|v| v.iter().all(Value::is_string)),
        "software" => overview::valid_page(result, &request["input"]),
        _ => result[if page == "data" { "rows" } else { "items" }]
            .as_array()
            .is_some_and(|rows| {
                rows.iter().all(|row| match page {
                    "licenses" => row["id"].is_string() && row["key"].is_string(),
                    "sessions" => row["id"].is_string() && row["online"].is_boolean(),
                    "devices" => row["device"].is_string() && row["license"].is_string(),
                    "audit" => row["action"].is_string() && row["time"].is_number(),
                    "data" => row["key"].is_string(),
                    "diagnostics" => row["message"].is_string(),
                    _ => false,
                })
            }),
    };
    if valid {
        Ok(())
    } else {
        Err(format!("{page} 响应缺少必要字段，请刷新或检查业务模块"))
    }
}

// 服务端的设备和活动列表使用不同游标。按卡密 ID 汇总，不能用设备名或 IP 推断归属。
pub(super) fn related_records(
    api: &Remote,
    page: &str,
    mut request: Value,
    mut result: Value,
    id: &str,
) -> Result<Value, String> {
    let mut items = Vec::new();
    let mut seen = HashSet::new();
    loop {
        check_result(page, &result, &request)?;
        if let Value::Array(rows) = result["items"].take() {
            items.extend(rows.into_iter().filter(|row| row["license"] == id));
        }
        let Some(after) = result["after"].as_str() else {
            break;
        };
        if !seen.insert(after.to_owned()) {
            return Err("关联记录分页位置重复".into());
        }
        request["input"]["after"] = json!(after);
        result = api.call("invoke", request.clone())?;
    }
    let mut merged = json!({});
    merged["items"] = Value::Array(items);
    Ok(merged)
}

fn dependencies<'a>(blocks: &'a [Value], out: &mut Vec<&'a str>) {
    for block in blocks {
        match block["kind"].as_str().unwrap_or_default() {
            "row" | "group" => {
                if let Some(children) = block["blocks"].as_array() {
                    dependencies(children, out)
                }
            }
            "action" | "form" | "modules" => out.push("modules"),
            "image" => {
                if let Some(path) = block["path"].as_str() {
                    out.push(path)
                }
            }
            "software" | "metrics" | "trend" | "distribution" | "details" => out.push("software"),
            kind @ ("licenses" | "sessions" | "devices" | "audit" | "data" | "diagnostics") => {
                out.push(kind);
                if block.get("actions").is_some() {
                    out.push("modules")
                }
            }
            _ => {}
        }
    }
}

impl Studio {
    pub(crate) fn load_visible(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.busy() {
            return;
        }
        let mut needs = Vec::new();
        for id in std::iter::once(&self.active).chain(
            self.comparison
                .as_ref()
                .filter(|_| !self.focused)
                .map(|(id, _)| id),
        ) {
            if let Some(page) = self.catalog.pages.iter().find(|p| p.id == *id) {
                dependencies(&page.blocks, &mut needs);
            }
        }
        if let Some(kind) = needs
            .iter()
            .find(|kind| !kind.starts_with("resources/") && !self.records.contains_key(**kind))
            .map(|s| s.to_string())
        {
            self.query(&kind, None, false, w, cx);
            return;
        }
        let pending: HashSet<_> = needs
            .into_iter()
            .filter(|path| path.starts_with("resources/") && !self.images.contains_key(*path))
            .map(str::to_owned)
            .collect();
        if !pending.is_empty() {
            let source = self.source.clone();
            self.run_named(
                "正在加载页面图片",
                w,
                cx,
                move || {
                    pending
                        .into_iter()
                        .map(|path| {
                            let format = studio::image_format(&path)
                                .ok_or_else(|| format!("不支持预览图片 {path}"))?;
                            let bytes = source
                                .image(&path)
                                .map_err(|e| format!("{path} 加载失败，{e}"))?;
                            Ok((path, std::sync::Arc::new(Image::from_bytes(format, bytes))))
                        })
                        .collect::<Result<Vec<_>, String>>()
                },
                |s, images, w, cx| {
                    s.images.extend(images);
                    s.load_visible(w, cx)
                },
            )
        }
    }

    pub(crate) fn invalidate_management(&mut self, keep: &str) {
        self.records
            .retain(|kind, _| kind == keep || kind == "data_read");
    }

    pub(super) fn refresh_page(&mut self, kind: &str, w: &mut Window, cx: &mut Context<Self>) {
        let cursor = self.records.get(kind).and_then(|r| r.cursor.clone());
        self.query(kind, cursor, false, w, cx)
    }

    pub(crate) fn refresh_software(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let Some(conn) = self.current.clone() else {
            return;
        };
        let id = self.app["id"].clone();
        self.run_named(
            "正在刷新软件",
            w,
            cx,
            move || {
                let result = conn.api.call("list", json!({"id":id}))?;
                let app = &result["apps"][0];
                check_summary(app, &id)?;
                Ok(app.clone())
            },
            |s, app, w, cx| {
                s.confirm = None;
                s.apply_summary(app, w, cx);
                s.invalidate_management("");
                s.reload(None, w, cx);
            },
        )
    }

    fn sync_local(&self, deleted: bool, cx: &mut Context<Self>) {
        let Some(conn) = self.current.as_ref() else {
            return;
        };
        let id = &self.app["id"];
        let mut desk = self.desk.borrow_mut();
        let same = |r: &Recent| r.url == conn.url && id == &r.id;
        let mut changed = false;
        if let Some(index) = desk.history.recent.iter().position(same) {
            if deleted {
                desk.history.recent.remove(index);
                changed = true
            } else if self.app["name"] != desk.history.recent[index].name {
                desk.history.recent[index].name = literal(&self.app["name"]);
                changed = true;
            }
        }
        let local = desk.local.as_ref().and_then(|v| v.upgrade());
        drop(desk);
        if changed {
            persist(&self.desk, cx)
        }
        if let Some(view) = local {
            view.update(cx, |s, cx| {
                if s.current
                    .as_ref()
                    .is_some_and(|other| other.url == conn.url)
                    && let Some(i) = s.apps.iter().position(|a| a["id"] == *id)
                {
                    if deleted {
                        s.apps.remove(i);
                    } else {
                        s.apps[i] = self.app.clone();
                    }
                    cx.notify();
                }
            })
        }
    }

    pub(crate) fn apply_summary(&mut self, app: Value, w: &mut Window, cx: &mut Context<Self>) {
        if let Err(e) = check_summary(&app, &self.app["id"]) {
            self.message = e;
            return;
        }
        let dirty = self.settings_dirty(cx);
        w.set_window_title(&format!("{} · TraaAuth", literal(&app["name"])));
        self.app = app;
        if !dirty {
            self.sync_settings(w, cx)
        }
        self.sync_local(false, cx);
    }

    pub(super) fn forget_software(&mut self, cx: &mut Context<Self>) {
        self.sync_local(true, cx)
    }

    pub(crate) fn search_data(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.busy() {
            return;
        }
        self.data_prefix = self.get("prefix", cx);
        self.records.remove("data");
        self.set("data_filter", String::new(), w, cx);
        self.query("data", None, true, w, cx);
    }
    pub(super) fn unbind_warning(&self) -> String {
        let settings = &self.app["settings"];
        let hours = literal(&settings["unbind_hours"]);
        match settings["unbind_policy"].as_str() {
            Some("add") => format!("有到期时间的卡密将增加 {hours} 小时。"),
            Some("subtract") => format!("有到期时间的卡密将扣减 {hours} 小时。"),
            Some("reset") => "将重置为未激活，清除全部绑定和首次绑定记录。".into(),
            _ => "有效期不变。".into(),
        }
    }
    pub(super) fn unbind_device(&mut self, row: &Value, cx: &mut Context<Self>) {
        let (Some(id), Some(device)) = (row["license"].as_str(), row["device"].as_str()) else {
            return;
        };
        if self.busy() || id.is_empty() || device.is_empty() {
            return;
        }
        let effect = row["unbind_effect"]
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| self.unbind_warning());
        self.confirm = Some(Request {
            op: "invoke".into(),
            label: format!("解绑设备「{device}」并结束该卡密的会话？{effect}"),
            params: json!({"id":self.app["id"],"revision":self.app["revision"],"action":"unbind","input":{"ids":[id],"device":device}}),
        });
        cx.notify();
    }

    pub(super) fn show_related(
        &mut self,
        kind: &str,
        card: Option<(String, String)>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.busy() {
            return;
        }
        let page = self.catalog.pages.iter().find(|page| {
            let mut needs = Vec::new();
            dependencies(&page.blocks, &mut needs);
            needs.contains(&kind)
        });
        let Some(page) = page.map(|p| p.id.clone()) else {
            self.message = "当前工作台未配置该列表".into();
            cx.notify();
            return;
        };
        if let Some((id, key)) = card {
            self.related
                .insert(kind.into(), (id, card_value(&json!({"key":key}), "/key")));
        } else {
            self.related.remove(kind);
        }
        self.records.remove(kind);
        self.set(&format!("{kind}_filter"), String::new(), w, cx);
        self.navigate(page, w, cx)
    }

    pub(super) fn registered(&self, action: &str) -> bool {
        self.records
            .get("modules")
            .and_then(|r| r.result["manage"].as_array())
            .is_some_and(|actions| actions.iter().any(|a| a == action))
    }

    pub(super) fn prepare_registered(
        &mut self,
        label: &str,
        action: &str,
        input: Value,
        cx: &mut Context<Self>,
    ) {
        if self.busy() {
            return;
        }
        self.confirm = None;
        if !self.registered(action) {
            self.message = "此软件未注册该管理操作，请刷新业务模块".into();
        } else {
            self.confirm = Some(Request {
                label: format!("确认执行「{label}」({action})？"),
                op: "invoke".into(),
                params: json!({"id":self.app["id"],"revision":self.app["revision"],"action":action,"input":input}),
            });
        }
        cx.notify();
    }

    pub(super) fn bound_actions(&self, block: &Value, row: &Value) -> Vec<(String, String, Value)> {
        block["actions"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|a| {
                let name = a["action"].as_str()?;
                if !self.registered(name) {
                    return None;
                }
                let mut input = json!({});
                for (key, binding) in a["input"].as_object()? {
                    let field = binding.as_str()?.strip_prefix("$row.")?;
                    input[key] = json!(row[field].as_str().filter(|s| !s.is_empty())?);
                }
                Some((literal(&a["label"]), name.to_owned(), input))
            })
            .collect()
    }
}

pub(super) fn row_menu(
    mut menu: PopupMenu,
    view: &WeakEntity<Studio>,
    actions: &[(String, String, Value)],
) -> PopupMenu {
    for (label, action, input) in actions {
        let (label, action, input) = (label.clone(), action.clone(), input.clone());
        let weak = view.clone();
        menu = menu.item(PopupMenuItem::new(label.clone()).on_click(move |_, _, cx| {
            if let Some(view) = weak.upgrade() {
                view.update(cx, |s, cx| {
                    s.prepare_registered(&label, &action, input.clone(), cx)
                });
            }
        }));
    }
    menu
}

#[cfg(test)]
mod tests {
    use super::{dependencies, validate_row_actions};
    use serde_json::json;
    #[test]
    fn row_bindings_are_identifiers_only() {
        for (kind, binding, valid) in [
            ("licenses", "$row.id", true),
            ("licenses", "$row.key", false),
            ("licenses", "$row.license", false),
            ("sessions", "$row.license", true),
            ("sessions", "$row.slot", false),
        ] {
            let block = json!({"kind":kind,"actions":[{"action":"custom","label":"操作","input":{"id":binding}}]});
            assert_eq!(validate_row_actions(&block).is_ok(), valid);
        }
    }
    #[test]
    fn combined_page_dependencies() {
        let blocks = [
            json!({"kind":"row","blocks":[{"kind":"licenses","actions":[]},{"kind":"metrics"},{"kind":"group","blocks":[{"kind":"data"}]}]}),
        ];
        let mut kinds = Vec::new();
        dependencies(&blocks, &mut kinds);
        assert_eq!(kinds, ["licenses", "modules", "software", "data"]);
    }
}

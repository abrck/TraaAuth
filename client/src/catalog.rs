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
            match kind {
                "credentials" if fields.len() == 2 && caption("label") => inputs += 1,
                "text" | "notice" if fields.len() == 2 && caption("text") => (),
                "row" | "group"
                    if (kind == "row" && fields.len() == 2)
                        || (kind == "group" && fields.len() == 3 && caption("title")) =>
                {
                    inputs += check(
                        block["blocks"].as_array().ok_or("缺少登录子项")?,
                        depth + 1,
                        count,
                    )?;
                }
                _ => return Err("登录界面包含不允许的组件或字段".into()),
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
    pub blocks: Arc<[Value]>,
    pub path: String,
}

impl Page {
    pub fn component(&self) -> &str {
        self.blocks[0]["kind"].as_str().expect("已校验页面组件")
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
    path: String,
}

fn valid_path(name: &str) -> bool {
    !name.contains(['\\', ':', '\0'])
        && name
            .split('/')
            .all(|s| !s.is_empty() && !s.starts_with('.'))
}

fn validate_blocks(blocks: &[Value], software: bool, ids: &HashSet<&str>) -> Result<(), String> {
    if blocks.is_empty() {
        return Err("页面缺少组件".into());
    }
    for block in blocks {
        let kind = block["kind"].as_str().ok_or("缺少组件类型")?;
        match kind {
            "row" | "group" => {
                validate_blocks(
                    block["blocks"].as_array().ok_or("缺少子组件")?,
                    software,
                    ids,
                )?;
            }
            "link" => {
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
            "explorer" | "preferences" | "text" | "notice" => {}
            "action" | "form" if software => {}
            "sessions" | "licenses" if software => crate::operations::validate_row_actions(block)?,
            "connection" | "app_tools" | "app_list" | "recent" if !software => {
                let fields: &[&str] = match kind {
                    "connection" => &["disconnect"],
                    "app_tools" => &["search", "create"],
                    "app_list" => &["open"],
                    _ => &["title"],
                };
                if fields
                    .iter()
                    .any(|k| block[*k].as_str().is_none_or(|v| v.trim().is_empty()))
                {
                    return Err("工作台控件缺少文案".into());
                }
            }
            "software" | "settings" | "modules" | "data" | "diagnostics" | "metrics"
            | "details" | "trend" | "distribution" | "devices" | "audit"
                if software => {}
            _ => return Err(format!("当前工作区未注册组件 {kind}")),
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
                path: String::new(),
                blocks: page.blocks.into(),
            }],
        ))
    }

    // 服务端已将界面源文件投影成导航和原生组件绑定。仅保留渲染需要的配置。
    pub fn runtime(
        data: Value,
        software: bool,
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
        if delta && (!software || known.is_none()) {
            return Err("缺少增量配置的基线，请重新连接".into());
        }
        let mut pages = Vec::with_capacity(navigation.len());
        for Navigation {
            id,
            label,
            group,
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
                blocks,
            });
        }
        let ids: HashSet<_> = pages.iter().map(|p| p.id.as_str()).collect();
        if !bindings.is_empty() || ids.len() != pages.len() || !ids.contains(home.as_str()) {
            return Err("工作台配置包含未知绑定、重复标识或无效首页".into());
        }
        for page in &pages {
            crate::operations::forms::validate_forms(&page.blocks)
                .map_err(|e| format!("{}：{e}", page.path))?;
            validate_blocks(&page.blocks, software, &ids)
                .map_err(|e| format!("{}：{e}", page.path))?;
        }
        if !software {
            let server = pages
                .iter()
                .find(|p| p.id == "servers")
                .ok_or("主工作台缺少服务器页面")?;
            for kind in ["connection", "app_tools", "app_list"] {
                if server.blocks.iter().filter(|b| b["kind"] == kind).count() != 1 {
                    return Err(format!("服务器页面需要唯一的 {kind} 组件"));
                }
            }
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

    #[test]
    fn server_workbench_and_commands() -> Result<(), String> {
        let entries = ["ui/App.json".to_owned()];
        let app = Catalog::runtime(server_config(), false, &entries, None, "v1".into())?;
        assert_eq!(app.home, "servers");
        assert_eq!(app.pages[0].component(), "connection");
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
        assert!(login(page(serde_json::json!([component]))).is_ok());
        for bad in [
            serde_json::json!([]),
            serde_json::json!([component, component]),
            serde_json::json!([{"kind":"credentials","label":"连接","url":"other"}]),
            serde_json::json!([component,{"kind":"form"}]),
            serde_json::json!([component,{"kind":"image","path":"some"}]),
        ] {
            assert!(login(page(bad)).is_err());
        }
    }

    #[test]
    fn interleaved_groups_keep_first_seen_order() {
        assert_eq!(
            groups(["B", "A", "B"].into_iter()),
            [("B".into(), vec![0, 2]), ("A".into(), vec![1])]
        );
    }

    fn server_config() -> Value {
        serde_json::json!({
            "home":"servers","delta":false,
            "navigation":[{"id":"servers","label":"服务器","group":"工作台","path":"ui/App.json"}],
            "bindings":{"servers":[{"kind": "connection", "disconnect": "断开连接"}, {"kind": "app_tools", "search": "搜索软件", "create": "新建软件"}, {"kind": "app_list", "open": "转到软件"}]}
        })
    }

    #[test]
    fn runtime_requires_a_named_group_and_rejects_page_source() {
        let entries = ["ui/App.json".to_owned()];
        let mut config = server_config();
        config["navigation"][0]["group"] = " ".into();
        assert!(Catalog::runtime(config, false, &entries, None, "1".into()).is_err());
        let mut config = server_config();
        config["contents"] = serde_json::json!({"ui/App.json":"{}"});
        assert!(Catalog::runtime(config, false, &entries, None, "1".into()).is_err());
    }

    #[test]
    fn software_delta_keeps_only_current_bindings() -> Result<(), String> {
        let entries = ["ui/App.json".to_owned(), "ui/List.json".to_owned()];
        let mut config = serde_json::json!({
            "home":"cards","delta":false,
            "navigation":[{"id":"cards","label":"卡密","group":"管理","path":entries[1]}],
            "bindings":{"cards":[{"kind":"licenses"}]}
        });
        let old = Catalog::runtime(config.clone(), true, &entries, None, "1".into())?;
        config["delta"] = true.into();
        config["bindings"] = serde_json::json!({});
        let updated = Catalog::runtime(config.clone(), true, &entries, Some(&old), "2".into())?;
        assert!(Arc::ptr_eq(&old.pages[0].blocks, &updated.pages[0].blocks));
        config["navigation"][0]["path"] = entries[0].clone().into();
        assert!(Catalog::runtime(config, true, &entries, Some(&old), "2".into()).is_err());
        Ok(())
    }

    #[test]
    fn invalid_configuration_cannot_reference_another_scope() {
        let mut config = server_config();
        config["navigation"][0]["path"] = "ui/../App.json".into();
        let entries = ["ui/../App.json".to_owned()];
        assert!(Catalog::runtime(config, false, &entries, None, "1".into()).is_err());
    }
}

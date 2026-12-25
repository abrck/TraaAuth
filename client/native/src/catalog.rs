use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::{env, fs};

use mlua::{Lua, LuaSerdeExt};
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

#[derive(Default)]
pub struct Catalog {
    pub home: String,
    pub pages: Vec<Page>,
    pub groups: Groups,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Page {
    pub id: String,
    pub label: String,
    pub group: String,
    pub blocks: Vec<Value>,
    #[serde(skip)]
    pub path: String,
}

impl Page {
    pub fn component(&self) -> &str {
        self.blocks[0]["kind"].as_str().expect("已校验页面组件")
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    home: String,
    pages: Vec<Value>,
}

pub fn workspace_root() -> PathBuf {
    let project = Path::new(env!("CARGO_MANIFEST_DIR"));
    let exe = env::current_exe().expect("无法确定客户端所在目录");
    let dir = exe.parent().expect("客户端路径缺少父目录");
    if cfg!(test) || dir.parent() == Some(project.join("target").as_path()) {
        project.join("workspace")
    } else {
        dir.join("workspace")
    }
}

fn read_local(base: &Path, rel: &str) -> Result<String, String> {
    let path = base.join(rel);
    let checked = path.canonicalize().map_err(|e| format!("{rel}：{e}"))?;
    if !checked.starts_with(base) {
        return Err(format!("{rel} 不在工作区内"));
    }
    fs::read_to_string(checked).map_err(|e| format!("{rel}：{e}"))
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
            "servers" | "manual" if !software => {}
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
            home,
            pages,
            groups,
        }
    }

    pub fn maintenance() -> Self {
        Self::new(
            "resources".into(),
            vec![Page {
                id: "resources".into(),
                label: "服务器资源".into(),
                group: "维护".into(),
                path: String::new(),
                blocks: vec![serde_json::json!({"kind":"explorer"})],
            }],
        )
    }

    pub fn local(base: &Path) -> Result<Self, String> {
        Self::load("src", |path| read_local(base, path))
    }

    pub fn software(files: &HashMap<String, String>) -> Result<Self, String> {
        Self::load("frontend/native", |path| {
            files.get(path).ok_or_else(|| format!("找不到 {path}"))
        })
    }

    fn load<T: AsRef<str>>(
        folder: &str,
        read: impl Fn(&str) -> Result<T, String>,
    ) -> Result<Self, String> {
        let entry = format!("{folder}/App.json");
        let manifest: Manifest =
            serde_json::from_str(read(&entry)?.as_ref()).map_err(|e| format!("{entry}：{e}"))?;
        let software = folder == "frontend/native";
        let mut pages = Vec::with_capacity(manifest.pages.len());
        for item in manifest.pages {
            let (source, mut page): (String, Page) = match item {
                Value::String(name) => {
                    if !name.ends_with(".json") || !valid_path(&name) {
                        return Err(format!("{entry} 页面路径无效：{name}"));
                    }
                    let path = format!("{folder}/{name}");
                    let page = serde_json::from_str(read(&path)?.as_ref())
                        .map_err(|e| format!("{path}：{e}"))?;
                    (path, page)
                }
                value => (
                    entry.clone(),
                    serde_json::from_value(value).map_err(|e| format!("{entry}：{e}"))?,
                ),
            };
            if page.id.is_empty()
                || !page
                    .id
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'-')
                || page.label.trim().is_empty()
            {
                return Err(format!("{source} 页面标识或名称无效"));
            }
            if page.group.trim().is_empty() {
                return Err(format!("{source} 页面 {} 缺少导航分组 group", page.id));
            }
            page.path = source;
            pages.push(page);
        }
        let ids: HashSet<_> = pages.iter().map(|p| p.id.as_str()).collect();
        if ids.len() != pages.len() || !ids.contains(manifest.home.as_str()) {
            return Err(format!("{entry} 页面标识重复或首页不存在"));
        }
        for page in &pages {
            crate::operations::forms::validate_forms(&page.blocks)
                .map_err(|e| format!("{}：{e}", page.path))?;
            validate_blocks(&page.blocks, software, &ids)
                .map_err(|e| format!("{}：{e}", page.path))?;
        }
        Ok(Self::new(manifest.home, pages))
    }
}

#[derive(Deserialize)]
pub struct Command {
    pub id: String,
    pub title: String,
    pub keys: String,
    pub menu: String,
}

#[derive(Default)]
pub struct Commands {
    pub items: Vec<Command>,
    pub menus: Groups,
}

pub fn commands(base: &Path) -> Result<Commands, String> {
    let lua = Lua::new_with(
        mlua::StdLib::TABLE | mlua::StdLib::STRING | mlua::StdLib::MATH,
        mlua::LuaOptions::default(),
    )
    .map_err(|e| e.to_string())?;
    let scope = lua.create_table().map_err(|e| e.to_string())?;
    for key in [
        "assert", "ipairs", "pairs", "type", "table", "math", "string", "tostring", "tonumber",
    ] {
        let value = lua
            .globals()
            .get::<mlua::Value>(key)
            .map_err(|e| e.to_string())?;
        scope.set(key, value).map_err(|e| e.to_string())?;
    }
    let main = "lua/commands.lua";
    let data = lua
        .load(read_local(base, main)?)
        .set_name(main)
        .set_mode(mlua::chunk::ChunkMode::Text)
        .set_environment(scope)
        .eval::<mlua::Value>()
        .map_err(|e| e.to_string())?;
    let commands: Vec<Command> = lua.from_value(data).map_err(|e| e.to_string())?;
    let mut ids = HashSet::new();
    let mut bindings = HashSet::new();
    for c in &commands {
        if c.menu.trim().is_empty()
            || c.title.trim().is_empty()
            || c.id.is_empty()
            || !ids.insert(&c.id)
            || (!c.keys.is_empty() && !bindings.insert(c.keys.to_ascii_lowercase()))
        {
            return Err(format!("{main} 命令无效或快捷键重复：{}", c.id));
        }
    }
    let menus = groups(commands.iter().map(|c| c.menu.as_str()));
    Ok(Commands {
        items: commands,
        menus,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packaged_workspace_resolves_pages_and_keymap() -> Result<(), String> {
        let root = workspace_root().canonicalize().map_err(|e| e.to_string())?;
        let catalog = Catalog::local(&root)?;
        assert_eq!(catalog.home, "servers");
        assert!(
            catalog
                .pages
                .iter()
                .any(|page| page.component() == "explorer")
        );
        assert!(
            commands(&root)?
                .items
                .iter()
                .any(|cmd| cmd.id == "refresh" && cmd.keys == "ctrl-r")
        );
        Ok(())
    }

    #[test]
    fn interleaved_groups_keep_first_seen_order() {
        assert_eq!(
            groups(["B", "A", "B"].into_iter()),
            [("B".into(), vec![0, 2]), ("A".into(), vec![1])]
        );
    }

    #[test]
    fn page_requires_a_named_group() {
        let mut page =
            serde_json::json!({"id":"servers","label":"服务器","blocks":[{"kind":"servers"}]});
        for group in [None, Some(" ")] {
            if let Some(name) = group {
                page["group"] = name.into();
            }
            let result = Catalog::load("src", |_| {
                Ok(serde_json::json!({"home":"servers","pages":[page]}).to_string())
            });
            assert!(result.is_err_and(|e| e.contains("group")));
        }
    }

    #[test]
    fn software_page_replacement_is_scoped_to_its_source() -> Result<(), String> {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../server/native");
        let mut files = HashMap::new();
        for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            if entry.path().extension().is_some_and(|ext| ext == "json") {
                files.insert(
                    format!("frontend/native/{}", entry.file_name().to_string_lossy()),
                    fs::read_to_string(entry.path()).map_err(|e| e.to_string())?,
                );
            }
        }
        let original = Catalog::software(&files)?;
        assert_eq!(original.pages.len(), 10);
        let source = "frontend/native/Licenses.json";
        let mut replacement = files.clone();
        replacement.insert(source.into(), files[source].replace("卡密管理", "授权列表"));
        let updated = Catalog::software(&replacement)?;
        assert!(
            updated
                .pages
                .iter()
                .any(|p| p.path == source && p.label == "授权列表")
        );
        assert!(
            original
                .pages
                .iter()
                .any(|p| p.path == source && p.label == "卡密管理")
        );
        replacement.remove(source);
        assert!(Catalog::software(&replacement).is_err());
        Ok(())
    }

    #[test]
    fn invalid_manifest_cannot_read_outside_its_scope() {
        let result = Catalog::load("src", |path| {
            assert_eq!(path, "src/App.json");
            Ok(serde_json::json!({"home":"outside","pages":["../outside.json"]}).to_string())
        });
        assert!(result.is_err());
    }
}

use crate::{
    catalog::{self, Catalog, Commands},
    remote::Remote,
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};

#[derive(Clone, PartialEq, Eq)]
pub struct Connection {
    pub url: String,
    pub api: Remote,
}

#[derive(Clone, PartialEq, Eq)]
pub enum Workspace {
    Disconnected,
    Workbench(Connection),
    Cloud(Connection, String),
    Maintenance(Connection),
}

fn visible(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    !name.trim().is_empty()
        && !name.starts_with('.')
        && !name.starts_with("id_")
        && !name.ends_with([' ', '.'])
        && !name
            .chars()
            .any(|c| c.is_control() || "/\\:*?\"<>|".contains(c))
        && ![".pem", ".key", ".p12", ".pfx"]
            .iter()
            .any(|ext| name.ends_with(ext))
}

fn check(path: &str) -> Result<(), String> {
    if !path.is_empty()
        && !path
            .strip_suffix('/')
            .unwrap_or(path)
            .split('/')
            .all(visible)
    {
        return Err("无效或受保护的资源路径".into());
    }
    Ok(())
}

const MAX_RESOURCE_BYTES: u64 = 8 * 1024 * 1024;

// 保护入口禁止移动或删除，仍可按独立的写入清单保存原文。
pub(crate) struct MaintenanceAccess {
    directories: Vec<String>,
    files: std::collections::HashSet<String>,
    protected: std::collections::HashSet<String>,
}

impl MaintenanceAccess {
    fn parse(snapshot: &Value) -> Result<Self, String> {
        let paths = |field: &str| {
            snapshot[field]
                .as_array()
                .ok_or("缺少维护范围")?
                .iter()
                .map(|item| {
                    let path = item
                        .as_str()
                        .and_then(|p| p.strip_prefix('/'))
                        .filter(|p| !p.is_empty())
                        .ok_or("维护范围格式无效")?;
                    check(path)?;
                    Ok(path.to_owned())
                })
                .collect::<Result<Vec<_>, String>>()
        };
        let directories = paths("writable")?;
        if directories.iter().any(|p| !p.ends_with('/')) {
            return Err("可写目录格式无效".into());
        }
        Ok(Self {
            directories,
            files: paths("writableFiles")?.into_iter().collect(),
            protected: paths("protected")?.into_iter().collect(),
        })
    }

    pub(crate) fn writable(&self, path: &str) -> bool {
        self.files.contains(path) || self.directories.iter().any(|root| path.starts_with(root))
    }

    pub(crate) fn movable(&self, path: &str) -> bool {
        self.writable(path) && !self.protected.contains(path)
    }
}

pub(crate) struct SavedFile {
    pub text: String,
    pub app: Option<Value>,
    pub effect: Option<&'static str>,
}

pub struct Files {
    pub(crate) access: Option<MaintenanceAccess>,
    pub entries: Vec<String>,
    pub catalog: Result<Catalog, String>,
}

pub struct Snapshot {
    pub files: Option<Files>,
    pub commands: Option<Result<Commands, String>>,
    pub project_error: Option<String>,
}

pub fn parent_dir(path: &str) -> &str {
    let path = path.trim_end_matches('/');
    path.rfind('/').map_or("", |index| &path[..=index])
}

pub struct Import {
    pub path: String,
    file: PathBuf,
    expected: Option<String>,
}

impl Import {
    pub fn replaces_file(&self) -> bool {
        self.expected.is_some()
    }
}

fn write_file(file: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut temp = tempfile::NamedTempFile::new_in(file.parent().ok_or("缺少目标目录")?)
        .map_err(|e| e.to_string())?;
    temp.write_all(bytes).map_err(|e| e.to_string())?;
    // 保存对话框已确认覆盖，这里原子替换目标文件。
    temp.persist(file)
        .map_err(|e| format!("写入导出文件失败，{}", e.error))?;
    Ok(())
}

impl Workspace {
    pub fn connection(&self) -> Option<&Connection> {
        match self {
            Self::Disconnected => None,
            Self::Workbench(conn) | Self::Cloud(conn, _) | Self::Maintenance(conn) => Some(conn),
        }
    }

    fn remote_path(&self, path: &str) -> String {
        match self {
            Self::Cloud(_, id) => format!("/resources/{id}/{path}"),
            Self::Maintenance(_) => format!("/{path}"),
            Self::Workbench(_) => format!("/workbench/{path}"),
            Self::Disconnected => String::new(),
        }
    }

    fn request(&self, op: &str, mut params: Value) -> Result<Value, String> {
        match self {
            Self::Cloud(conn, id) => {
                params["id"] = json!(id);
                conn.api.call(op, params)
            }
            Self::Maintenance(conn) => conn.api.maintenance(op, params),
            Self::Workbench(conn) => conn.api.workbench(op, params),
            Self::Disconnected => Err("请先连接服务器".into()),
        }
    }

    fn check_scope(&self, snapshot: &Value) -> Result<(), String> {
        let matches = match self {
            Self::Workbench(_) => snapshot["workbench"] == true,
            Self::Cloud(_, id) => snapshot["software"] == id.as_str(),
            Self::Maintenance(_) => snapshot["maintenance"] == true,
            Self::Disconnected => false,
        };
        let scopes = ["workbench", "software", "maintenance"];
        if !matches
            || scopes
                .iter()
                .filter(|key| snapshot.get(**key).is_some())
                .count()
                != 1
        {
            return Err("工作区与当前窗口不匹配，请检查服务端版本".into());
        }
        Ok(())
    }

    fn saved_app(&self, path: &str, result: &Value) -> Result<Option<Value>, String> {
        if result["path"] != self.remote_path(path) {
            return Err("保存结果路径不匹配，请刷新工作区".into());
        }
        if let Self::Cloud(_, id) = self
            && path == "backend/main.lua"
        {
            let app = &result["app"];
            crate::remote::check_summary(app, &json!(id))?;
            return Ok(Some(app.clone()));
        }
        Ok(None)
    }

    #[cfg(test)]
    pub fn entries(&self) -> Result<Vec<String>, String> {
        Ok(self.snapshot(None)?.files.ok_or("缺少资源清单")?.entries)
    }

    pub fn snapshot(&self, known: Option<&Catalog>) -> Result<Snapshot, String> {
        let args = known.map_or_else(
            || json!({}),
            |cache| json!({"version":cache.version,"incremental":true,"include_commands":true}),
        );
        let mut snapshot = self.request("runtime_config", args)?;
        if snapshot.get("contents").is_some() {
            return Err("运行配置意外包含文件原文，请检查服务器版本".into());
        }
        self.check_scope(&snapshot)?;
        let software = match self {
            Self::Workbench(_) => Some(false),
            Self::Cloud(..) => Some(true),
            Self::Maintenance(_) => None,
            Self::Disconnected => return Err("请先连接服务器".into()),
        };
        let prefix = self.remote_path("");
        let project_error = snapshot["project_error"].as_str().map(str::to_owned);
        let version = if software.is_some() {
            snapshot["version"]
                .as_str()
                .filter(|v| !v.is_empty())
                .ok_or("工作区缺少版本")?
                .to_owned()
        } else {
            String::new()
        };
        let unchanged =
            known.is_some_and(|old| old.version == version) && snapshot.get("entries").is_none();
        let commands = if let Some(error) = snapshot["command_error"].as_str() {
            Some(Err(format!("主工作台命令加载失败，{error}")))
        } else if unchanged && !snapshot["commands"].is_array() {
            None
        } else {
            Some(
                catalog::commands(snapshot["commands"].take()).and_then(|mut commands| {
                    let brand = snapshot["brand"]
                        .as_str()
                        .filter(|s| {
                            !s.trim().is_empty()
                                && s.len() <= 96
                                && !s.chars().any(char::is_control)
                        })
                        .ok_or("缺少有效的工作台品牌名称")?;
                    commands.brand = brand.to_owned();
                    Ok(commands)
                }),
            )
        };
        if unchanged {
            return Ok(Snapshot {
                files: None,
                commands,
                project_error,
            });
        }
        let mut entries = Vec::new();
        for item in snapshot["entries"].as_array().ok_or("缺少资源列表")? {
            let path = item
                .as_str()
                .and_then(|p| p.strip_prefix(&prefix))
                .ok_or("资源不属于当前工作区")?;
            if !path.is_empty() {
                check(path)?;
                entries.push(path.to_owned());
            }
        }
        entries.sort_unstable();
        if entries.windows(2).any(|pair| pair[0] == pair[1]) {
            return Err("服务器返回了重复的资源路径".into());
        }
        let catalog = if let Some(issue) = snapshot["page_error"].as_str() {
            Err(issue.to_owned())
        } else if software.is_some() {
            Catalog::runtime(snapshot["config"].take(), &entries, known, version)
        } else {
            Catalog::maintenance(snapshot["page"].take())
        };
        let access = if matches!(self, Self::Maintenance(_)) {
            Some(MaintenanceAccess::parse(&snapshot)?)
        } else {
            None
        };
        let files = Files {
            access,
            entries,
            catalog,
        };
        Ok(Snapshot {
            files: Some(files),
            commands,
            project_error,
        })
    }

    fn read_resource(&self, path: &str, binary: bool) -> Result<Value, String> {
        check(path)?;
        let remote = self.remote_path(path);
        let result = self.request("read_resource", json!({"path":remote,"binary":binary}))?;
        if result["path"] != remote {
            return Err("读取结果与请求的资源路径不一致，请刷新工作区".into());
        }
        Ok(result)
    }

    pub fn read(&self, path: &str) -> Result<String, String> {
        let result = self.read_resource(path, false)?;
        if result["large"] == true {
            return Err("超过 8 MiB 的文件不支持文本编辑".into());
        }
        let text = result["text"]
            .as_str()
            .ok_or_else(|| "资源无法作为文本编辑".to_owned())?;
        // 保存请求同时携带原文和修改稿；打开前就拒绝保存必然超限的文件，避免改完无法保存。
        let payload = json!({
            "path": self.remote_path(path),
            "expected": text,
            "source": text,
        });
        if !crate::remote::request_fits("save_source", &payload) {
            return Err("文件过大，无法在编辑器中保存：保存时需同时发送原文和修改稿，单次请求上限 512 KiB，请先导出到本地编辑".into());
        }
        Ok(text.to_owned())
    }

    pub fn create(&self, parent: &str, name: &str, folder: bool) -> Result<String, String> {
        check(parent)?;
        if !visible(name) || (!parent.is_empty() && !parent.ends_with('/')) {
            return Err("目录或资源名称无效".into());
        }
        let path = format!("{parent}{name}{}", if folder { "/" } else { "" });
        let result = self.request(
            "create_source",
            json!({"parent":self.remote_path(parent),"name":name,"folder":folder}),
        )?;
        if result["path"] != self.remote_path(&path) {
            return Err("创建结果路径不匹配".into());
        }
        Ok(path)
    }

    pub fn save(&self, path: &str, expected: &str, source: &str) -> Result<SavedFile, String> {
        check(path)?;
        if source.contains('\0') {
            return Err("无法保存含空字符的文本".into());
        }
        let mut text = source.replace("\r\n", "\n");
        if expected.contains("\r\n") {
            text = text.replace('\n', "\r\n");
        }
        let payload = json!({"path":self.remote_path(path),"expected":expected,"source":text});
        if !crate::remote::request_fits("save_source", &payload) {
            return Err(
                "保存内容超过单次请求上限（512 KiB，含原文与修改稿），请减小文件后保存".into(),
            );
        }
        let result = self.request("save_source", payload)?;
        let app = self.saved_app(path, &result)?;
        let effect =
            matches!(self, Self::Maintenance(_)).then(|| match result["effect"].as_str() {
                Some("client_build") => "已保存原生源码，构建并发布桌面包后生效",
                Some("new") => "已保存模板，仅影响之后创建的软件",
                Some("restart") => "已保存核心文件，重启服务后生效",
                Some("rebuild") => "已保存核心文件，重建镜像并部署后生效",
                _ => "已保存，请向管理员核对生效方式",
            });
        Ok(SavedFile { text, app, effect })
    }

    // 先收集路径和覆盖标记，用户确认后再逐个读取文件，避免把整个目录装入内存。
    pub fn plan_import(
        &self,
        parent: &str,
        paths: &[PathBuf],
    ) -> Result<(Vec<Import>, usize), String> {
        check(parent)?;
        if !parent.is_empty() && !parent.ends_with('/') {
            return Err("请选择导入目录".into());
        }
        let mut imports = Vec::new();
        let mut skipped = 0;
        let mut seen = std::collections::HashSet::new();
        let mut remote_dirs = std::collections::HashSet::new();
        if matches!(self, Self::Maintenance(_) | Self::Disconnected) {
            return Err("请先连接主工作台或软件后导入".into());
        }
        let mut snapshot = self.request("runtime_config", json!({"index_only":true}))?;
        self.check_scope(&snapshot)?;
        if !snapshot["stamps"].is_object() {
            return Err("无法核对当前工作台的文件标记".into());
        }
        let prefix = self.remote_path("");
        for entry in snapshot["entries"].as_array().ok_or("缺少工作台目录")? {
            let path = entry
                .as_str()
                .filter(|p| p.starts_with(&prefix))
                .ok_or("目录项不属于当前工作区")?;
            if path.ends_with('/') {
                remote_dirs.insert(path.to_owned());
            }
        }
        let stamps = snapshot["stamps"].take();
        for path in paths {
            let from = path.parent().ok_or("不能导入磁盘根目录")?;
            if path
                .symlink_metadata()
                .map_err(|e| e.to_string())?
                .is_symlink()
            {
                skipped += 1;
                continue;
            }
            let entries = walkdir::WalkDir::new(path)
                .sort_by_file_name()
                .into_iter()
                .filter_entry(|entry| {
                    let allowed = entry.file_name().to_str().is_some_and(visible)
                        && (entry.file_type().is_file() || entry.file_type().is_dir());
                    if !allowed {
                        skipped += 1;
                    }
                    allowed
                });
            for item in entries {
                let entry = item.map_err(|e| e.to_string())?;
                let relative = entry.path().strip_prefix(from).map_err(|e| e.to_string())?;
                let mut name = parent.to_owned();
                for part in relative.iter() {
                    name.push_str(part.to_str().ok_or("无效的文件名")?);
                    name.push('/');
                }
                if !seen.insert(name.clone()) {
                    return Err(format!("重复的导入目标 {name}"));
                }
                let folder = entry.file_type().is_dir();
                if !folder {
                    name.pop();
                    if entry.metadata().map_err(|e| e.to_string())?.len() > MAX_RESOURCE_BYTES {
                        return Err(format!("{name} 超过 8 MiB，未导入"));
                    }
                }
                let expected = {
                    let key = self.remote_path(&name);
                    if folder && remote_dirs.contains(&key) {
                        continue;
                    }
                    if folder && stamps.get(key.trim_end_matches('/')).is_some()
                        || !folder && remote_dirs.contains(&format!("{key}/"))
                    {
                        return Err(format!("{name} 与已有文件类型冲突"));
                    }
                    stamps
                        .get(&key)
                        .map(|stamp| stamp.as_str().map(str::to_owned).ok_or("文件标记无效"))
                        .transpose()?
                };
                imports.push(Import {
                    path: name,
                    file: entry.path().to_owned(),
                    expected,
                });
            }
        }
        order_imports(&mut imports);
        Ok((imports, skipped))
    }

    pub fn import(&self, item: &Import) -> Result<Option<Value>, String> {
        let path = &item.path;
        let parent = parent_dir(path);
        let name = path[parent.len()..].trim_end_matches('/');
        if path.ends_with('/') {
            self.create(parent, name, true)?;
            return Ok(None);
        }
        check(path)?;
        let meta = item.file.symlink_metadata().map_err(|e| e.to_string())?;
        if !meta.is_file() || meta.len() > MAX_RESOURCE_BYTES {
            return Err("请选择不超过 8 MiB 的普通文件".into());
        }
        let bytes = fs::read(&item.file).map_err(|e| e.to_string())?;
        if !matches!(self, Self::Workbench(_) | Self::Cloud(..)) {
            return Err("当前窗口不支持导入".into());
        }
        let mut data = json!({"path":self.remote_path(path),"size":bytes.len()});
        if let Some(expected) = &item.expected {
            data["expected"] = json!(expected);
        }
        // 空文件也必须发一次，只有最终响应带有已落盘的路径。
        let mut offset = 0;
        loop {
            let end = (offset + 256 * 1024).min(bytes.len());
            let mut chunk = data.clone();
            chunk["offset"] = json!(offset);
            chunk["source"] = Value::String(STANDARD.encode(&bytes[offset..end]));
            let response = self.request("import_resource", chunk)?;
            if end == bytes.len() {
                return self.saved_app(path, &response);
            }
            if response["offset"] != end
                || response["transfer"].as_str().is_none_or(str::is_empty)
                || (offset != 0 && response["transfer"] != data["transfer"])
            {
                return Err("上传进度与当前文件不符，请重新导入".into());
            }
            data["transfer"] = response["transfer"].clone();
            offset = end;
        }
    }

    pub fn export_file(&self, path: &str, destination: &Path) -> Result<(), String> {
        write_file(destination, &self.read_binary(path)?)
    }

    pub fn read_binary(&self, path: &str) -> Result<Vec<u8>, String> {
        let res = self.read_resource(path, true)?;
        let bytes = STANDARD
            .decode(res["source"].as_str().ok_or("缺少文件内容")?)
            .map_err(|e| e.to_string())?;
        if bytes.len() as u64 > MAX_RESOURCE_BYTES {
            return Err("文件超过 8 MiB".into());
        }
        Ok(bytes)
    }
    pub fn change(&self, path: &str, new_name: Option<&str>) -> Result<(), String> {
        self.relocate(path, parent_dir(path), new_name)
    }

    pub fn move_to(&self, path: &str, parent: &str) -> Result<(), String> {
        let name = path
            .trim_end_matches('/')
            .rsplit('/')
            .next()
            .ok_or("缺少资源名称")?;
        self.relocate(path, parent, Some(name))
    }

    fn relocate(&self, path: &str, parent: &str, new_name: Option<&str>) -> Result<(), String> {
        check(path)?;
        check(parent)?;
        if path.is_empty() || new_name.is_some_and(|n| !visible(n)) {
            return Err("无效的资源名称".into());
        }
        if !parent.is_empty() && !parent.ends_with('/')
            || path.ends_with('/') && parent.starts_with(path)
        {
            return Err("请选择目标目录，不能移入自身或子目录".into());
        }
        let root = self.remote_path("");
        let mut data = json!({"path":format!("{root}{path}")});
        let op = if let Some(name) = new_name {
            data["name"] = json!(name);
            data["parent"] = json!(format!("{root}{parent}"));
            "move_source"
        } else {
            "delete_source"
        };
        let saved = self.request(op, data)?;
        let expected = if let Some(name) = new_name {
            format!(
                "{root}{parent}{name}{}",
                if path.ends_with('/') { "/" } else { "" }
            )
        } else {
            format!("{root}{path}")
        };
        if saved["path"] != expected {
            return Err("资源变更结果与请求路径不一致，请刷新目录".into());
        }
        Ok(())
    }
}

// 入口文件依赖同目录新增的页面与模块；先传依赖、入口最后提交，避免逐文件校验在入口处中断。
fn entry_file(path: &str) -> bool {
    path == "ui/App.json"
        || path == "backend/main.lua"
        || path.ends_with("/ui/App.json")
        || path.ends_with("/backend/main.lua")
}

fn order_imports(imports: &mut [Import]) {
    imports.sort_by_key(|item| entry_file(&item.path));
}

#[test]
fn disconnected_has_no_local_files() {
    let ws = Workspace::Disconnected;
    assert!(ws.snapshot(None).is_err());
    assert!(ws.read("ui/App.json").is_err());
    assert!(ws.save("commands/main.lua", "", "text").is_err());
    assert!(ws.create("", "draft.txt", false).is_err());
    assert!(ws.change("draft.txt", None).is_err());
    for invalid in ["../x", "file/../x", "a/.env", "a/id_demo", "root/user.key"] {
        assert!(check(invalid).is_err());
    }
    assert!(check("资源/普通文件.unknown").is_ok());
}

#[test]
fn entry_files_are_imported_after_their_dependencies() {
    let item = |path: &str| Import {
        path: path.into(),
        file: PathBuf::from("unused"),
        expected: None,
    };
    let mut imports = vec![
        item("ui/"),
        item("ui/App.json"),
        item("ui/Overview.json"),
        item("backend/main.lua"),
        item("backend/helper.lua"),
    ];
    order_imports(&mut imports);
    let paths: Vec<&str> = imports.iter().map(|item| item.path.as_str()).collect();
    assert_eq!(
        paths,
        [
            "ui/",
            "ui/Overview.json",
            "backend/helper.lua",
            "ui/App.json",
            "backend/main.lua"
        ]
    );
}

#[test]
fn oversized_text_save_is_rejected_before_network() -> Result<(), String> {
    let url = "127.0.0.1:18080".to_string();
    let api = Remote::new(&url, "test")?;
    let ws = Workspace::Workbench(Connection { url, api });
    let large = "x".repeat(300 * 1024);
    let error = ws
        .save("notes.txt", &large, &large)
        .err()
        .expect("超限文本");
    assert!(error.contains("512 KiB"), "{error}");
    Ok(())
}

#[test]
fn write_file_replaces_existing_destination() -> Result<(), String> {
    let dir = tempfile::tempdir_in(".").map_err(|e| e.to_string())?;
    let dest = dir.path().join("导出.bin");
    fs::write(&dest, b"old").map_err(|e| e.to_string())?;
    write_file(&dest, b"new")?;
    assert_eq!(fs::read(&dest).map_err(|e| e.to_string())?, b"new");
    Ok(())
}

#[cfg(test)]
pub(crate) fn verify_transfers(ws: &Workspace) -> Result<(), String> {
    let tmp = tempfile::tempdir_in(".").map_err(|e| e.to_string())?;
    let input = tmp.path().join("sample-transfer");
    fs::create_dir_all(input.join("empty")).map_err(|e| e.to_string())?;
    let bytes = vec![0u8; 256 * 1024 + 1];
    fs::write(input.join("image.bin"), &bytes).map_err(|e| e.to_string())?;
    for name in ["blank.txt", ".env", "id_test", "credential.pem"] {
        fs::File::create_new(input.join(name)).map_err(|e| e.to_string())?;
    }
    let (imports, skipped) = ws.plan_import("", std::slice::from_ref(&input))?;
    assert_eq!(skipped, 3);
    assert_eq!(imports.len(), 4);
    for item in &imports {
        assert!(!item.replaces_file());
        ws.import(item)?;
    }
    assert!(ws.entries()?.iter().any(|f| f == "sample-transfer/empty/"));
    assert_eq!(ws.read("sample-transfer/blank.txt")?, "");
    let dest = tmp.path().join("saved.bin");
    ws.export_file("sample-transfer/image.bin", &dest)?;
    assert_eq!(fs::read(&dest).map_err(|e| e.to_string())?, bytes);
    fs::write(&dest, "旧内容").map_err(|e| e.to_string())?;
    ws.export_file("sample-transfer/image.bin", &dest)?;
    assert_eq!(fs::read(&dest).map_err(|e| e.to_string())?, bytes);
    let (same, _) = ws.plan_import("", &[input])?;
    assert_eq!(same.len(), 2);
    assert!(same.iter().all(Import::replaces_file));
    let blank = same
        .iter()
        .find(|f| f.path.ends_with("blank.txt"))
        .ok_or("覆盖清单缺少文件")?;
    ws.save(&blank.path, "", "new")?;
    assert!(ws.import(blank).is_err());
    assert_eq!(ws.read(&blank.path)?, "new");
    assert!(
        ws.move_to("sample-transfer/", "sample-transfer/empty/")
            .is_err()
    );
    ws.move_to(&blank.path, "sample-transfer/empty/")?;
    assert_eq!(ws.read("sample-transfer/empty/blank.txt")?, "new");
    for name in ["empty/blank.txt", "empty/", "image.bin", ""] {
        ws.change(&format!("sample-transfer/{name}"), None)?;
    }
    Ok(())
}

#[test]
fn snapshot_scope_is_unambiguous() -> Result<(), String> {
    let url = "127.0.0.1:18080".to_string();
    let api = Remote::new(&url, "test")?;
    let conn = Connection { url, api };
    let project = Workspace::Cloud(conn.clone(), "a".into());
    let main = Workspace::Workbench(conn.clone());
    let maintenance = Workspace::Maintenance(conn);
    project.check_scope(&json!({"software":"a"}))?;
    main.check_scope(&json!({"workbench":true}))?;
    maintenance.check_scope(&json!({"maintenance":true}))?;
    assert!(project.check_scope(&json!({"software":"b"})).is_err());
    for bad in [
        json!({}),
        json!({"software":"a","workbench":true,"maintenance":true}),
    ] {
        for ws in [&project, &main, &maintenance] {
            assert!(ws.check_scope(&bad).is_err());
        }
    }
    Ok(())
}

#[test]
fn maintenance_distinguishes_saving_from_moving() {
    let access = MaintenanceAccess::parse(&json!({
        "writable": ["/templates/backend/"],
        "writableFiles": ["/client/src/main.rs"],
        "protected": ["/templates/backend/main.lua", "/client/src/main.rs", "/sdk/lua/login.lua"]
    }))
    .expect("维护范围");
    assert!(access.writable("client/src/main.rs"));
    assert!(!access.movable("client/src/main.rs"));
    assert!(
        access.writable("templates/backend/main.lua")
            && !access.movable("templates/backend/main.lua")
    );
    assert!(access.movable("templates/backend/extra.lua"));
    assert!(!access.writable("sdk/lua/login.lua") && !access.writable(""));
}

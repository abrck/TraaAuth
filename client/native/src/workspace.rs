use crate::remote::Remote;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
};

#[derive(Clone)]
pub enum Workspace {
    Local(PathBuf),
    Cloud(Remote, String),
    Maintenance(Remote),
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

fn confined(root: &Path, file: &Path) -> Result<PathBuf, String> {
    let canonical = file.canonicalize().map_err(|e| e.to_string())?;
    if !canonical.starts_with(root) {
        return Err("资源超出工作区".into());
    }
    Ok(canonical)
}

fn resolve_checked(root: &Path, path: &str) -> Result<PathBuf, String> {
    let root = root.canonicalize().map_err(|e| e.to_string())?;
    if path.is_empty() {
        return Ok(root);
    }
    let mut file = root.clone();
    for name in path.split('/').filter(|part| !part.is_empty()) {
        file.push(name);
        if file
            .symlink_metadata()
            .map_err(|e| e.to_string())?
            .is_symlink()
        {
            return Err("不能访问符号链接".into());
        }
    }
    confined(&root, &file)
}

fn collect(root: &Path, dir: &Path, prefix: &str, out: &mut Vec<String>) -> Result<(), String> {
    for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if !visible(&name) {
            continue;
        }
        let kind = entry.file_type().map_err(|e| e.to_string())?;
        if kind.is_dir() {
            let child = confined(root, &entry.path())?;
            let path = format!("{prefix}{name}/");
            collect(root, &child, &path, out)?;
            out.push(path);
        } else if kind.is_file() {
            out.push(format!("{prefix}{name}"));
        }
    }
    Ok(())
}

const MAX_RESOURCE_BYTES: u64 = 8 * 1024 * 1024;

fn local_text(file: &Path) -> Result<String, String> {
    if file.metadata().map_err(|e| e.to_string())?.len() > MAX_RESOURCE_BYTES {
        return Err("超过 8 MiB 的文件不支持文本编辑".into());
    }
    let text = fs::read_to_string(file).map_err(|e| format!("无法读取 UTF-8 文本，{e}"))?;
    if text.contains('\0') {
        return Err("二进制文件无法作为文本编辑".into());
    }
    Ok(text)
}

type Snapshot = (Vec<String>, std::collections::HashMap<String, String>);

pub fn parent_dir(path: &str) -> &str {
    let path = path.trim_end_matches('/');
    path.rfind('/').map_or("", |index| &path[..=index])
}

#[derive(PartialEq)]
enum Stamp {
    Local(std::time::SystemTime, u64),
    Remote(String),
}

pub struct Import {
    pub path: String,
    file: PathBuf,
    expected: Option<Stamp>,
}

impl Import {
    pub fn replaces_file(&self) -> bool {
        self.expected.is_some()
    }
}

fn local_stamp(file: &Path) -> Result<Option<Stamp>, String> {
    match file.symlink_metadata() {
        Ok(meta) if meta.is_file() => Ok(Some(Stamp::Local(
            meta.modified().map_err(|e| e.to_string())?,
            meta.len(),
        ))),
        Ok(_) => Err("目标已被目录或链接占用".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

fn write_file(file: &Path, bytes: &[u8], replace: bool) -> Result<(), String> {
    let mut temp = tempfile::NamedTempFile::new_in(file.parent().ok_or("缺少目标目录")?)
        .map_err(|e| e.to_string())?;
    temp.write_all(bytes).map_err(|e| e.to_string())?;
    if replace {
        temp.persist(file).map_err(|e| e.to_string())?;
    } else {
        temp.persist_noclobber(file)
            .map_err(|e| format!("请另选未占用的文件名，{e}"))?;
    }
    Ok(())
}

impl Workspace {
    fn remote_path(&self, path: &str) -> String {
        match self {
            Self::Cloud(_, id) => format!("/resources/{id}/{path}"),
            Self::Maintenance(_) => format!("/{path}"),
            Self::Local(_) => unreachable!("本地文件不使用服务器路径"),
        }
    }

    fn request(&self, op: &str, mut params: Value) -> Result<Value, String> {
        match self {
            Self::Cloud(api, id) => {
                params["id"] = json!(id);
                api.call(op, params)
            }
            Self::Maintenance(api) => api.maintenance(op, params),
            Self::Local(_) => Err("本地文件不使用服务器接口".into()),
        }
    }

    fn saved_app(&self, path: &str, result: &Value) -> Result<Option<Value>, String> {
        if result["path"] != self.remote_path(path) {
            return Err("保存结果路径不匹配，请刷新工作区".into());
        }
        if let Self::Cloud(_, id) = self
            && path == "backend/main.lua"
        {
            let app = &result["app"];
            if app["id"] != id.as_str()
                || !app["revision"].is_u64()
                || !app["name"].is_string()
                || !app["enabled"].is_boolean()
                || !app["settings"].is_object()
            {
                return Err("保存结果缺少当前软件的有效修订信息，请刷新软件".into());
            }
            return Ok(Some(app.clone()));
        }
        Ok(None)
    }

    #[cfg(test)]
    pub fn entries(&self) -> Result<Vec<String>, String> {
        self.snapshot().map(|(entries, _)| entries)
    }

    pub fn snapshot(&self) -> Result<Snapshot, String> {
        let mut entries = Vec::new();
        let mut contents = std::collections::HashMap::new();
        match self {
            Self::Local(root) => {
                let root = root.canonicalize().map_err(|e| e.to_string())?;
                collect(&root, &root, "", &mut entries)?;
            }
            Self::Cloud(..) | Self::Maintenance(_) => {
                let mut snapshot = self.request("workspace", json!({}))?;
                let prefix = self.remote_path("");
                if let Self::Cloud(_, id) = self {
                    if snapshot["software"] != id.as_str() {
                        return Err("工作区与当前软件不匹配".into());
                    }
                    for (key, value) in snapshot["contents"]
                        .as_object_mut()
                        .ok_or("缺少软件界面内容")?
                    {
                        let path = key.strip_prefix(&prefix).ok_or("界面文件不属于当前软件")?;
                        if !path.starts_with("frontend/native/") || !path.ends_with(".json") {
                            return Err("软件界面路径无效".into());
                        }
                        check(path)?;
                        if let Value::String(text) = value.take() {
                            contents.insert(path.to_owned(), text);
                        }
                    }
                } else if snapshot["maintenance"] != true {
                    return Err("服务器资源范围不正确".into());
                }
                for item in snapshot["entries"].as_array().ok_or("缺少资源列表")? {
                    let path = item
                        .as_str()
                        .and_then(|p| p.strip_prefix(&prefix))
                        .ok_or("资源不属于当前工作区")?;
                    if !path.is_empty() && check(path).is_ok() {
                        entries.push(path.to_owned());
                    }
                }
            }
        }
        entries.sort_unstable();
        Ok((entries, contents))
    }

    pub fn read(&self, path: &str) -> Result<String, String> {
        check(path)?;
        match self {
            Self::Local(root) => local_text(&resolve_checked(root, path)?),
            Self::Cloud(..) | Self::Maintenance(_) => {
                let result =
                    self.request("read_resource", json!({"path":self.remote_path(path)}))?;
                if result["large"] == true {
                    return Err("超过 8 MiB 的文件不支持文本编辑".into());
                }
                result["text"]
                    .as_str()
                    .map(str::to_owned)
                    .ok_or_else(|| "资源无法作为文本编辑".into())
            }
        }
    }

    pub fn create(&self, parent: &str, name: &str, folder: bool) -> Result<String, String> {
        check(parent)?;
        if !visible(name) || (!parent.is_empty() && !parent.ends_with('/')) {
            return Err("目录或资源名称无效".into());
        }
        let path = format!("{parent}{name}{}", if folder { "/" } else { "" });
        match self {
            Self::Local(root) => {
                let file = resolve_checked(root, parent)?.join(name);
                if folder {
                    fs::create_dir(file).map_err(|e| e.to_string())?;
                } else {
                    File::create_new(file).map_err(|e| e.to_string())?;
                }
            }
            Self::Cloud(..) | Self::Maintenance(_) => {
                let result = self.request(
                    "create_source",
                    json!({"parent":self.remote_path(parent),"name":name,"folder":folder}),
                )?;
                if result["path"] != self.remote_path(&path) {
                    return Err("创建结果路径不匹配".into());
                }
            }
        }
        Ok(path)
    }

    pub fn save(
        &self,
        path: &str,
        expected: &str,
        source: &str,
    ) -> Result<(String, Option<Value>), String> {
        check(path)?;
        if source.contains('\0') {
            return Err("无法保存含空字符的文本".into());
        }
        let mut text = source.replace("\r\n", "\n");
        if expected.contains("\r\n") {
            text = text.replace('\n', "\r\n");
        }
        match self {
            Self::Local(root) => {
                let file = resolve_checked(root, path)?;
                if text.len() as u64 > MAX_RESOURCE_BYTES {
                    return Err("保存后文件将超过 8 MiB，请缩减内容".into());
                }
                if local_text(&file)? != expected {
                    return Err("文件已在外部修改，请保留草稿后重新打开".into());
                }
                if text != expected {
                    write_file(&file, text.as_bytes(), true)?;
                }
            }
            Self::Cloud(..) | Self::Maintenance(_) => {
                let result = self.request(
                    "save_source",
                    json!({"path":self.remote_path(path),"expected":expected,"source":text}),
                )?;
                return Ok((text, self.saved_app(path, &result)?));
            }
        }
        Ok((text, None))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_save_checks_final_byte_count() -> Result<(), String> {
        let dir = tempfile::tempdir_in(".").map_err(|e| e.to_string())?;
        let files = Workspace::Local(dir.path().into());
        let path = files.create("", "limit.txt", false)?;
        let limit = 8 * 1024 * 1024;
        let mut text = "x".repeat(limit - 2);
        text.push_str("\r\n");
        fs::write(dir.path().join(&path), "\r\n").map_err(|e| e.to_string())?;
        files.save(&path, "\r\n", &text)?;
        assert!(files.read(&path)? == text);
        let mut edit = "x".repeat(limit - 1);
        edit.push('\n');
        assert!(files.save(&path, &text, &edit).is_err());
        assert!(files.read(&path)? == text);
        Ok(())
    }

    #[test]
    fn local_files_respect_workspace_and_expected_text() -> Result<(), String> {
        let dir = tempfile::tempdir_in(".").map_err(|e| e.to_string())?;
        let files = Workspace::Local(dir.path().into());
        for bad in [
            "../Cargo.toml",
            "/txt",
            ".env",
            "key.pem",
            "D:/new",
            "folder/../../a",
        ] {
            assert!(files.read(bad).is_err());
            assert!(files.create("", bad, false).is_err());
        }
        files.create("", "notes", true)?;
        let path = files.create("notes/", "draft.unknown", false)?;
        assert_eq!(files.entries()?, ["notes/", "notes/draft.unknown"]);
        assert!(files.create("notes/", "draft.unknown", false).is_err());
        fs::write(dir.path().join(&path), "old\r\n").map_err(|e| e.to_string())?;
        assert!(files.save(&path, "", "stale").is_err());
        assert_eq!(
            files.save(&path, "old\r\n", "new\n")?,
            ("new\r\n".into(), None)
        );
        assert_eq!(files.read(&path)?, "new\r\n");
        Ok(())
    }
}

impl Workspace {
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
        let mut stamps = Value::Null;
        match self {
            Self::Local(root) => {
                resolve_checked(root, parent)?;
            }
            Self::Cloud(_, id) => {
                let mut snapshot = self.request("workspace", json!({}))?;
                if snapshot["software"] != id.as_str() || !snapshot["stamps"].is_object() {
                    return Err("无法核对当前软件的文件标记".into());
                }
                for entry in snapshot["entries"].as_array().ok_or("缺少软件目录")? {
                    let path = entry.as_str().ok_or("目录项格式错误")?;
                    if path.ends_with('/') {
                        remote_dirs.insert(path.to_owned());
                    }
                }
                stamps = snapshot["stamps"].take();
            }
            Self::Maintenance(_) => return Err("服务器维护目录不支持导入".into()),
        }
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
                let expected = match self {
                    Self::Local(root) => {
                        let file = root.join(name.trim_end_matches('/'));
                        if folder {
                            if file.try_exists().map_err(|e| e.to_string())? {
                                if !resolve_checked(root, &name)?.is_dir() {
                                    return Err(format!("目录 {name} 已被文件占用"));
                                }
                                continue;
                            }
                            None
                        } else {
                            local_stamp(&file)?
                        }
                    }
                    Self::Cloud(..) => {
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
                            .map(|stamp| {
                                stamp
                                    .as_str()
                                    .map(|s| Stamp::Remote(s.into()))
                                    .ok_or("文件标记无效")
                            })
                            .transpose()?
                    }
                    Self::Maintenance(_) => return Err("服务器维护目录不支持导入".into()),
                };
                imports.push(Import {
                    path: name,
                    file: entry.path().to_owned(),
                    expected,
                });
            }
        }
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
        match self {
            Self::Local(root) => {
                let file = resolve_checked(root, parent)?.join(name);
                if local_stamp(&file)? != item.expected {
                    return Err("目标文件已变化，请重新导入".into());
                }
                write_file(&file, &bytes, item.replaces_file())?;
                Ok(None)
            }
            Self::Cloud(..) => {
                let mut data = json!({"path":self.remote_path(path),"size":bytes.len()});
                if let Some(Stamp::Remote(expected)) = &item.expected {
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
            Self::Maintenance(_) => Err("服务器维护目录不支持导入".into()),
        }
    }

    pub fn export_file(&self, path: &str, destination: &Path) -> Result<(), String> {
        write_file(destination, &self.image(path)?, false)
    }

    pub fn image(&self, path: &str) -> Result<Vec<u8>, String> {
        check(path)?;
        match self {
            Self::Local(root) => {
                let file = resolve_checked(root, path)?;
                if file.metadata().map_err(|e| e.to_string())?.len() > MAX_RESOURCE_BYTES {
                    return Err("文件超过 8 MiB".into());
                }
                fs::read(file).map_err(|e| e.to_string())
            }
            Self::Cloud(..) | Self::Maintenance(_) => {
                let res = self.request(
                    "read_resource",
                    json!({"path":self.remote_path(path),"binary":true}),
                )?;
                let bytes = STANDARD
                    .decode(res["source"].as_str().ok_or("缺少文件内容")?)
                    .map_err(|e| e.to_string())?;
                if bytes.len() as u64 > MAX_RESOURCE_BYTES {
                    return Err("文件超过 8 MiB".into());
                }
                Ok(bytes)
            }
        }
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
        match self {
            Self::Local(root) => {
                const PROTECTED: [&str; 4] = ["src/", "lua/", "src/App.json", "lua/commands.lua"];
                if PROTECTED
                    .iter()
                    .any(|entry| path.eq_ignore_ascii_case(entry))
                {
                    return Err("不能删除或重命名工作台入口".into());
                }
                let file = resolve_checked(root, path)?;
                if let Some(name) = new_name {
                    let dest = if parent == parent_dir(path) {
                        file.with_file_name(name)
                    } else {
                        resolve_checked(root, parent)?.join(name)
                    };
                    if dest.try_exists().map_err(|e| e.to_string())? {
                        return Err("目标名称已存在".into());
                    }
                    fs::rename(file, dest).map_err(|e| e.to_string())?;
                } else if path.ends_with('/') {
                    fs::remove_dir(file).map_err(|e| format!("只能删除空目录，{e}"))?;
                } else {
                    fs::remove_file(file).map_err(|e| e.to_string())?;
                }
            }
            Self::Cloud(..) | Self::Maintenance(_) => {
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
            }
        }
        Ok(())
    }
}
#[test]
fn resource_changes_preserve_entries() -> Result<(), String> {
    let dir = tempfile::tempdir_in(".").map_err(|e| e.to_string())?;
    let ws = Workspace::Local(dir.path().into());
    let folder = ws.create("", "doc", true)?;
    let a = ws.create(&folder, "a.txt", false)?;
    let b = ws.create(&folder, "b.txt", false)?;
    assert!(ws.change(&a, Some("b.txt")).is_err());
    assert!(ws.change(&folder, None).is_err());
    assert!(ws.change(&a, Some("../other")).is_err());
    ws.change(&a, Some("work.md"))?;
    ws.change("doc/work.md", None)?;
    assert_eq!(ws.read(&b)?, "");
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
        File::create_new(input.join(name)).map_err(|e| e.to_string())?;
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
    assert!(ws.export_file("sample-transfer/image.bin", &dest).is_err());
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
fn transfer_preserves_empty_dirs_binary_and_edits() -> Result<(), String> {
    let tmp = tempfile::tempdir_in(".").map_err(|e| e.to_string())?;
    verify_transfers(&Workspace::Local(tmp.path().to_owned()))
}

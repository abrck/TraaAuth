use base64::{Engine, engine::general_purpose::STANDARD};
use notify::{Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::{Emitter, Manager, State};
use tempfile::NamedTempFile;
use walkdir::WalkDir;

pub struct SourceRoot {
    path: PathBuf,
    watcher: Option<RecommendedWatcher>,
}

#[derive(Serialize)]
pub struct Workspace {
    entries: Vec<String>,
    contents: HashMap<String, Option<String>>,
    previews: HashMap<String, Preview>,
    writable: Vec<String>,
    watching: bool,
}

#[derive(Serialize)]
struct Preview {
    size: u64,
    image: Option<String>,
    large: bool,
}

const EDITABLE: [&str; 4] = ["src", "lua", "config", "resources"];
const PREVIEW_LIMIT: u64 = 8 * 1024 * 1024;

fn writable(name: &str) -> bool {
    EDITABLE
        .iter()
        .any(|folder| name.starts_with(&format!("/{folder}/")))
}

fn ui_module(name: &str) -> bool {
    name.starts_with("/src/")
        && !name.ends_with(".d.ts")
        && [".svelte", ".ts", ".css"]
            .iter()
            .any(|ext| name.ends_with(ext))
}

fn excluded(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        ".git"
            | ".gitkeep"
            | ".ssh"
            | ".env"
            | ".npmrc"
            | ".cargo"
            | "node_modules"
            | "id_rsa"
            | "id_ed25519"
            | "id_ecdsa"
    ) || lower.starts_with(".env.")
        || [".pem", ".key", ".p12", ".pfx"]
            .iter()
            .any(|ext| lower.ends_with(ext))
}

fn image_type(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("png")
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("gif")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Some("webp")
    } else {
        None
    }
}

fn preview_file(file: &Path) -> std::io::Result<Result<String, Preview>> {
    let size = fs::metadata(file)?.len();
    if size > PREVIEW_LIMIT {
        return Ok(Err(Preview {
            size,
            image: None,
            large: true,
        }));
    }
    let bytes = fs::read(file)?;
    if let Some(mime) = image_type(&bytes) {
        let image = format!("data:image/{mime};base64,{}", STANDARD.encode(&bytes));
        return Ok(Err(Preview {
            size,
            image: Some(image),
            large: false,
        }));
    }
    if !bytes.contains(&0)
        && let Ok(text) = String::from_utf8(bytes)
    {
        return Ok(Ok(text));
    }
    Ok(Err(Preview {
        size,
        image: None,
        large: false,
    }))
}

fn workspace_dir(resources: &Path) -> PathBuf {
    // 仓库里的程序读 client；发行版只读随包分发的工作区目录。
    let client = resources
        .parent()
        .filter(|dir| dir.ends_with("src-tauri/target"))
        .and_then(Path::parent)
        .and_then(Path::parent);
    client.unwrap_or(resources).to_owned()
}

fn is_link(path: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // 目录联接也不能把资源管理器引到工作区以外。
        fs::symlink_metadata(path).is_ok_and(|m| m.file_attributes() & 0x400 != 0)
    }
    #[cfg(not(windows))]
    path.is_symlink()
}

fn watch(app: tauri::AppHandle, root: &Path) -> notify::Result<RecommendedWatcher> {
    let mut watcher = RecommendedWatcher::new(
        move |event: notify::Result<Event>| {
            if !matches!(
                event,
                Ok(Event {
                    kind: EventKind::Access(_),
                    ..
                })
            ) {
                let _ = app.emit("sources-changed", ());
            }
        },
        Config::default().with_follow_symlinks(false),
    )?;
    for dir in EDITABLE.map(|dir| root.join(dir)) {
        if dir.is_dir() && !is_link(&dir) {
            watcher.watch(&dir, RecursiveMode::Recursive)?;
        }
    }
    Ok(watcher)
}

pub fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let path = workspace_dir(&app.path().resource_dir()?);
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    let path = if path.join("src-tauri/tauri.conf.json").is_file() {
        path
    } else {
        let destination = app.path().app_data_dir()?.join("workspace");
        if !destination.exists() {
            let parent = destination.parent().unwrap();
            fs::create_dir_all(parent)?;
            let stage = tempfile::tempdir_in(parent)?;
            for folder in EDITABLE {
                let source = path.join(folder);
                fs::create_dir(stage.path().join(folder))?;
                if !source.is_dir() { continue; }
                for (_, item) in scan_dir(&path, folder)? {
                    let file = stage.path().join(item.strip_prefix(&path)?);
                    if item.is_dir() {
                        fs::create_dir_all(file)?;
                    } else {
                        fs::copy(item, file)?;
                    }
                }
            }
            fs::rename(stage.path(), &destination)?;
        }
        destination
    };
    let watcher = if is_link(&path) {
        None
    } else {
        let _ = fs::create_dir(path.join("resources"));
        // 已有工作区只补上缺失的配置目录，不覆盖用户文件。
        let config = path.join("config");
        if !config.exists() && fs::create_dir(&config).is_ok() {
            let bundled = app.path().resource_dir()?.join("config/workbench.lua");
            if bundled.is_file() && !is_link(&bundled) {
                fs::copy(bundled, config.join("workbench.lua"))?;
            }
        }
        watch(app.handle().clone(), &path).ok()
    };
    app.manage(SourceRoot { path, watcher });
    Ok(())
}

// 读写都只按虚拟名称匹配扫描结果，不把前端传来的路径拼到磁盘路径上。
fn scan_dir(base: &Path, folder: &str) -> Result<Vec<(String, PathBuf)>, String> {
    let dir = base.join(folder);
    let root = dir.as_path();
    if is_link(root) || !root.is_dir() {
        return Err("无法打开资源目录".into());
    }
    let mut entries = vec![(format!("/{folder}/"), dir.clone())];
    let walk = WalkDir::new(root)
        .min_depth(1)
        .follow_root_links(false)
        .sort_by_file_name()
        .into_iter()
        .filter_entry(|entry| {
            let name = entry.file_name().to_string_lossy();
            !(excluded(&name)
                || is_link(entry.path())
                || (folder == "src-tauri"
                    && entry.depth() == 1
                    && matches!(name.as_ref(), "target" | "gen")))
        });
    for item in walk {
        let entry = item.map_err(|_| "无法读取资源目录")?;
        let file = entry.path();
        let relative = file.strip_prefix(root).map_err(|_| "无效的资源路径")?;
        let name = format!(
            "/{folder}/{}",
            relative
                .to_string_lossy()
                .replace(std::path::MAIN_SEPARATOR, "/")
        );
        if entry.file_type().is_dir() {
            entries.push((format!("{name}/"), entry.into_path()));
        } else if entry.file_type().is_file() {
            entries.push((name, entry.into_path()));
        }
    }
    Ok(entries)
}

impl SourceRoot {
    pub fn lua_sources(&self) -> Result<HashMap<String, String>, String> {
        let mut scripts = HashMap::new();
        for (name, path) in scan_dir(&self.path, "lua")? {
            if name.ends_with(".lua") {
                let source = fs::read_to_string(path).map_err(|_| format!("无法读取 {name}"))?;
                scripts.insert(name, source);
            }
        }
        // 只有工作台配置属于运行入口，其他配置文件按普通资源处理。
        let config = self.path.join("config");
        let file = config.join("workbench.lua");
        if !is_link(&config) && !is_link(&file) && file.is_file() {
            let text = fs::read_to_string(file).map_err(|_| "无法读取 /config/workbench.lua")?;
            scripts.insert("/config/workbench.lua".into(), text);
        }
        Ok(scripts)
    }

    fn entries(&self) -> Result<Vec<(String, PathBuf)>, String> {
        if is_link(&self.path) {
            return Err("无法打开工作区".into());
        }
        let mut files = Vec::new();
        // 开发工作区有明确的项目边界，安装目录则可能和其他程序共用。
        let project = self.path.join("src-tauri/tauri.conf.json").is_file();
        let mut roots = if project {
            fs::read_dir(&self.path)
                .map_err(|_| "无法读取工作区")?
                .filter_map(Result::ok)
                .filter_map(|item| item.file_name().into_string().ok())
                .filter(|name| !excluded(name) && name != "dist" && !name.contains(':'))
                .collect::<Vec<_>>()
        } else {
            EDITABLE
                .into_iter()
                .chain(["help.html", "LICENSE"])
                .map(String::from)
                .collect()
        };
        roots.sort();
        for name in roots {
            let path = self.path.join(&name);
            if is_link(&path) {
                continue;
            }
            if path.is_dir() {
                files.extend(scan_dir(&self.path, &name)?);
            } else if path.is_file() {
                files.push((format!("/{name}"), path));
            }
        }
        Ok(files)
    }

    pub fn workspace(&self) -> Result<(Vec<String>, bool), String> {
        let entries = self.entries()?.into_iter().map(|(name, _)| name).collect();
        Ok((entries, self.watcher.is_some()))
    }

    pub fn read_source(&self, path: &str) -> Result<(PathBuf, String), String> {
        let (_, file) = self
            .entries()?
            .into_iter()
            .find(|(name, _)| name == path && !name.ends_with('/'))
            .ok_or("文件不存在")?;
        let text = fs::read_to_string(&file).map_err(|_| "无法读取文件")?;
        Ok((file, text))
    }

    fn validate_name(name: &str) -> Result<(), String> {
        let stem = name
            .split('.')
            .next()
            .unwrap_or("")
            .trim_end()
            .to_ascii_uppercase();
        if name.is_empty()
            || excluded(name)
            || name.ends_with([' ', '.'])
            || name
                .chars()
                .any(|c| c.is_control() || r#"<>:"/\|?*"#.contains(c))
            || matches!(
                stem.as_str(),
                "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
            )
            || ["COM", "LPT"].iter().any(|prefix| {
                stem.strip_prefix(prefix).is_some_and(|n| {
                    matches!(
                        n,
                        "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                    )
                })
            })
        {
            return Err("名称无效".into());
        }
        Ok(())
    }

    fn change(
        &self,
        path: &str,
        destination: Option<(&str, &str)>,
    ) -> Result<Option<String>, String> {
        let entries = self.entries()?;
        let locate = |key: &str| {
            entries
                .iter()
                .find(|(name, _)| name == key)
                .map(|(_, disk)| disk)
                .ok_or("资源不存在")
        };
        let file = locate(path)?;
        if !writable(path)
            || EDITABLE.iter().any(|root| path == format!("/{root}/"))
            || matches!(path, "/src/App.svelte" | "/lua/main.lua")
        {
            return Err("不能修改只读资源、根目录或入口".into());
        }
        if path.ends_with('/') {
            for child in WalkDir::new(file).follow_links(false).min_depth(1) {
                let child = child.map_err(|_| "无法检查目录内容")?;
                if is_link(child.path())
                    || !child
                        .file_name()
                        .to_str()
                        .is_some_and(|name| !excluded(name))
                {
                    return Err("目录含有受保护的资源".into());
                }
            }
        }
        if let Some((parent, name)) = destination {
            Self::validate_name(name)?;
            if !parent.ends_with('/') || !writable(parent) || parent.starts_with(path) {
                return Err("请选择可写且不在自身内部的目录".into());
            }
            let next = locate(parent)?.join(name);
            if next.symlink_metadata().is_ok() {
                return Err("名称已存在".into());
            }
            fs::rename(file, next).map_err(|_| "无法移动资源")?;
            return Ok(Some(format!(
                "{parent}{name}{}",
                if path.ends_with('/') { "/" } else { "" }
            )));
        }
        if path.ends_with('/') {
            fs::remove_dir_all(file)
        } else {
            fs::remove_file(file)
        }
        .map_err(|_| "无法删除资源")?;
        Ok(None)
    }

    fn assets(&self, known: HashMap<String, String>) -> Result<HashMap<String, Asset>, String> {
        let mut changed = HashMap::new();
        let mut missing = known;
        for (path, file) in self.entries()? {
            if !writable(&path) || path.ends_with('/') {
                continue;
            }
            let Some(previous) = missing.remove(&path) else {
                continue;
            };
            let stamp = resource_stamp(&file)?;
            if stamp != previous {
                let bytes = fs::read(file).map_err(|_| format!("无法读取 {path}"))?;
                changed.insert(path, Asset { stamp, source: STANDARD.encode(bytes) });
            }
        }
        if let Some(path) = missing.keys().next() {
            return Err(format!("找不到资源 {path}"));
        }
        Ok(changed)
    }

    fn import(&self, parent: &str, name: &str, bytes: &[u8], expected: Option<&str>) -> Result<String, String> {
        Self::validate_name(name)?;
        if !writable(parent) || !parent.ends_with('/') {
            return Err("请选择可写目录".into());
        }
        if bytes.len() as u64 > PREVIEW_LIMIT {
            return Err("文件不能超过 8 MiB".into());
        }
        let path = format!("{parent}{name}");
        if (ui_module(&path) || path.ends_with(".lua"))
            && (bytes.contains(&0) || std::str::from_utf8(bytes).is_err())
        {
            return Err("代码必须是 UTF-8 文本".into());
        }
        let (_, directory) = self.entries()?.into_iter()
            .find(|(key, _)| key == parent).ok_or("目录不存在")?;
        let target = directory.join(name);
        let mut temp = NamedTempFile::new_in(directory).map_err(|_| "无法创建临时文件")?;
        temp.write_all(bytes).map_err(|_| "写入失败")?;
        if let Some(expected) = expected {
            if is_link(&target) || resource_stamp(&target)? != expected {
                return Err("文件已变化，请刷新后重新导入".into());
            }
            temp.persist(target).map_err(|_| "无法替换文件")?;
        } else {
            temp.persist_noclobber(target).map_err(|_| "无法导入，请检查同名文件或写入权限")?;
        }
        Ok(path)
    }

    fn create(&self, parent: &str, name: &str, folder: bool) -> Result<String, String> {
        Self::validate_name(name)?;
        if is_link(&self.path) {
            return Err("无法打开资源目录".into());
        }
        let (_, directory) = self
            .entries()?
            .into_iter()
            .find(|(path, _)| path.ends_with('/') && path == parent)
            .ok_or("目录不存在")?;
        let target = directory.join(name);
        if !writable(parent) {
            return Err("此目录只读".into());
        }
        if folder {
            fs::create_dir(target)
        } else {
            fs::File::create_new(target).map(drop)
        }
        .map_err(|error| match error.kind() {
            std::io::ErrorKind::AlreadyExists => "同名文件或文件夹已存在",
            std::io::ErrorKind::PermissionDenied => "没有写入权限",
            _ => "创建失败，请检查名称和目录",
        })?;
        Ok(format!("{parent}{name}{}", if folder { "/" } else { "" }))
    }
}

#[derive(Serialize)]
pub struct Asset {
    stamp: String,
    source: String,
}

fn resource_stamp(file: &Path) -> Result<String, String> {
    let meta = fs::metadata(file).map_err(|_| "文件已变化，请刷新后重新导入")?;
    if !meta.is_file() || meta.len() > PREVIEW_LIMIT {
        return Err("请选择 8 MiB 以内的文件".into());
    }
    let modified = meta.modified().map_err(|_| "无法读取修改时间")?;
    Ok(format!("{}:{modified:?}", meta.len()))
}

#[tauri::command(async)]
pub fn load_assets(root: State<'_, SourceRoot>, known: HashMap<String, String>) -> Result<HashMap<String, Asset>, String> {
    root.assets(known)
}

#[tauri::command(async)]
pub fn import_resource(root: State<'_, SourceRoot>, parent: String, name: String, source: String,
    expected: Option<String>) -> Result<String, String> {
    if source.len() > (PREVIEW_LIMIT as usize).div_ceil(3) * 4 {
        return Err("文件不能超过 8 MiB".into());
    }
    let bytes = STANDARD.decode(source).map_err(|_| "文件内容无效")?;
    root.import(&parent, &name, &bytes, expected.as_deref())
}

#[tauri::command(async)]
pub fn move_source(
    root: State<'_, SourceRoot>,
    path: String,
    parent: String,
    name: String,
) -> Result<String, String> {
    root.change(&path, Some((&parent, &name)))?
        .ok_or_else(|| "无法移动资源".into())
}

#[tauri::command(async)]
pub fn delete_source(root: State<'_, SourceRoot>, path: String) -> Result<(), String> {
    root.change(&path, None).map(drop)
}

#[tauri::command(async)]
pub fn create_source(
    root: State<'_, SourceRoot>,
    parent: String,
    name: String,
    folder: bool,
) -> Result<String, String> {
    root.create(&parent, &name, folder)
}

#[tauri::command(async)]
pub fn load_sources(
    root: State<'_, SourceRoot>,
    open: Option<HashSet<String>>,
) -> Result<Workspace, String> {
    let mut entries = Vec::new();
    let mut contents = HashMap::new();
    let mut previews = HashMap::new();
    for (name, file) in root.entries()? {
        if let Some(paths) = &open {
            if paths.contains(&name) && !name.ends_with('/') {
                let text = match preview_file(&file) {
                    Ok(Ok(text)) => Some(text),
                    Ok(Err(preview)) => {
                        previews.insert(name.clone(), preview);
                        None
                    }
                    Err(_) => None,
                };
                contents.insert(name.clone(), text);
            }
        } else if ui_module(&name) {
            contents.insert(name.clone(), fs::read_to_string(file).ok());
        }
        entries.push(name);
    }
    Ok(Workspace {
        entries,
        contents,
        previews,
        writable: EDITABLE.iter().map(|name| format!("/{name}/")).collect(),
        watching: root.watcher.is_some(),
    })
}

#[tauri::command(async)]
pub fn save_source(
    root: State<'_, SourceRoot>,
    path: String,
    expected: String,
    content: String,
) -> Result<(), String> {
    if !writable(&path) {
        return Err("此文件只读".into());
    }
    let (file, current) = root.read_source(&path)?;
    if current.contains('\0') || content.contains('\0') {
        return Err("二进制文件无法以文本保存".into());
    }
    if current != expected {
        return Err("文件已在外部修改".into());
    }
    // 同目录写完再替换，写入失败时保留原文件。
    let mut temp = NamedTempFile::new_in(file.parent().unwrap()).map_err(|_| "无法创建临时文件")?;
    temp.write_all(content.as_bytes()).map_err(|_| "写入失败")?;
    temp.persist(file).map_err(|_| "无法替换文件")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn binary_import_is_scoped_and_only_returns_changed_assets() {
        let temp = tempfile::tempdir().unwrap();
        let root = SourceRoot { path: temp.path().to_owned(), watcher: None };
        fs::create_dir(root.path.join("resources")).unwrap();
        let dir = "/resources/";
        let path = root.import(dir, "logo.bin", b"a\0\xff", None).unwrap();
        let first = root.assets(HashMap::from([(path.clone(), String::new())])).unwrap();
        let version = &first[&path].stamp;
        assert_eq!(STANDARD.decode(&first[&path].source).unwrap(), b"a\0\xff");
        assert!(root.assets(HashMap::from([(path.clone(), version.clone())])).unwrap().is_empty());
        assert!(root.import(dir, "logo.bin", b"new", None).is_err());
        assert!(root.import(dir, "logo.bin", b"", Some(version)).is_ok());
        assert!(root.import(dir, "logo.bin", b"stale", Some(version)).is_err());
        assert!(root.import(dir, "../x", b"", None).is_err());
        assert!(root.import(dir, ".env", b"", None).is_err());
        assert!(root.import("/resources/../", "outside", b"", None).is_err());
        assert!(root.import(dir, "main.lua", b"\xff", None).is_err());
        assert!(root.assets(HashMap::from([("/host/x".into(), String::new())])).is_err());
        assert_eq!(fs::read(root.path.join("resources/logo.bin")).unwrap(), b"");
    }

    #[test]
    fn change_only_visible_resources() {
        let tmp = tempfile::tempdir().unwrap();
        let root = SourceRoot {
            path: tmp.path().to_owned(),
            watcher: None,
        };
        fs::create_dir(root.path.join("resources")).unwrap();
        let dir = root.create("/resources/", "docs", true).unwrap();
        let file = root.create("/resources/", "title.txt", false).unwrap();
        assert!(root.change(&file, Some((&dir, "../other"))).is_err());
        let next = root
            .change(&file, Some((&dir, "other.txt")))
            .unwrap()
            .unwrap();
        assert_eq!(next, "/resources/docs/other.txt");
        assert!(root.change(&dir, Some((&dir, "nested"))).is_err());
        assert!(root.change("/resources/", None).is_err());
        root.change(&next, None).unwrap();
        fs::write(root.path.join("resources/docs/.env"), "").unwrap();
        assert!(root.change(&dir, None).is_err());
    }

    #[test]
    fn workspace_lists_resources_but_runs_only_modules() {
        let tmp = tempfile::tempdir().unwrap();
        let root = SourceRoot {
            path: tmp.path().to_owned(),
            watcher: None,
        };
        fs::create_dir_all(root.path.join("src/页面")).unwrap();
        fs::create_dir(root.path.join("lua")).unwrap();
        fs::write(root.path.join("src/页面/app.ts"), "// 页面\r\n").unwrap();
        fs::write(root.path.join("src/说明.txt"), "ignored").unwrap();
        fs::write(root.path.join("lua/main.lua"), "return 1").unwrap();
        let (entries, watching) = root.workspace().unwrap();
        assert!(!watching);
        assert_eq!(
            entries,
            [
                "/lua/",
                "/lua/main.lua",
                "/src/",
                "/src/说明.txt",
                "/src/页面/",
                "/src/页面/app.ts"
            ]
        );
        assert_eq!(
            root.read_source("/src/页面/app.ts").unwrap().1,
            "// 页面\r\n"
        );
        assert_eq!(root.read_source("/lua/main.lua").unwrap().1, "return 1");
        assert_eq!(root.read_source("/src/说明.txt").unwrap().1, "ignored");
        assert!(!ui_module("/src/说明.txt"));
        assert!(!ui_module("/resources/example.ts"));
        assert!(ui_module("/src/页面/app.ts"));
        for path in ["/src/", "/src/../lua/main.lua", "main.lua"] {
            assert_eq!(root.read_source(path).unwrap_err(), "文件不存在");
        }
        fs::write(root.path.join("lua/main.lua"), [0xff]).unwrap();
        assert_eq!(
            root.read_source("/lua/main.lua").unwrap_err(),
            "无法读取文件"
        );
    }

    #[test]
    fn config_lists_ordinary_resources_and_loads_only_the_workbench_entry() {
        let tmp = tempfile::tempdir().unwrap();
        let root = SourceRoot { path: tmp.path().to_owned(), watcher: None };
        for folder in ["lua", "config"] {
            fs::create_dir(root.path.join(folder)).unwrap();
        }
        for name in ["workbench.lua", "notes.lua", "data.json"] {
            root.create("/config/", name, false).unwrap();
        }
        assert!(root.workspace().unwrap().0.contains(&"/config/notes.lua".into()));
        assert!(writable("/config/data.json"));
        let scripts = root.lua_sources().unwrap();
        assert_eq!(scripts.len(), 1);
        assert!(scripts.contains_key("/config/workbench.lua"));
        assert!(root.change("/config/", None).is_err());
    }

    #[test]
    fn project_resources_are_discovered_without_registering_new_extensions() {
        let temp = tempfile::tempdir().unwrap();
        let root = SourceRoot {
            path: temp.path().to_owned(),
            watcher: None,
        };
        for folder in [
            "src-tauri/target",
            "resources",
            "translations",
            "node_modules",
        ] {
            fs::create_dir_all(root.path.join(folder)).unwrap();
        }
        for name in [
            "src-tauri/tauri.conf.json",
            "CHANGELOG.md",
            "translations/zh.json",
            "resources/.env",
            "src-tauri/target/out",
            "node_modules/ignored",
        ] {
            fs::write(root.path.join(name), "{}").unwrap();
        }
        let entries = root.workspace().unwrap().0;
        assert!(entries.contains(&"/CHANGELOG.md".into()));
        assert!(entries.contains(&"/translations/zh.json".into()));
        assert!(
            !entries
                .iter()
                .any(|p| p.contains("target") || p.contains("node_modules") || p.contains(".env"))
        );
        assert!(root.create("/src-tauri/", "x.txt", false).is_err());
        assert!(root.create("/resources/", "README", false).is_ok());
        assert!(root.create("/resources/", "icon.png", false).is_ok());
    }

    #[test]
    fn create_in_scanned_directories_without_overwrite() {
        let tmp = tempfile::tempdir().unwrap();
        let root = SourceRoot {
            path: tmp.path().to_owned(),
            watcher: None,
        };
        for folder in ["src", "lua"] {
            fs::create_dir(root.path.join(folder)).unwrap();
        }
        let parent = root.create("/lua/", "业务", true).unwrap();
        assert_eq!(parent, "/lua/业务/");
        assert_eq!(
            root.create(&parent, "规则.lua", false).unwrap(),
            "/lua/业务/规则.lua"
        );
        let file = root.path.join("lua/业务/规则.lua");
        fs::write(&file, "return 1").unwrap();
        assert!(root.create(&parent, "规则.lua", false).is_err());
        assert_eq!(fs::read_to_string(file).unwrap(), "return 1");
        assert!(root.create("/lua/", "test.ts", false).is_ok());
        assert!(root.create("/src/../", "test.ts", false).is_err());
        for name in [
            "",
            "..",
            ".",
            "../sibling",
            "a/b",
            r"a\b",
            "a:b",
            "NUL.txt",
            "a.",
            "COM1",
        ] {
            assert!(root.create("/src/", name, true).is_err(), "{name}");
        }
        assert!(root.create("/src/", "page.svelte", false).is_ok());
    }
}

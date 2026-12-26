#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]
mod catalog;
#[cfg(test)]
mod live;
mod operations;
mod remote;
mod studio;
mod workspace;

use gpui_kit::{
    component::{
        IconName, Selectable, Sizable, TitleBar,
        button::*,
        empty::{Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle},
        group_box::{GroupBox, GroupBoxVariants},
        h_flex,
        input::{Editor, EditorState, Input, InputEvent, InputState},
        label::Label,
        scroll::ScrollableElement,
        sidebar::*,
        status_bar::StatusBar,
        v_flex,
    },
    prelude::FluentBuilder,
    *,
};
use remote::Remote;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{cell::RefCell, collections::HashMap, fs, path::PathBuf, rc::Rc};
use studio::Studio;

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct History {
    servers: Vec<String>,
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    server_notes: HashMap<String, String>,
    recent: Vec<Recent>,
    dark: Option<bool>,
}
#[derive(Clone, Serialize, Deserialize)]
struct Recent {
    url: String,
    id: String,
}
impl History {
    fn server_label(&self, url: &str) -> String {
        self.server_notes
            .get(url)
            .map_or_else(|| url.to_owned(), |note| format!("{note} · {url}"))
    }
    fn remember(&mut self, item: Recent) {
        self.recent
            .retain(|r| (r.url.as_str(), r.id.as_str()) != (&item.url, &item.id));
        self.recent.insert(0, item);
        let url = self.recent[0].url.clone();
        let mut kept = 0;
        self.recent.retain(|r| {
            if r.url != url {
                return true;
            }
            kept += 1;
            kept <= 12
        });
    }
    fn store(&self, dir: PathBuf) -> Result<(), String> {
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let mut f = tempfile::NamedTempFile::new_in(&dir).map_err(|e| e.to_string())?;
        serde_json::to_writer_pretty(&mut f, self).map_err(|e| e.to_string())?;
        f.persist(dir.join("start.json"))
            .map_err(|e| e.to_string())?;
        Ok(())
    }
}
#[derive(Default)]
struct Desktop {
    history: History,
    windows: HashMap<WindowKey, (AnyWindowHandle, WeakEntity<Studio>)>,
    bindings: HashMap<String, WeakEntity<Rc<catalog::Commands>>>,
}
type Shared = Rc<RefCell<Desktop>>;
fn now() -> i64 {
    jiff::Timestamp::now().as_second()
}
fn brand() -> impl IntoElement + Styled {
    static LOGO: std::sync::OnceLock<std::sync::Arc<Image>> = std::sync::OnceLock::new();
    img(LOGO
        .get_or_init(|| {
            std::sync::Arc::new(Image::from_bytes(
                ImageFormat::Svg,
                include_bytes!("../assets/traaauth-compact.svg").to_vec(),
            ))
        })
        .clone())
    .h_full()
    .aspect_square()
    .object_fit(ObjectFit::Contain)
}
fn data_dir() -> std::io::Result<PathBuf> {
    #[cfg(windows)]
    let base = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    #[cfg(target_os = "macos")]
    let base = std::env::home_dir().map(|home| home.join("Library/Application Support"));
    #[cfg(target_os = "linux")]
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .or_else(|| std::env::home_dir().map(|home| home.join(".config")));
    base.filter(|path| path.is_absolute())
        .map(|path| path.join("TraaAuth"))
        .ok_or_else(|| std::io::Error::other("无法确定当前用户的偏好目录"))
}

fn persist(desk: &Shared, cx: &mut App) {
    if cfg!(test) {
        return;
    }
    let data = desk.borrow().history.clone();
    cx.background_executor()
        .spawn(async move {
            if let Err(e) = data_dir()
                .map_err(|e| e.to_string())
                .and_then(|dir| data.store(dir))
            {
                eprintln!("偏好保存失败，{e}");
            }
        })
        .detach();
}
fn settings(target: &Destination, cx: &App) -> WindowOptions {
    use gpui_kit::component::ActiveTheme;

    let window_bounds = cx.primary_display().map(|screen| {
        let available = screen.visible_bounds();
        let initial = if matches!(target, Destination::Connect(_)) {
            // 连接时只需容纳一个表单，窗口随主题字号和桌面工作区缩放。
            let em = cx.theme().font_size;
            size(em * 23., em * 16.).min(&size(
                available.size.width * 0.94,
                available.size.height * 0.94,
            ))
        } else {
            size(available.size.width * 0.86, available.size.height * 0.91)
        };
        WindowBounds::Windowed(Bounds::centered_at(available.center(), initial))
    });
    WindowOptions {
        window_bounds,
        show: !cfg!(test) && std::env::var_os("TRAAUTH_TEST_HIDDEN").is_none(),
        ..TitleBar::window_options()
    }
}

#[cfg(test)]
fn size_hidden(w: &mut Window, target: &Destination, cx: &App) {
    if let Some(WindowBounds::Windowed(bounds)) = settings(target, cx).window_bounds {
        w.resize(bounds.size)
    }
}

#[derive(Clone, PartialEq, Eq, Hash)]
enum WindowKey {
    Main(String),
    Software(String, String),
    Maintenance(String),
}

#[derive(Clone)]
enum Destination {
    Connect(String),
    App(String, Remote, Value),
    Maintenance(String, Remote),
}

impl Destination {
    fn key(&self) -> WindowKey {
        match self {
            Self::Connect(url) => WindowKey::Main(url.clone()),
            Self::App(url, _, app) => WindowKey::Software(
                url.clone(),
                app["id"].as_str().expect("已校验软件 ID").to_owned(),
            ),
            Self::Maintenance(url, _) => WindowKey::Maintenance(url.clone()),
        }
    }
}

fn activate(desk: &Shared, key: &WindowKey, cx: &mut App) -> bool {
    let handle = desk.borrow().windows.get(key).map(|item| item.0);
    handle.is_some_and(|h| {
        h.update(cx, |_, w, _| {
            if !cfg!(test) {
                w.activate_window()
            }
        })
        .is_ok()
    })
}

fn open(desk: Shared, target: Destination, cx: &mut App) {
    if activate(&desk, &target.key(), cx) {
        return;
    }
    gpui_kit::open_window(settings(&target, cx), cx, move |w, cx| {
        #[cfg(test)]
        size_hidden(w, &target, cx);
        cx.new(|cx| Studio::new(desk, target, w, cx))
    })
    .detach_and_log_err(cx);
}

fn start(desk: Shared, address: Option<String>, cx: &mut App) {
    let chosen = address
        .or_else(|| desk.borrow().history.servers.first().cloned())
        .unwrap_or_default();
    open(desk, Destination::Connect(chosen), cx);
}
fn matches_keywords(query: &str, values: impl IntoIterator<Item = impl AsRef<str>>) -> bool {
    if query.trim().is_empty() {
        return true;
    }
    let fields = values
        .into_iter()
        .map(|field| field.as_ref().to_lowercase())
        .collect::<Vec<_>>();
    query
        .split_whitespace()
        .all(|word| fields.iter().any(|field| field.contains(word)))
}
fn boot(cx: &mut App) -> Shared {
    gpui_kit::init(cx);
    gpui_kit::component::set_locale("zh-CN");
    let desk = Shared::default();
    match data_dir().and_then(|dir| fs::read(dir.join("start.json"))) {
        Ok(bytes) => match serde_json::from_slice(&bytes) {
            Ok(data) => desk.borrow_mut().history = data,
            Err(e) => eprintln!("偏好文件格式错误，{e}"),
        },
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => eprintln!("读取偏好失败，{e}"),
        _ => {}
    }
    if let Some(dark) = desk.borrow().history.dark {
        use gpui_kit::component::{Theme, ThemeMode};
        Theme::change(
            if dark {
                ThemeMode::Dark
            } else {
                ThemeMode::Light
            },
            None,
            cx,
        );
    }
    track_windows(&desk, cx);
    desk
}

fn track_windows(desk: &Shared, cx: &mut App) {
    let session = desk.clone();
    cx.on_window_closed(move |cx, id| {
        session
            .borrow_mut()
            .windows
            .retain(|_, (h, _)| h.window_id() != id);
        if cx.windows().is_empty() {
            cx.quit()
        }
    })
    .detach();
}
const LICENSES: &str = concat!(
    "TraaAuth ",
    env!("CARGO_PKG_VERSION"),
    "\n",
    env!("CARGO_PKG_REPOSITORY"),
    "\n\n",
    include_str!("../../LICENSE"),
    "\n\n",
    include_str!("../licenses/Apache-2.0.txt"),
    "\n\n",
    include_str!("../licenses/Lucide.txt"),
    "\n\n",
    include_str!(concat!(env!("OUT_DIR"), "/dependencies.txt"))
);

fn main() {
    if std::env::args_os()
        .nth(1)
        .is_some_and(|arg| arg == "--licenses")
    {
        print!("{LICENSES}");
        return;
    }
    gpui_kit::application()
        .with_assets(gpui_kit::assets::Assets)
        .run(|cx| {
            let desk = boot(cx);
            let mut args = std::env::args().skip(1);
            let address = match args.next().as_deref() {
                Some("--server") => Some(args.next().unwrap_or_default()),
                _ => None,
            };
            start(desk, address, cx);
        });
}

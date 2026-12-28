#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]
mod catalog;
#[cfg(test)]
mod live;
mod remote;
mod studio;
mod workspace;

use gpui_kit::prelude::FluentBuilder as _;
use gpui_kit::{
    component::{Disableable, StyleSized, TitleBar, h_flex, scroll::ScrollableElement, v_flex},
    *,
};
use serde::{Deserialize, Serialize};
use std::{
    cell::RefCell,
    collections::HashMap,
    fs,
    path::PathBuf,
    rc::Rc,
    sync::mpsc::{self, Receiver, Sender},
};
use studio::Studio;

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct History {
    servers: Vec<String>,
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    server_notes: HashMap<String, String>,
    dark: Option<bool>,
}
impl History {
    fn server_label(&self, url: &str) -> String {
        self.server_notes
            .get(url)
            .map_or_else(|| url.to_owned(), |note| format!("{note} · {url}"))
    }
    fn remember_server(&mut self, url: &str) {
        self.servers.retain(|old| old != url);
        self.servers.insert(0, url.to_owned());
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

enum SaveMessage {
    Snapshot(History),
    Flush(Sender<()>),
}

// 单个写线程串行落盘，合并连续快照为最新一份；Flush 在写完此前快照后应答。
fn run_writer(rx: Receiver<SaveMessage>, mut write: impl FnMut(&History)) {
    while let Ok(first) = rx.recv() {
        let mut latest = None;
        let mut flushed = Vec::new();
        let mut next = Some(first);
        while let Some(message) = next {
            match message {
                SaveMessage::Snapshot(history) => latest = Some(history),
                SaveMessage::Flush(ack) => flushed.push(ack),
            }
            next = rx.try_recv().ok();
        }
        if let Some(history) = latest {
            write(&history);
        }
        for ack in flushed {
            let _delivered = ack.send(());
        }
    }
}

#[derive(Default)]
struct Saver {
    tx: Option<Sender<SaveMessage>>,
}

impl Saver {
    fn send(&mut self, history: History) {
        let tx = self.tx.get_or_insert_with(|| {
            let (tx, rx) = mpsc::channel();
            std::thread::Builder::new()
                .name("traaauth-save".into())
                .spawn(move || {
                    run_writer(rx, |history| {
                        if let Err(e) = data_dir()
                            .map_err(|e| e.to_string())
                            .and_then(|dir| history.store(dir))
                        {
                            eprintln!("偏好保存失败，{e}");
                        }
                    });
                })
                .expect("启动偏好保存线程");
            tx
        });
        if tx.send(SaveMessage::Snapshot(history)).is_err() {
            self.tx = None;
        }
    }

    fn flush(&mut self, history: History) {
        self.send(history);
        let Some(tx) = &self.tx else {
            return;
        };
        let (ack, done) = mpsc::channel();
        let sent = tx.send(SaveMessage::Flush(ack)).is_ok();
        if !sent || done.recv().is_err() {
            self.tx = None;
        }
    }
}

// 每个服务器地址一个窗口；软件和服务器资源都在该窗口内就地切换。
#[derive(Default)]
struct Desktop {
    history: History,
    windows: HashMap<String, (AnyWindowHandle, WeakEntity<Studio>)>,
    saver: Saver,
}

impl Desktop {
    fn save_now(&mut self) {
        if self.saver.tx.is_none() {
            return;
        }
        let history = self.history.clone();
        self.saver.flush(history);
    }
}
type Shared = Rc<RefCell<Desktop>>;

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

fn persist(desk: &Shared, _cx: &mut App) {
    if cfg!(test) {
        return;
    }
    let data = desk.borrow().history.clone();
    desk.borrow_mut().saver.send(data);
}
fn settings(cx: &App) -> WindowOptions {
    let window_bounds = cx.primary_display().map(|screen| {
        let available = screen.visible_bounds();
        let width = (available.size.width.as_f32() * 0.72).clamp(900.0, 1180.0);
        let height = (available.size.height.as_f32() * 0.78).clamp(560.0, 760.0);
        let initial = size(px(width), px(height));
        WindowBounds::Windowed(Bounds::centered_at(available.center(), initial))
    });
    WindowOptions {
        window_bounds,
        window_min_size: Some(size(px(520.0), px(420.0))),
        show: !cfg!(test) && std::env::var_os("TRAAUTH_TEST_HIDDEN").is_none(),
        ..TitleBar::window_options()
    }
}

#[cfg(test)]
fn size_hidden(w: &mut Window, cx: &App) {
    if let Some(WindowBounds::Windowed(bounds)) = settings(cx).window_bounds {
        w.resize(bounds.size)
    }
}

fn activate(desk: &Shared, key: &str, current: Option<gpui::WindowId>, cx: &mut App) -> bool {
    let handle = desk.borrow().windows.get(key).map(|item| item.0);
    handle.is_some_and(|h| {
        if Some(h.window_id()) == current {
            return false;
        }
        h.update(cx, |_, w, _| {
            if !cfg!(test) {
                w.activate_window()
            }
        })
        .is_ok()
    })
}

fn open(desk: Shared, address: Option<String>, cx: &mut App) {
    let key = address.clone().unwrap_or_default();
    if activate(&desk, &key, None, cx) {
        return;
    }
    gpui_kit::open_window(settings(cx), cx, move |w, cx| {
        #[cfg(test)]
        size_hidden(w, cx);
        cx.new(|cx| Studio::new(desk, address, w, cx))
    })
    .detach_and_log_err(cx);
}

fn start(desk: Shared, address: Option<String>, cx: &mut App) {
    let chosen = address.or_else(|| desk.borrow().history.servers.first().cloned());
    open(desk, chosen, cx);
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
    {
        use gpui_kit::component::{Theme, ThemeMode};
        match desk.borrow().history.dark {
            Some(dark) => Theme::change(
                if dark {
                    ThemeMode::Dark
                } else {
                    ThemeMode::Light
                },
                None,
                cx,
            ),
            None => Theme::sync_system_appearance(None, cx),
        }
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
            session.borrow_mut().save_now();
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

fn server_argument(mut args: impl Iterator<Item = String>) -> Option<String> {
    match args.next().as_deref() {
        Some("--server") => args.next().filter(|address| !address.trim().is_empty()),
        _ => None,
    }
}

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
            let address = server_argument(std::env::args().skip(1));
            start(desk, address, cx);
        });
}

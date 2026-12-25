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
        list::ListItem,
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
    #[serde(default)]
    opened_at: i64,
    url: String,
    id: String,
    name: String,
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
        self.recent.truncate(12);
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
    windows: HashMap<String, AnyWindowHandle>,
    local: Option<WeakEntity<Studio>>,
    sessions: HashMap<String, Remote>,
}
type Shared = Rc<RefCell<Desktop>>;
fn now() -> i64 {
    jiff::Timestamp::now().as_second()
}
fn when_opened(stamp: i64) -> String {
    if stamp == 0 {
        return String::new();
    }
    let age = now().saturating_sub(stamp);
    if age < 60 {
        return "刚刚".into();
    }
    if age < 3600 {
        return format!("{} 分钟前", age / 60);
    }
    let Ok(timestamp) = jiff::Timestamp::from_second(stamp) else {
        return String::new();
    };
    let zone = jiff::tz::TimeZone::system();
    let date = zone.to_datetime(timestamp).date();
    let today = zone.to_datetime(jiff::Timestamp::now()).date();
    if date == today {
        return format!("{} 小时前", age / 3600);
    }
    if date.tomorrow().ok() == Some(today) {
        return "昨天".into();
    }
    format!("{} 月 {} 日", date.month(), date.day())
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
fn data_dir() -> PathBuf {
    catalog::workspace_root().with_file_name(".local")
}
fn persist(desk: &Shared, cx: &mut App) {
    if let Some(start) = desk.borrow().windows.get("start").copied() {
        cx.defer(move |cx| {
            if let Err(e) = start.update(cx, |_, w, _| w.refresh()) {
                eprintln!("快速开始窗口已关闭，{e}");
            }
        });
    }
    if cfg!(test) {
        return;
    }
    let data = desk.borrow().history.clone();
    cx.background_executor()
        .spawn(async move {
            if let Err(e) = data.store(data_dir()) {
                eprintln!("偏好保存失败，{e}");
            }
        })
        .detach();
}
fn settings(small: bool, cx: &App) -> WindowOptions {
    let window_bounds = cx.primary_display().map(|screen| {
        let available = screen.bounds().size;
        let scale = if small { 0.47 } else { 0.86 };
        WindowBounds::Windowed(Bounds::centered(
            None,
            size(
                available.width * scale,
                available.height * if small { 0.5 } else { 0.91 },
            ),
            cx,
        ))
    });
    WindowOptions {
        window_bounds,
        show: !cfg!(test) && std::env::var_os("TRAAUTH_TEST_HIDDEN").is_none(),
        ..TitleBar::window_options()
    }
}
// Windows 隐藏窗不会执行 ShowWindow 触发的初始尺寸设置。
#[cfg(test)]
fn size_hidden(w: &mut Window, cx: &App, small: bool) {
    if let Some(WindowBounds::Windowed(bounds)) = settings(small, cx).window_bounds {
        w.resize(bounds.size)
    }
}
fn activate(desk: &Shared, key: &str, cx: &mut App) -> bool {
    let handle = desk.borrow().windows.get(key).copied();
    handle.is_some_and(|h| {
        h.update(cx, |_, w, _| {
            if !cfg!(test) {
                w.activate_window()
            }
        })
        .is_ok()
    })
}
fn start(desk: Shared, cx: &mut App) {
    if activate(&desk, "start", cx) {
        return;
    }
    gpui_kit::open_window(settings(true, cx), cx, move |w, cx| {
        #[cfg(test)]
        size_hidden(w, cx, true);
        w.set_window_title("快速开始 · TraaAuth");
        desk.borrow_mut()
            .windows
            .insert("start".into(), w.window_handle());
        cx.new(|cx| Launcher::new(desk, w, cx))
    })
    .detach_and_log_err(cx);
}
#[derive(Clone)]
enum Destination {
    Local(String),
    Connect(String, Option<String>),
    App(String, Remote, Value),
    Maintenance(String, Remote),
}
fn open(desk: Shared, target: Destination, cx: &mut App) {
    open_target(desk, target, None, cx);
}
fn open_target(
    desk: Shared,
    target: Destination,
    launcher: Option<WeakEntity<Launcher>>,
    cx: &mut App,
) -> bool {
    if let Destination::Connect(url, Some(id)) = &target
        && activate(&desk, &format!("{url}/{}", json!(id)), cx)
    {
        return false;
    }
    let key = match &target {
        Destination::App(url, _, app) => format!("{url}/{}", app["id"]),
        Destination::Maintenance(url, _) => format!("maintenance:{url}"),
        _ => "local".into(),
    };
    if activate(&desk, &key, cx) {
        if key == "local" {
            let local = desk.borrow().local.clone().and_then(|v| v.upgrade());
            let handle = desk.borrow().windows["local"];
            if let Some(local) = local
                && let Err(e) = handle.update(cx, |_, w, cx| {
                    local.update(cx, |s, cx| s.visit(target, w, cx))
                })
            {
                eprintln!("切换页面失败，{e}");
            }
        }
        return false;
    }
    let task = gpui_kit::open_window(settings(false, cx), cx, move |w, cx| {
        desk.borrow_mut()
            .windows
            .insert(key.clone(), w.window_handle());
        #[cfg(test)]
        size_hidden(w, cx, false);
        let view = cx.new(|cx| Studio::new(desk.clone(), target, w, cx));
        if key == "local" {
            desk.borrow_mut().local = Some(view.downgrade());
        }
        view
    });
    if let Some(launcher) = launcher {
        cx.spawn(async move |cx| {
            let result = task.await;
            cx.update(|cx| {
                if let Some(view) = launcher.upgrade() {
                    view.update(cx, |s, cx| {
                        s.opening = false;
                        s.error = result.err().map(|e| format!("工作台打开失败，{e}"));
                        cx.notify();
                    });
                }
            });
        })
        .detach();
    } else {
        task.detach_and_log_err(cx)
    }
    true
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
struct Launcher {
    desk: Shared,
    search: Entity<InputState>,
    cursor: usize,
    scroll: ScrollHandle,
    opening: bool,
    error: Option<String>,
}
impl Launcher {
    fn new(desk: Shared, w: &mut Window, cx: &mut Context<Self>) -> Self {
        let search =
            cx.new(|cx| InputState::new(w, cx).placeholder("搜索软件或服务器，空格分隔关键词"));
        search.update(cx, |s, cx| s.focus(w, cx));
        cx.subscribe_in(&search, w, |this, _, event: &InputEvent, _, cx| {
            match event {
                InputEvent::Change => {
                    this.cursor = 0;
                    this.scroll.scroll_to_item(0)
                }
                InputEvent::PressEnter { .. } => {
                    if let Some((_, dest, _)) = this.matches(cx).into_iter().nth(this.cursor) {
                        this.launch(dest, cx)
                    }
                }
                _ => return,
            }
            cx.notify();
        })
        .detach();
        Self {
            desk,
            search,
            cursor: 0,
            scroll: ScrollHandle::new(),
            opening: false,
            error: None,
        }
    }
    fn launch(&mut self, target: Destination, cx: &mut Context<Self>) {
        if self.opening {
            return;
        }
        self.error = None;
        self.opening = open_target(self.desk.clone(), target, Some(cx.weak_entity()), cx);
        cx.notify();
    }
    fn matches(&self, cx: &App) -> Vec<(String, Destination, i64)> {
        let filter = self.search.read(cx).value().to_lowercase();
        let desk = self.desk.borrow();
        let history = &desk.history;
        history
            .recent
            .iter()
            .map(|r| (&r.name, &r.url, Some(&r.id), r.opened_at))
            .chain(
                history
                    .servers
                    .iter()
                    .map(|url| (history.server_notes.get(url).unwrap_or(url), url, None, 0)),
            )
            .filter(|(name, url, _, _)| {
                filter.is_empty()
                    || matches_keywords(&filter, [name.as_str(), &history.server_label(url)])
            })
            .map(|(name, url, id, opened)| {
                (
                    name.clone(),
                    Destination::Connect(url.clone(), id.cloned()),
                    opened,
                )
            })
            .collect()
    }
}
impl Render for Launcher {
    fn render(&mut self, w: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        use gpui_kit::component::{
            Icon, Size, StyleSized,
            kbd::Kbd,
            menu::{DropdownMenu, PopupMenuItem},
            spinner::Spinner,
            text::TextView,
            toolbar::Toolbar,
        };
        let compact = w.bounds().size.width < w.rem_size() * 34.;
        let matches = self.matches(cx);
        let count = matches.len();
        let query = self.search.read(cx).value();
        let searching = !query.trim().is_empty();
        let mut rows = v_flex()
            .id("recent")
            .overflow_y_scroll()
            .track_scroll(&self.scroll)
            .vertical_scrollbar(&self.scroll)
            .flex_1()
            .min_h_0();
        for (i, (title, dest, opened)) in matches.into_iter().enumerate() {
            let Destination::Connect(url, id) = &dest else {
                continue;
            };
            let d = self.desk.borrow();
            let active = id
                .as_ref()
                .is_some_and(|id| d.windows.contains_key(&format!("{url}/{}", json!(id))));
            let action = if active {
                "激活窗口"
            } else if id.is_some() {
                "转到软件"
            } else {
                "连接服务器"
            };
            let selected = self.cursor == i;
            let detail = if id.is_some() {
                d.history.server_label(url)
            } else if d.history.server_notes.contains_key(url) {
                url.clone()
            } else {
                "服务器".to_owned()
            };
            let icon = if id.is_some() {
                IconName::LayoutDashboard
            } else {
                IconName::Network
            };
            let key = format!("recent-{url}-{id:?}");
            let content = Toolbar::new(SharedString::from(format!("item-{key}")))
                .small()
                .w_full()
                .content(Icon::new(icon).xsmall())
                .content(
                    v_flex()
                        .flex_1()
                        .min_w_0()
                        .child(
                            Label::new(title.clone()).truncate().when_some(
                                query
                                    .split_whitespace()
                                    .find(|k| title.to_lowercase().contains(&k.to_lowercase())),
                                |v, k| v.highlights(k),
                            ),
                        )
                        .child(Label::new("").secondary(detail).truncate()),
                )
                .content(Label::new("").secondary(if active {
                    "已打开".into()
                } else {
                    when_opened(opened)
                }));
            let row = ListItem::new(SharedString::from(key))
                .selected(selected)
                .accessibility_label(format!("{title} {} {action}", d.history.server_label(url)))
                .child(content)
                .on_mouse_enter(cx.listener(move |s, _, _, cx| {
                    if s.cursor != i {
                        s.cursor = i;
                        cx.notify()
                    }
                }))
                .on_click(cx.listener(move |s, _, _, cx| s.launch(dest.clone(), cx)));
            rows = rows.child(row);
        }
        if count == 0 {
            rows = rows.child(
                Empty::new().header(
                    EmptyHeader::new()
                        .title(EmptyTitle::new().child(if searching {
                            "没有匹配项"
                        } else {
                            "还没有最近使用的软件"
                        }))
                        .description(EmptyDescription::new().child(if searching {
                            "换个关键词，或按 Esc 清除搜索"
                        } else {
                            "连接服务器并打开软件后，会显示在这里"
                        })),
                ),
            );
        }
        let mut actions = Toolbar::new("start-actions").small().w_full().flex_wrap();
        for (id, label, icon) in [
            ("create", "新建软件", IconName::Plus),
            ("add", "连接服务器", IconName::Network),
            ("resources", "本地资源", IconName::FolderOpen),
        ] {
            actions = actions.child(
                Button::new(id)
                    .ghost()
                    .when(id == "add" && count == 0 && !searching, |v| v.primary())
                    .when(!compact, |v| v.icon(icon))
                    .label(label)
                    .on_click(
                        cx.listener(move |s, _, _, cx| s.launch(Destination::Local(id.into()), cx)),
                    ),
            );
        }
        let weak = cx.weak_entity();
        let more = Button::new("more")
            .small()
            .ghost()
            .icon(IconName::Ellipsis)
            .accessibility_label("更多")
            .tooltip("更多")
            .when(!compact, |v| v.label("更多"))
            .dropdown_menu_with_anchor(Anchor::BottomRight, move |mut menu, _, _| {
                for (id, label, icon) in [
                    ("servers", "服务器", IconName::Network),
                    ("preferences", "偏好设置", IconName::Settings),
                    ("manual", "使用手册", IconName::BookOpen),
                ] {
                    let weak = weak.clone();
                    menu = menu.item(PopupMenuItem::new(label).icon(icon).on_click(
                        move |_, _, cx| {
                            if let Some(view) = weak.upgrade() {
                                view.update(cx, |s, cx| s.launch(Destination::Local(id.into()), cx))
                            }
                        },
                    ));
                }
                menu
            });
        v_flex()
            .size_full()
            .id("launcher")
            .on_key_down(cx.listener(move |s, e: &KeyDownEvent, w, cx| {
                match e.keystroke.key.as_str() {
                    "down" => s.cursor = (s.cursor + 1).min(count.saturating_sub(1)),
                    "up" => s.cursor = s.cursor.saturating_sub(1),
                    "escape" => s.search.update(cx, |v, cx| v.set_value("", w, cx)),
                    _ => return,
                }
                s.scroll.scroll_to_item(s.cursor);
                cx.notify()
            }))
            .child(
                TitleBar::new().border_b_0().child(
                    Toolbar::new("launcher-title")
                        .small()
                        .h_full()
                        .content(
                            h_flex()
                                .input_h(Size::XSmall)
                                .aspect_square()
                                .child(brand().w_full()),
                        )
                        .content(TextView::markdown("app-title", "**TraaAuth**"))
                        .content(Label::new("").secondary("快速开始")),
                ),
            )
            .child(
                Toolbar::new("search-tools")
                    .with_size(Size::Medium)
                    .w_full()
                    .content(
                        Input::new(&self.search)
                            .small()
                            .aria_label("搜索软件或服务器")
                            .prefix(Icon::new(IconName::Search).small())
                            .cleanable(true)
                            .w_full(),
                    ),
            )
            .when_some(self.error.clone(), |v, message| {
                v.child(Label::new(message))
            })
            .child(
                ListItem::new("recent-heading").disabled(true).child(
                    h_flex()
                        .w_full()
                        .justify_between()
                        .child(Label::new("").secondary(if searching {
                            format!("搜索结果（{count}）")
                        } else {
                            "最近使用".into()
                        }))
                        .child(
                            Toolbar::new("keyboard-hints")
                                .xsmall()
                                .when(self.opening, |v| {
                                    v.content(Spinner::new().small()).content("正在打开工作台…")
                                })
                                .when(!self.opening && !compact && count > 0, |v| {
                                    v.content(Kbd::label("↑ ↓"))
                                        .content("选择")
                                        .content(Kbd::label("Enter"))
                                        .content("打开")
                                })
                                .when(!self.opening && !compact && searching && count > 0, |v| {
                                    v.content(Kbd::label("Esc")).content("清除")
                                }),
                        ),
                ),
            )
            .child(rows)
            .child(actions.content(h_flex().flex_1()).content(more))
    }
}
fn boot(cx: &mut App) -> Shared {
    gpui_kit::init(cx);
    gpui_kit::component::set_locale("zh-CN");
    let desk = Shared::default();
    match fs::read(data_dir().join("start.json")) {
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
    let session = desk.clone();
    cx.on_window_closed(move |cx, id| {
        session
            .borrow_mut()
            .windows
            .retain(|_, h| h.window_id() != id);
        if cx.windows().is_empty() {
            cx.quit()
        }
    })
    .detach();
    desk
}
fn main() {
    gpui_kit::application()
        .with_assets(gpui_kit::assets::Assets)
        .run(|cx| {
            let desk = boot(cx);
            start(desk, cx);
        });
}

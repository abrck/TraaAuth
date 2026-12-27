use super::*;
use gpui_kit::component::{
    ActiveTheme, IconName, Sizable, Size, TitleBar,
    alert::Alert,
    button::*,
    label::Label,
    menu::{DropdownMenu, PopupMenuItem},
    sidebar::*,
    tag::Tag,
};
use serde_json::Value;

pub(super) fn pointer(value: &Value, path: &str) -> Value {
    if path.is_empty() || path == "/" {
        return value.clone();
    }
    value.pointer(path).cloned().unwrap_or(Value::Null)
}

fn map_key(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        other => other.to_string(),
    }
}

fn map_label(values: Option<&Value>, key: &str) -> Option<(String, String)> {
    let entry = values?.get(key)?;
    match entry {
        Value::String(label) => Some((label.clone(), "default".into())),
        Value::Array(pair) => Some((
            pair.first()?.as_str()?.to_owned(),
            pair.get(1)
                .and_then(Value::as_str)
                .unwrap_or("default")
                .to_owned(),
        )),
        _ => None,
    }
}

pub(super) fn raw_text(value: &Value) -> String {
    match value {
        Value::Null => "—".into(),
        Value::String(text) => text.clone(),
        Value::Bool(flag) => {
            if *flag {
                "是".into()
            } else {
                "否".into()
            }
        }
        other => other.to_string(),
    }
}

fn format_time(value: &Value, pattern: &str) -> Option<String> {
    let seconds = value.as_f64()?;
    let time = jiff::Timestamp::from_second(seconds as i64).ok()?;
    Some(
        time.to_zoned_datetime(jiff::tz::TimeZone::UTC)
            .strftime(pattern)
            .to_string(),
    )
}

fn format_logtime(value: &Value) -> Option<String> {
    let millis = value.as_i64()?;
    let time = jiff::Timestamp::from_millisecond(millis).ok()?;
    Some(
        time.to_zoned_datetime(jiff::tz::TimeZone::UTC)
            .strftime("%m-%d %H:%M:%S")
            .to_string(),
    )
}

pub(super) fn format_with(
    format: &str,
    values: Option<&Value>,
    of: &[Value],
    sep: &str,
    value: &Value,
) -> String {
    match format {
        "secret" => match value.as_str() {
            Some(text) => {
                let chars: Vec<char> = text.chars().collect();
                if chars.len() > 4 {
                    format!(
                        "••••  {}",
                        chars[chars.len() - 4..].iter().collect::<String>()
                    )
                } else {
                    "••••".into()
                }
            }
            None => "—".into(),
        },
        "time" => format_time(value, "%Y-%m-%d %H:%M").unwrap_or_else(|| raw_text(value)),
        "date" => format_time(value, "%Y-%m-%d").unwrap_or_else(|| raw_text(value)),
        "logtime" => format_logtime(value).unwrap_or_else(|| raw_text(value)),
        "bool" => match value {
            Value::Bool(flag) => {
                if *flag {
                    "是".into()
                } else {
                    "否".into()
                }
            }
            _ => raw_text(value),
        },
        "tag" => {
            let key = map_key(value);
            map_label(values, &key)
                .map(|(label, _)| label)
                .unwrap_or_else(|| raw_text(value))
        }
        "list" => match value.as_array() {
            Some(items) => items
                .iter()
                .map(|item| {
                    if of.is_empty() {
                        raw_text(item)
                    } else {
                        of.iter()
                            .filter_map(|path| item.pointer(path.as_str()?).map(raw_text))
                            .collect::<Vec<_>>()
                            .join(sep)
                    }
                })
                .collect::<Vec<_>>()
                .join("\n"),
            None => raw_text(value),
        },
        _ => raw_text(value),
    }
}

pub(super) fn format_text(format: &str, column: Option<&Value>, value: &Value) -> String {
    let values = column.and_then(|column| column.get("values"));
    let of = column
        .and_then(|column| column["of"].as_array())
        .map_or(&[][..], Vec::as_slice);
    let sep = column
        .and_then(|column| column["sep"].as_str())
        .unwrap_or(" ");
    format_with(format, values, of, sep, value)
}

pub(super) fn info_text(pair: &Value, record: &Value) -> String {
    let path = pair[0].as_str().unwrap_or("");
    let format = pair.get(2).and_then(Value::as_str).unwrap_or("text");
    let values = pair.get(3);
    let value = pointer(record, path);
    format_with(format, values, &[], " ", &value)
}

pub(super) fn info_value(pair: &Value, record: &Value) -> String {
    info_text(pair, record)
}

pub(super) fn export_text(format: &str, value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(text) if matches!(format, "text" | "code" | "secret") => text.clone(),
        other if matches!(format, "text" | "code" | "secret") => other.to_string(),
        other => format_text(format, None, other),
    }
}

pub(super) fn cell_element(column: &Value, value: &Value) -> AnyElement {
    let format = column["format"].as_str().unwrap_or("text");
    if format == "tag" {
        let key = map_key(value);
        let (label, tone) = map_label(column.get("values"), &key)
            .unwrap_or_else(|| (raw_text(value), "default".into()));
        let tag = match tone.as_str() {
            "success" => Tag::success(),
            "danger" => Tag::danger(),
            "warning" => Tag::warning(),
            "info" => Tag::info(),
            _ => Tag::secondary(),
        };
        return tag.outline().small().child(label).into_any_element();
    }
    Label::new(format_text(format, Some(column), value))
        .selectable(true)
        .whitespace_normal()
        .overflow_hidden()
        .into_any_element()
}

pub(super) fn icon_for(name: &str) -> Option<IconName> {
    Some(match name {
        "layout-dashboard" => IconName::LayoutDashboard,
        "gallery-vertical-end" => IconName::GalleryVerticalEnd,
        "file-text" => IconName::FileText,
        "hard-drive" => IconName::HardDrive,
        "folder-open" => IconName::FolderOpen,
        "folder" => IconName::Folder,
        "settings" => IconName::Settings,
        "book-open" => IconName::BookOpen,
        "network" => IconName::Network,
        "plus" => IconName::Plus,
        "arrow-up" => IconName::ArrowUp,
        "arrow-right" => IconName::ArrowRight,
        "globe" => IconName::Globe,
        "square-terminal" => IconName::SquareTerminal,
        "triangle-alert" => IconName::TriangleAlert,
        "user" => IconName::User,
        "cpu" => IconName::Cpu,
        "refresh-cw" => IconName::RefreshCw,
        "chevron-down" => IconName::ChevronDown,
        "chevron-left" => IconName::ChevronLeft,
        "chevron-right" => IconName::ChevronRight,
        "ellipsis" => IconName::Ellipsis,
        "sun" => IconName::Sun,
        "moon" => IconName::Moon,
        "copy" => IconName::Copy,
        "eye" => IconName::Eye,
        "search" => IconName::Search,
        _ => return None,
    })
}

pub fn render(studio: &mut Studio, _w: &mut Window, cx: &mut Context<Studio>) -> AnyElement {
    let locked = studio.needs_login();
    let brand_name = if locked {
        studio
            .login
            .as_ref()
            .and_then(|form| form.page.as_ref())
            .map(|page| page.brand.clone())
            .unwrap_or_else(|| "TraaAuth".into())
    } else if studio.commands.brand.is_empty() {
        "TraaAuth".into()
    } else {
        studio.commands.brand.clone()
    };
    let mut left = h_flex().h_full().min_w_0().gap_2();
    left = left.child(
        h_flex()
            .input_h(Size::XSmall)
            .aspect_square()
            .child(crate::brand().w_full()),
    );
    left = left.child(Label::new(brand_name).truncate());
    let connected = studio.source.connection().is_some();
    let has_servers = !studio.desk.borrow().history.servers.is_empty();
    if connected || (studio.login.is_some() && has_servers) {
        left = left.child(server_picker(studio, cx));
    }
    if connected && !locked {
        if matches!(studio.source, Workspace::Cloud(..)) {
            let center = studio.center_label.clone();
            left = left
                .child(
                    Button::new("breadcrumb-center")
                        .ghost()
                        .small()
                        .label(center)
                        .on_click(cx.listener(|s, _, w, cx| s.open_center(w, cx))),
                )
                .child(IconName::ChevronRight)
                .child(software_picker(studio, cx));
        } else if matches!(studio.source, Workspace::Maintenance(_)) {
            let label = studio
                .catalog
                .page(&studio.page)
                .map(|page| page.label.clone())
                .unwrap_or_default();
            left = left.child(Label::new(label));
        } else if studio.page != studio.catalog.home {
            let label = studio
                .catalog
                .page(&studio.page)
                .map(|page| page.label.clone())
                .unwrap_or_default();
            if !label.is_empty() {
                left = left.child(IconName::ChevronRight).child(Label::new(label));
            }
        }
    }
    let mut right = h_flex().h_full().gap_1().items_center();
    if studio.inflight > 0 || studio.scope_busy {
        right = right.child(Spinner::new().small());
    }
    let title = TitleBar::new()
        .border_b_0()
        .bg(cx.theme().background)
        .on_close_window(cx.listener(|s, _, w, cx| {
            if !s.documents.has_drafts(cx) {
                w.remove_window();
            }
        }))
        .child(
            h_flex()
                .w_full()
                .h_full()
                .justify_between()
                .child(left)
                .child(right),
        );
    let root = v_flex()
        .size_full()
        .bg(cx.theme().background)
        .text_color(cx.theme().foreground)
        .child(title)
        .id("studio");
    if locked {
        return root
            .on_key_down(cx.listener(key_down))
            .child(Studio::surface(studio, cx))
            .into_any_element();
    }
    let mut body = v_flex().flex_1().min_h_0().gap_0();
    if studio.scope_busy {
        body = body.child(
            h_flex()
                .p_3()
                .gap_2()
                .child(Spinner::new().small())
                .child(Label::new("正在加载…").text_color(cx.theme().muted_foreground)),
        );
    }
    let entity = cx.entity();
    let content = page_content(studio, &entity, cx);
    let inner = if matches!(studio.source, Workspace::Workbench(_)) {
        h_flex()
            .flex_1()
            .min_h_0()
            .items_stretch()
            .child(launcher::quick_panel(studio, cx))
            .child(content)
    } else {
        h_flex()
            .flex_1()
            .min_h_0()
            .items_stretch()
            .child(sidebar(studio, cx))
            .child(content)
    };
    root.on_key_down(cx.listener(key_down))
        .child(body.child(inner))
        .into_any_element()
}

fn page_content(studio: &Studio, entity: &Entity<Studio>, cx: &mut Context<Studio>) -> AnyElement {
    let mut content = v_flex()
        .id("page-scroll")
        .flex_1()
        .min_w_0()
        .min_h_0()
        .overflow_y_scrollbar()
        .px_6()
        .py_4()
        .gap_4();
    let workbench = matches!(studio.source, Workspace::Workbench(_));
    if workbench
        && studio.page != studio.catalog.home
        && studio.catalog.page(&studio.page).is_some()
    {
        let home = studio.catalog.home.clone();
        let label = studio
            .catalog
            .page(&home)
            .map(|page| page.label.clone())
            .unwrap_or_else(|| "快速开始".into());
        content = content.child(
            h_flex().child(
                Button::new("back-home")
                    .ghost()
                    .small()
                    .icon(IconName::ChevronLeft)
                    .label(label)
                    .on_click(
                        cx.listener(move |s, _, w, cx| s.navigate(home.clone(), None, w, cx)),
                    ),
            ),
        );
    }
    let active = studio.catalog.page(&studio.page).map(|page| {
        (
            page.id.clone(),
            page.label.clone(),
            page.description.clone(),
            page.icon.clone(),
            page.blocks.clone(),
        )
    });
    if let Some((id, label, description, icon, blocks)) = active {
        if let Some(icon) = icon.as_deref().and_then(icon_for) {
            content = content.child(
                h_flex()
                    .gap_2()
                    .items_center()
                    .child(Label::new(label).text_xl())
                    .child(icon),
            );
        } else {
            content = content.child(Label::new(label).text_xl());
        }
        if let Some(description) = description {
            content =
                content.child(Label::new(description).text_color(cx.theme().muted_foreground));
        }
        if !studio.message.is_empty() {
            content = content.child(Alert::error(
                SharedString::from("page-message"),
                studio.message.clone(),
            ));
        }
        let explorer_page = blocks.iter().any(|block| block["kind"] == "explorer");
        if explorer_page {
            content = content.child(explorer::explorer_view(studio, entity, cx));
        } else {
            content = content.child(blocks::render_blocks(studio, &id, &blocks, "", entity, cx));
        }
    } else {
        content = content
            .child(Alert::warning(
                SharedString::from("page-missing"),
                studio
                    .message
                    .clone()
                    .if_empty("当前页面不存在，请刷新工作台"),
            ))
            .child(
                Button::new("reload-workspace")
                    .small()
                    .icon(IconName::RefreshCw)
                    .label("重新加载工作台")
                    .on_click(cx.listener(|s, _, w, cx| s.reload_scope(w, cx))),
            );
    }
    content.into_any_element()
}

trait IfEmpty {
    fn if_empty(self, fallback: &str) -> Self;
}
impl IfEmpty for String {
    fn if_empty(self, fallback: &str) -> Self {
        if self.is_empty() {
            fallback.to_owned()
        } else {
            self
        }
    }
}

fn key_down(studio: &mut Studio, event: &KeyDownEvent, w: &mut Window, cx: &mut Context<Studio>) {
    let key = event
        .keystroke
        .unparse(OperatingSystem::Windows)
        .to_lowercase();
    if let Some(id) = studio
        .commands
        .items
        .iter()
        .find(|command| !command.keys.is_empty() && command.keys.eq_ignore_ascii_case(&key))
        .map(|command| command.id.clone())
    {
        cx.stop_propagation();
        studio.command(&id, w, cx);
    }
}

fn sidebar(studio: &Studio, cx: &mut Context<Studio>) -> AnyElement {
    let mut bar = Sidebar::new("navigation");
    for (group, indices) in &studio.catalog.groups {
        let menu = SidebarMenu::new().children(indices.iter().map(|&index| {
            let page = &studio.catalog.pages[index];
            let id = page.id.clone();
            let icon = page
                .icon
                .as_deref()
                .and_then(icon_for)
                .unwrap_or(IconName::LayoutDashboard);
            SidebarMenuItem::new(page.label.clone())
                .id(SharedString::from(format!("nav-{id}")))
                .icon(icon)
                .active(studio.page == id)
                .on_click(cx.listener(move |s, _, w, cx| s.navigate(id.clone(), None, w, cx)))
        }));
        bar = bar.child(SidebarGroup::new(group.clone()).child(menu));
    }
    bar.into_any_element()
}

fn server_picker(studio: &Studio, cx: &mut Context<Studio>) -> AnyElement {
    let weak = cx.weak_entity();
    let label = studio
        .source
        .connection()
        .map(|conn| conn.url.clone())
        .or_else(|| {
            studio
                .login
                .as_ref()
                .map(|form| form.url.clone())
                .filter(|url| !url.is_empty())
        })
        .map(|url| studio.desk.borrow().history.server_label(&url))
        .unwrap_or_else(|| "选择服务器".to_owned());
    Button::new("server-picker")
        .ghost()
        .small()
        .label(label)
        .icon(IconName::ChevronDown)
        .accessibility_label("选择服务器")
        .tooltip("选择服务器")
        .dropdown_menu(move |mut menu, _, cx| {
            let Some(view) = weak.upgrade() else {
                return menu;
            };
            let servers = view.read_with(cx, |studio, _| {
                let desk = studio.desk.borrow();
                desk.history
                    .servers
                    .iter()
                    .map(|url| (url.clone(), desk.history.server_label(url)))
                    .collect::<Vec<_>>()
            });
            for (url, label) in servers {
                let weak = weak.clone();
                menu = menu.item(PopupMenuItem::new(label).on_click(move |_, w, cx| {
                    if let Some(view) = weak.upgrade() {
                        let url = url.clone();
                        view.update(cx, |s, cx| s.choose_server(url, w, cx));
                    }
                }));
            }
            let weak = weak.clone();
            menu.item(
                PopupMenuItem::new("连接其他服务器").on_click(move |_, w, cx| {
                    if let Some(view) = weak.upgrade() {
                        view.update(cx, |s, cx| s.choose_server(String::new(), w, cx));
                    }
                }),
            )
        })
        .into_any_element()
}

fn software_picker(studio: &Studio, cx: &mut Context<Studio>) -> AnyElement {
    let weak = cx.weak_entity();
    let label = studio.app["name"].as_str().unwrap_or_default().to_owned();
    Button::new("software-picker")
        .ghost()
        .small()
        .label(label)
        .icon(IconName::ChevronDown)
        .accessibility_label("切换软件")
        .tooltip("切换软件")
        .dropdown_menu(move |mut menu, _, cx| {
            let Some(view) = weak.upgrade() else {
                return menu;
            };
            let apps = view.read_with(cx, |studio, _| studio.apps.clone());
            for app in apps {
                let Some(id) = app["id"].as_str().map(str::to_owned) else {
                    continue;
                };
                let name = app["name"].as_str().unwrap_or_default().to_owned();
                let weak = weak.clone();
                menu = menu.item(PopupMenuItem::new(name).on_click(move |_, w, cx| {
                    if let Some(view) = weak.upgrade() {
                        let id = id.clone();
                        view.update(cx, |s, cx| s.open_software(id, w, cx));
                    }
                }));
            }
            menu
        })
        .into_any_element()
}

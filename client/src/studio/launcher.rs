use super::*;
use gpui_kit::component::{
    ActiveTheme, IconName,
    button::{Button, ButtonVariants as _},
    group_box::GroupBox,
    label::Label,
    sidebar::{Sidebar, SidebarCollapsible, SidebarGroup, SidebarMenu, SidebarMenuItem},
};

/// 连接后的左侧导航：软件快速跳转列表为主，服务器管理是低频入口。
pub(super) fn quick_panel(studio: &Studio, narrow: bool, cx: &mut Context<Studio>) -> AnyElement {
    let mut software = SidebarMenu::new();
    if studio.apps.is_empty() {
        software = software.child(SidebarMenuItem::new("还没有软件").disable(true));
    } else {
        for app in &studio.apps {
            let Some(id) = app["id"].as_str().map(str::to_owned) else {
                continue;
            };
            let name = app["name"].as_str().unwrap_or_default().to_owned();
            let enabled = app["enabled"].as_bool().unwrap_or(true);
            let item = SidebarMenuItem::new(name)
                .id(SharedString::from(format!("quick-software-{id}")))
                .icon(IconName::Frame)
                .on_click(cx.listener(move |s, _, w, cx| s.open_software(id.clone(), w, cx)));
            let item = if enabled {
                item
            } else {
                item.suffix(|_, cx| {
                    Label::new("已停用")
                        .text_color(cx.theme().muted_foreground)
                        .text_xs()
                })
            };
            software = software.child(item);
        }
    }
    let active_server = studio.page == "server";
    let server = SidebarMenu::new().child(
        SidebarMenuItem::new("管理服务器")
            .id("nav-server")
            .icon(IconName::Network)
            .active(active_server)
            .on_click(cx.listener(|s, _, w, cx| s.navigate("server".into(), None, w, cx))),
    );
    Sidebar::new("launcher")
        .collapsible(SidebarCollapsible::Icon)
        .collapsed(narrow)
        .child(SidebarGroup::new("软件").child(software))
        .child(SidebarGroup::new("服务器").child(server))
        .into_any_element()
}

/// 「管理服务器」页顶部的本机服务器切换与添加入口。
pub(super) fn server_switcher(studio: &Studio, cx: &mut Context<Studio>) -> AnyElement {
    let current = studio.source.connection().map(|conn| conn.url.clone());
    let saved = {
        let desk = studio.desk.borrow();
        desk.history
            .servers
            .iter()
            .map(|url| (url.clone(), desk.history.server_label(url)))
            .collect::<Vec<_>>()
    };
    let mut row = h_flex().flex_wrap().gap_2().items_center();
    for (url, label) in saved {
        let is_current = current.as_deref() == Some(url.as_str());
        let target = url.clone();
        row = row.child(
            Button::new(SharedString::from(format!("switch-server-{url}")))
                .small()
                .label(label)
                .when(is_current, |button| button.primary())
                .on_click(cx.listener(move |s, _, w, cx| s.choose_server(target.clone(), w, cx))),
        );
    }
    row = row.child(
        Button::new("add-server")
            .small()
            .icon(IconName::Plus)
            .label("添加服务器")
            .on_click(cx.listener(|s, _, w, cx| s.choose_server(String::new(), w, cx))),
    );
    GroupBox::new()
        .id("server-switch")
        .title("服务器")
        .child(row)
        .into_any_element()
}

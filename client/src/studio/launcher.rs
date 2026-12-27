use super::*;
use gpui_kit::component::{
    ActiveTheme, IconName,
    label::Label,
    sidebar::{Sidebar, SidebarGroup, SidebarMenu, SidebarMenuItem},
};

/// 快速开始左侧的软件与服务器跳转列表。只承担外壳导航，业务页面仍由服务端提供。
pub(super) fn quick_panel(studio: &Studio, cx: &mut Context<Studio>) -> AnyElement {
    let locked = studio.needs_login();
    let mut bar = Sidebar::new("launcher");
    if !locked {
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
        bar = bar.child(SidebarGroup::new("软件").child(software));
    }
    let mut servers = SidebarMenu::new();
    let connected = studio.source.connection().map(|conn| conn.url.clone());
    let list = {
        let desk = studio.desk.borrow();
        desk.history
            .servers
            .iter()
            .map(|url| (url.clone(), desk.history.server_label(url)))
            .collect::<Vec<_>>()
    };
    if list.is_empty() {
        servers = servers.child(SidebarMenuItem::new("还没有服务器").disable(true));
    } else {
        for (url, label) in list {
            let active = connected.as_deref() == Some(url.as_str());
            let target = url.clone();
            servers = servers.child(
                SidebarMenuItem::new(label)
                    .id(SharedString::from(format!("quick-server-{url}")))
                    .icon(IconName::Network)
                    .active(active)
                    .on_click(
                        cx.listener(move |s, _, w, cx| s.choose_server(target.clone(), w, cx)),
                    ),
            );
        }
    }
    servers = servers.child(
        SidebarMenuItem::new("添加服务器")
            .id("quick-server-add")
            .icon(IconName::Plus)
            .on_click(cx.listener(|s, _, w, cx| s.choose_server(String::new(), w, cx))),
    );
    bar = bar.child(SidebarGroup::new("服务器").child(servers));
    bar.into_any_element()
}

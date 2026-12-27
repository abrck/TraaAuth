use super::*;
use gpui_kit::component::{
    ActiveTheme, IconName,
    label::Label,
    sidebar::{Sidebar, SidebarGroup, SidebarMenu, SidebarMenuItem},
};

/// 快速开始左侧的软件快速跳转列表。服务器切换放在标题栏，低频入口不占侧栏。
pub(super) fn quick_panel(studio: &Studio, cx: &mut Context<Studio>) -> AnyElement {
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
    Sidebar::new("launcher")
        .header(
            h_flex()
                .gap_2()
                .items_center()
                .child(IconName::LayoutDashboard)
                .child(Label::new("快速开始")),
        )
        .child(SidebarGroup::new("软件").child(software))
        .into_any_element()
}

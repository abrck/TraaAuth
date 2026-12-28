use super::*;
use gpui_kit::component::{
    IconName,
    button::{Button, ButtonVariants as _},
    group_box::GroupBox,
};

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

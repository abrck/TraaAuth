use gpui_kit::TaskExt as _;
use gpui_kit::component::{Theme, TitleBar};
use gpui_kit::{
    AppContext as _, Context, IntoElement, ParentElement as _, Render, Styled as _, Window,
    WindowOptions, div, px, size,
};

/// TraaAuth 桌面的启动顺序：资源、初始化、界面语言、系统主题与带标题栏的窗口。
pub fn run() {
    gpui_kit::application()
        .with_assets(gpui_kit::assets::Assets)
        .run(|cx| {
            gpui_kit::init(cx);
            gpui_kit::component::set_locale("zh-CN");
            Theme::sync_system_appearance(None, cx);
            gpui_kit::open_window(
                WindowOptions {
                    window_min_size: Some(size(px(520.), px(420.))),
                    ..TitleBar::window_options()
                },
                cx,
                |_, cx| cx.new(|_| WelcomeView),
            )
            .detach_and_log_err(cx);
        });
}

struct WelcomeView;

impl Render for WelcomeView {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div().size_full().child("TraaAuth")
    }
}

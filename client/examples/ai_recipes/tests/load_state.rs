extern crate gpui_kit as gpui;

use gpui_kit::component::Root;
use gpui_kit::test::TestWindowExt as _;
use gpui_kit::{AppContext as _, TestAppContext};
use traaauth_recipes::load_state::{LoadState, SoftwarePanel};

#[gpui_kit::test]
fn retry_button_recovers_from_an_error(cx: &mut TestAppContext) {
    cx.update(gpui_kit::init);
    let mut panel = None;
    let (_root, cx) = cx.add_window_view(|window, cx| {
        let view = cx.new(|_| SoftwarePanel::new());
        panel = Some(view.clone());
        Root::new(view, window, cx)
    });
    let panel = panel.expect("窗口视图");
    panel.read_with(cx, |view, _| {
        assert!(matches!(view.state(), LoadState::Failed(_)));
        assert_eq!(view.attempts(), 0);
    });
    cx.update(|window, cx| window.click("recipe-panel-retry", cx));
    panel.read_with(cx, |view, _| {
        assert_eq!(view.state(), &LoadState::Ready(vec!["billing", "login"]));
        assert_eq!(view.attempts(), 1);
    });
}

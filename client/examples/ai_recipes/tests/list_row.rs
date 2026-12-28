extern crate gpui_kit as gpui;

use gpui_kit::component::Root;
use gpui_kit::test::TestWindowExt as _;
use gpui_kit::{AppContext as _, TestAppContext};
use traaauth_recipes::list_row::SoftwareList;

#[gpui_kit::test]
fn row_button_and_row_click_update_the_owner(cx: &mut TestAppContext) {
    cx.update(gpui_kit::init);
    let mut list = None;
    let (_root, cx) = cx.add_window_view(|window, cx| {
        let view = cx.new(|_| SoftwareList::new());
        list = Some(view.clone());
        Root::new(view, window, cx)
    });
    let list = list.expect("窗口视图");
    cx.update(|window, cx| window.click("recipe-open-billing", cx));
    list.read_with(cx, |view, _| {
        assert_eq!(view.last_action(), Some("进入 billing"));
    });
    cx.update(|window, cx| window.click("recipe-row-login", cx));
    list.read_with(cx, |view, _| {
        assert_eq!(view.last_action(), Some("打开 login"));
    });
}

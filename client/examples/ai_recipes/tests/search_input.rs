extern crate gpui_kit as gpui;

use gpui_kit::component::Root;
use gpui_kit::{AppContext as _, TestAppContext};
use traaauth_recipes::search_input::SoftwareSearch;

#[gpui_kit::test]
fn typing_filters_matches_after_unrelated_redraws(cx: &mut TestAppContext) {
    cx.update(gpui_kit::init);
    let mut search = None;
    let (_root, cx) = cx.add_window_view(|window, cx| {
        let view = cx.new(|cx| SoftwareSearch::new(window, cx));
        search = Some(view.clone());
        Root::new(view, window, cx)
    });
    let search = search.expect("窗口视图");
    cx.update(|window, cx| {
        let input = search.read(cx).input();
        input.update(cx, |input, cx| input.focus(window, cx));
    });
    cx.simulate_keystrokes("l");
    search.read_with(cx, |view, _| {
        assert_eq!(view.matches(), ["billing", "login"]);
    });
    search.update(cx, |_, cx| cx.notify());
    cx.simulate_keystrokes("o");
    search.read_with(cx, |view, _| {
        assert_eq!(view.matches(), ["login"]);
    });
}

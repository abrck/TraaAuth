use gpui_kit::component::{
    IconName, Sizable as _,
    alert::Alert,
    button::Button,
    empty::{Empty, EmptyHeader, EmptyTitle},
    group_box::{GroupBox, GroupBoxVariants as _},
    h_flex,
    label::Label,
    spinner::Spinner,
    v_flex,
};
use gpui_kit::{
    Context, IntoElement, ParentElement as _, Render, SharedString, Styled as _, Window,
};

#[derive(Debug, PartialEq)]
pub enum LoadState {
    Loading,
    Failed(String),
    Ready(Vec<&'static str>),
}

/// 数据面板的加载、失败与空态：失败时保留原因和「重试」，重试成功后展示条目。
pub struct SoftwarePanel {
    state: LoadState,
    attempts: usize,
}

impl SoftwarePanel {
    pub fn new() -> Self {
        Self {
            state: LoadState::Failed("无法连接服务器".to_owned()),
            attempts: 0,
        }
    }

    pub fn state(&self) -> &LoadState {
        &self.state
    }

    pub fn attempts(&self) -> usize {
        self.attempts
    }

    fn retry(&mut self, cx: &mut Context<Self>) {
        self.attempts += 1;
        self.state = LoadState::Ready(vec!["billing", "login"]);
        cx.notify();
    }
}

impl Default for SoftwarePanel {
    fn default() -> Self {
        Self::new()
    }
}

impl Render for SoftwarePanel {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let body = match &self.state {
            LoadState::Loading => Spinner::new().small().into_any_element(),
            LoadState::Failed(message) => {
                let entity = cx.entity();
                let retry = Button::new("recipe-panel-retry")
                    .small()
                    .icon(IconName::RefreshCw)
                    .label("重试")
                    .on_click(move |_, _, cx| {
                        entity.update(cx, |this, cx| this.retry(cx));
                    });
                v_flex()
                    .gap_2()
                    .items_start()
                    .child(Alert::error(
                        SharedString::from("recipe-panel-error"),
                        message.clone(),
                    ))
                    .child(retry)
                    .into_any_element()
            }
            LoadState::Ready(items) if items.is_empty() => Empty::new()
                .header(EmptyHeader::new().title(EmptyTitle::new().child("暂无数据")))
                .into_any_element(),
            LoadState::Ready(items) => {
                let mut rows = v_flex().gap_0().min_w_0();
                for id in items {
                    rows = rows.child(
                        h_flex()
                            .gap_3()
                            .w_full()
                            .items_center()
                            .child(Label::new(*id)),
                    );
                }
                GroupBox::new()
                    .id(SharedString::from("recipe-panel-list"))
                    .outline()
                    .child(rows)
                    .into_any_element()
            }
        };
        v_flex().size_full().p_4().gap_3().child(body)
    }
}

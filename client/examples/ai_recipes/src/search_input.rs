use gpui_kit::component::{
    ActiveTheme, Icon, IconName, Sizable as _,
    input::{Input, InputEvent, InputState},
    label::Label,
    v_flex,
};
use gpui_kit::{
    AppContext as _, Context, Entity, IntoElement, ParentElement as _, Render, Styled as _,
    Subscription, Window,
};

#[derive(Clone, Copy)]
pub struct Software {
    pub id: &'static str,
    pub name: &'static str,
}

/// 开始页的本地搜索：输入变化只更新匹配结果，不改写输入框本身的值。
pub struct SoftwareSearch {
    query: Entity<InputState>,
    software: Vec<Software>,
    matches: Vec<&'static str>,
    _subscription: Subscription,
}

impl SoftwareSearch {
    pub fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let software = vec![
            Software {
                id: "billing",
                name: "计费服务",
            },
            Software {
                id: "login",
                name: "登录辅助",
            },
            Software {
                id: "ranking",
                name: "排行榜",
            },
        ];
        let query = cx.new(|cx| InputState::new(window, cx).placeholder("搜索软件名称或 ID"));
        let subscription = cx.subscribe_in(&query, window, |this, state, event, _, cx| {
            if matches!(event, InputEvent::Change) {
                let query = state.read(cx).value().to_string();
                this.filter(&query);
                cx.notify();
            }
        });
        Self {
            query,
            matches: software.iter().map(|item| item.id).collect(),
            software,
            _subscription: subscription,
        }
    }

    pub fn input(&self) -> Entity<InputState> {
        self.query.clone()
    }

    pub fn matches(&self) -> &[&'static str] {
        &self.matches
    }

    fn filter(&mut self, query: &str) {
        let query = query.trim().to_lowercase();
        self.matches = self
            .software
            .iter()
            .filter(|item| {
                query.is_empty()
                    || item.id.to_lowercase().contains(&query)
                    || item.name.to_lowercase().contains(&query)
            })
            .map(|item| item.id)
            .collect();
    }
}

impl Render for SoftwareSearch {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let mut results = v_flex().gap_1().min_w_0();
        if self.matches.is_empty() {
            results =
                results.child(Label::new("没有匹配的结果").text_color(cx.theme().muted_foreground));
        }
        for id in &self.matches {
            results = results.child(Label::new(*id));
        }
        v_flex()
            .size_full()
            .p_4()
            .gap_3()
            .child(
                Input::new(&self.query)
                    .small()
                    .aria_label("搜索软件")
                    .cleanable(true)
                    .prefix(Icon::new(IconName::Search).text_color(cx.theme().muted_foreground)),
            )
            .child(results)
    }
}

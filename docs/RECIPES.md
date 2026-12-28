# 界面配方

[原生桌面端](NATIVE.md) · [开发指南](DEVELOPING.md) · [工程规范](../AGENTS.md)

这里的配方是 TraaAuth 客户端采用的 GPUI Kit 界面模式，由只依赖 `gpui-kit` 的独立消费工程 [traaauth-recipes](../client/examples/ai_recipes/README.md) 编译并做交互测试。它们展示可复制的组件组合与状态归属，不依赖 `traaauth` 自身代码。

标记内的源码由 `python3 script/check-ai-recipes --sync` 从 `client/examples/ai_recipes/src/` 同步，不要手改。修改配方源码后在仓库根目录运行：

```sh
cd client
cargo test --release --locked -p traaauth-recipes
cd ..
python3 script/check-ai-recipes --sync
python3 script/check-ai docs
```

自动化测试覆盖状态、回调和输入变化；实机视觉、键盘焦点与读屏仍按[开发指南](DEVELOPING.md#按改动选择验证)在目标平台复核。

## 启动与窗口

登录页、主工作台和软件工作区采用同一启动顺序：加载内置资源，初始化 GPUI Kit，设置界面语言，跟随系统主题，再用 `TitleBar::window_options()` 打开窗口。`gpui_kit::open_window` 会把页面包进 `Root`，对话框、表单抽屉和通知才能显示在页面之上。对应 [main.rs](../client/src/main.rs) 的 `boot` 与 `settings`。

<!-- recipe:bootstrap:start -->
```rust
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
```
<!-- recipe:bootstrap:end -->

## 条目列表与操作菜单

「管理软件」开始页的列表把整行作为进入操作的点击区域，行尾保留进入按钮和更多操作的下拉菜单。元素 ID 由行标识派生，不能用行号；行本身可点击时，行尾按钮在自己的 `on_click` 里调用 `cx.stop_propagation()`，避免一次点击同时触发行操作；图标按钮同时设置 `accessibility_label` 和 `tooltip`。对应 [list.rs](../client/src/studio/list.rs)。

<!-- recipe:list-row:start -->
```rust
use gpui_kit::component::{
    ActiveTheme, Icon, IconName, Sizable as _,
    button::{Button, ButtonVariants as _},
    group_box::{GroupBox, GroupBoxVariants as _},
    h_flex,
    label::Label,
    list::ListItem,
    menu::{DropdownMenu, PopupMenuItem},
    tag::Tag,
    v_flex,
};
use gpui_kit::{
    AnyElement, Context, Entity, IntoElement, ParentElement as _, Render, SharedString,
    Styled as _, Window,
};

#[derive(Clone, Copy)]
pub struct Software {
    pub id: &'static str,
    pub name: &'static str,
    pub enabled: bool,
}

/// 开始页的软件列表：整行可点击进入，尾部按钮和菜单按行标识触发操作。
pub struct SoftwareList {
    software: Vec<Software>,
    last_action: Option<String>,
}

impl SoftwareList {
    pub fn new() -> Self {
        Self {
            software: vec![
                Software {
                    id: "billing",
                    name: "计费服务",
                    enabled: true,
                },
                Software {
                    id: "login",
                    name: "登录辅助",
                    enabled: false,
                },
            ],
            last_action: None,
        }
    }

    pub fn last_action(&self) -> Option<&str> {
        self.last_action.as_deref()
    }

    fn act(&mut self, id: &str, action: &str, cx: &mut Context<Self>) {
        self.last_action = Some(format!("{action} {id}"));
        cx.notify();
    }

    fn row(&self, software: Software, entity: &Entity<Self>, cx: &gpui_kit::App) -> AnyElement {
        let status_label = if software.enabled {
            "已启用"
        } else {
            "已停用"
        };
        let label = format!("{}，{}，{status_label}", software.name, software.id);
        let status = if software.enabled {
            Tag::success()
        } else {
            Tag::secondary()
        };

        let open = {
            let (entity, id) = (entity.clone(), software.id);
            Button::new(SharedString::from(format!("recipe-open-{}", software.id)))
                .small()
                .ghost()
                .icon(IconName::ArrowRight)
                .accessibility_label(format!("进入 {}", software.name))
                .tooltip(format!("进入 {}", software.name))
                .on_click(move |_, _, cx| {
                    cx.stop_propagation();
                    entity.update(cx, |this, cx| this.act(id, "进入", cx));
                })
        };
        let menu = {
            let (entity, id) = (entity.clone(), software.id);
            Button::new(SharedString::from(format!("recipe-menu-{}", software.id)))
                .small()
                .ghost()
                .icon(IconName::Ellipsis)
                .accessibility_label(format!("{} 的更多操作", software.name))
                .tooltip("更多操作")
                .dropdown_menu(move |menu, _, _| {
                    let enable = PopupMenuItem::new("启用").icon(IconName::Check).on_click({
                        let entity = entity.clone();
                        move |_, _, cx| entity.update(cx, |this, cx| this.act(id, "启用", cx))
                    });
                    let disable = PopupMenuItem::new("停用").icon(IconName::Ban).on_click({
                        let entity = entity.clone();
                        move |_, _, cx| entity.update(cx, |this, cx| this.act(id, "停用", cx))
                    });
                    let delete = PopupMenuItem::new("删除").danger().on_click({
                        let entity = entity.clone();
                        move |_, _, cx| entity.update(cx, |this, cx| this.act(id, "删除", cx))
                    });
                    menu.item(enable).item(disable).item(delete)
                })
        };

        let content = h_flex()
            .gap_3()
            .w_full()
            .min_w_0()
            .items_center()
            .child(
                Icon::new(IconName::Frame)
                    .size_5()
                    .text_color(cx.theme().muted_foreground),
            )
            .child(
                v_flex()
                    .flex_1()
                    .min_w_0()
                    .gap_0p5()
                    .child(Label::new(software.name).truncate())
                    .child(
                        Label::new(software.id)
                            .text_sm()
                            .text_color(cx.theme().muted_foreground)
                            .truncate(),
                    ),
            )
            .child(
                h_flex()
                    .gap_1()
                    .items_center()
                    .child(status.outline().small().child(status_label))
                    .child(open)
                    .child(menu),
            );

        let (entity, id) = (entity.clone(), software.id);
        ListItem::new(SharedString::from(format!("recipe-row-{}", software.id)))
            .accessibility_label(label)
            .on_click(move |_, _, cx| {
                entity.update(cx, |this, cx| this.act(id, "打开", cx));
            })
            .child(content)
            .into_any_element()
    }
}

impl Default for SoftwareList {
    fn default() -> Self {
        Self::new()
    }
}

impl Render for SoftwareList {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let entity = cx.entity();
        let mut rows = v_flex().gap_0().min_w_0();
        for software in &self.software {
            rows = rows.child(self.row(*software, &entity, cx));
        }
        v_flex().size_full().p_4().child(
            GroupBox::new()
                .id(SharedString::from("recipe-software-list"))
                .outline()
                .child(rows),
        )
    }
}
```
<!-- recipe:list-row:end -->

## 本地搜索

开始页的搜索框保留 `InputState` 并订阅 `InputEvent::Change`，输入变化只更新匹配结果和视图，不改写输入框的值。搜索图标和清除按钮由 `Input` 的 `prefix` 与 `cleanable(true)` 提供；远程筛选需要请求服务器时，由页面绑定把输入映射为数据请求的筛选参数。对应 [studio.rs](../client/src/studio.rs) 的 `prepare_search` 与 [list.rs](../client/src/studio/list.rs) 的搜索框。

<!-- recipe:search-input:start -->
```rust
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
```
<!-- recipe:search-input:end -->

## 加载、失败与空态

数据槽有加载中、失败、空结果和已加载四种展示。失败时在 `Alert::error` 下方保留「重试」按钮，重试入口重新发起当前页面的请求；没有数据时显示 `Empty`，不能把失败伪装为空列表。对应 [list.rs](../client/src/studio/list.rs) 的 `render_list` 与 [blocks.rs](../client/src/studio/blocks.rs)。

<!-- recipe:load-state:start -->
```rust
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
```
<!-- recipe:load-state:end -->

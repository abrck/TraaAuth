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

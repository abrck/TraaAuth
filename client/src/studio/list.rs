use super::*;
use gpui_kit::component::{
    ActiveTheme, Icon, IconName,
    alert::Alert,
    button::*,
    empty::{Empty, EmptyHeader, EmptyTitle},
    group_box::{GroupBox, GroupBoxVariants as _},
    input::Input,
    label::Label,
    list::ListItem,
    menu::{DropdownMenu, PopupMenuItem},
    spinner::Spinner,
};
use serde_json::Value;

struct RowSpec<'a> {
    page: &'a str,
    at: &'a str,
    icon: IconName,
    id_path: &'a str,
    title_path: &'a str,
    subtitle_path: Option<&'a str>,
    status: Option<&'a Value>,
    open: Option<&'a Value>,
    actions: &'a [Value],
}

pub(super) fn render_list(
    s: &Studio,
    page: &str,
    block: &Value,
    at: &str,
    entity: &Entity<Studio>,
    cx: &mut Context<Studio>,
) -> AnyElement {
    let mut view = v_flex().gap_3().min_w_0();
    if let Some(search) = block["search"].as_object() {
        let name = search["name"].as_str().unwrap_or_default();
        let key = if search["mode"].as_str() == Some("remote") {
            format!("filter:{name}")
        } else {
            format!("search:{at}")
        };
        if let Some(input) = s.inputs.get(&key) {
            let aria = search["placeholder"].as_str().unwrap_or("搜索").to_owned();
            view = view.child(
                Input::new(input)
                    .small()
                    .aria_label(aria)
                    .cleanable(true)
                    .prefix(Icon::new(IconName::Search).text_color(cx.theme().muted_foreground)),
            );
        }
    }
    let slot = match table::data_request_slot(s, page, at, &block["data"], None, false) {
        Ok((slot, _)) => slot,
        Err(error) => {
            return view
                .child(Alert::error(
                    SharedString::from(format!("list-error-{at}")),
                    error,
                ))
                .into_any_element();
        }
    };
    let Some(entry) = s.data.get(&slot) else {
        return view.child(Spinner::new().small()).into_any_element();
    };
    if let Some(error) = &entry.error {
        let entity = entity.clone();
        return view
            .child(
                v_flex()
                    .gap_2()
                    .items_start()
                    .child(Alert::error(
                        SharedString::from(format!("list-error-{at}")),
                        error.clone(),
                    ))
                    .child(
                        Button::new(SharedString::from(format!("list-retry-{at}")))
                            .small()
                            .icon(IconName::RefreshCw)
                            .label("重试")
                            .on_click(move |_, w, cx| {
                                let entity = entity.clone();
                                entity.update(cx, |s, cx| s.refresh_page_data(w, cx));
                            }),
                    ),
            )
            .into_any_element();
    }
    let panel = if entry.loading && entry.result.is_null() {
        Spinner::new().small().into_any_element()
    } else {
        rows_view(s, page, block, at, entity, &entry.result, cx)
    };
    view.child(
        GroupBox::new()
            .id(SharedString::from(format!("list-{at}")))
            .outline()
            .child(panel),
    )
    .into_any_element()
}

fn rows_view(
    s: &Studio,
    page: &str,
    block: &Value,
    at: &str,
    entity: &Entity<Studio>,
    result: &Value,
    cx: &mut Context<Studio>,
) -> AnyElement {
    let rows_path = block["rows"].as_str().unwrap_or("/items");
    let all_rows = render::pointer(result, rows_path)
        .as_array()
        .cloned()
        .unwrap_or_default();
    let had_rows = !all_rows.is_empty();
    let query = s.local_search.get(at).cloned().unwrap_or_default();
    let rows: Vec<Value> = if query.trim().is_empty() {
        all_rows
    } else {
        all_rows
            .into_iter()
            .filter(|row| table::matches_keywords(&query, &row_texts(block, row)))
            .collect()
    };
    if rows.is_empty() {
        let text = if had_rows {
            "没有匹配的结果".to_owned()
        } else {
            block["empty"].as_str().unwrap_or("暂无数据").to_owned()
        };
        return Empty::new()
            .header(EmptyHeader::new().title(EmptyTitle::new().child(text)))
            .into_any_element();
    }
    let spec = RowSpec {
        page,
        at,
        icon: block["icon"]
            .as_str()
            .and_then(render::icon_for)
            .unwrap_or(IconName::Frame),
        id_path: block["id_path"].as_str().unwrap_or("/id"),
        title_path: block["title"].as_str().unwrap_or(""),
        subtitle_path: block["subtitle"].as_str(),
        status: block.get("status").filter(|value| value.is_object()),
        open: block.get("row_open").filter(|value| value.is_object()),
        actions: block["row_actions"].as_array().map_or(&[], Vec::as_slice),
    };
    let mut list = v_flex().gap_0().min_w_0();
    for row in &rows {
        list = list.child(row_element(&spec, row, entity, cx));
    }
    list.into_any_element()
}

fn row_texts(block: &Value, row: &Value) -> Vec<String> {
    let mut cells = Vec::new();
    if let Some(path) = block["title"].as_str() {
        cells.push(render::raw_text(&render::pointer(row, path)));
    }
    if let Some(path) = block["subtitle"].as_str() {
        let value = render::pointer(row, path);
        if !value.is_null() {
            cells.push(render::raw_text(&value));
        }
    }
    if let Some(column) = block.get("status").filter(|value| value.is_object()) {
        cells.push(status_text(column, row));
    }
    if let Some(path) = block["id_path"].as_str() {
        cells.push(render::raw_text(&render::pointer(row, path)));
    }
    cells
}

fn status_text(column: &Value, row: &Value) -> String {
    let value = render::pointer(row, column["path"].as_str().unwrap_or(""));
    render::format_text(
        column["format"].as_str().unwrap_or("text"),
        Some(column),
        &value,
    )
}

fn row_element(spec: &RowSpec, row: &Value, entity: &Entity<Studio>, cx: &App) -> AnyElement {
    let id = render::pointer(row, spec.id_path)
        .as_str()
        .map(str::to_owned)
        .unwrap_or_default();
    let title = render::raw_text(&render::pointer(row, spec.title_path));
    let subtitle = spec
        .subtitle_path
        .map(|path| render::pointer(row, path))
        .filter(|value| !value.is_null())
        .map(|value| render::raw_text(&value));
    let status = spec.status.map(|column| {
        let value = render::pointer(row, column["path"].as_str().unwrap_or(""));
        (
            status_text(column, row),
            render::cell_element(column, &value),
        )
    });
    let mut label = title.clone();
    if let Some(subtitle) = &subtitle {
        label.push('，');
        label.push_str(subtitle);
    }
    if let Some((text, _)) = &status
        && !text.is_empty()
    {
        label.push('，');
        label.push_str(text);
    }
    let ctx = CmdContext {
        page: spec.page.to_owned(),
        table: None,
        row: None,
    };

    let mut content = h_flex().gap_3().w_full().min_w_0().items_center();
    content = content.child(
        Icon::new(spec.icon.clone())
            .size_5()
            .text_color(cx.theme().muted_foreground),
    );
    let mut texts = v_flex().flex_1().min_w_0().gap_0p5();
    texts = texts.child(Label::new(title.clone()).truncate());
    if let Some(subtitle) = subtitle {
        texts = texts.child(
            Label::new(subtitle)
                .text_sm()
                .text_color(cx.theme().muted_foreground)
                .truncate(),
        );
    }
    content = content.child(texts);

    let mut trailing = h_flex().gap_1().items_center();
    if let Some((_, view)) = status {
        trailing = trailing.child(view);
    }
    if let Some(open) = spec.open {
        let button_label = open["label"].as_str().unwrap_or_default().to_owned();
        let mut accessible = button_label;
        if !title.is_empty() {
            if accessible.is_empty() {
                accessible = format!("打开 {title}");
            } else {
                accessible.push(' ');
                accessible.push_str(&title);
            }
        }
        let tone = open["tone"].as_str().unwrap_or("default").to_owned();
        let icon = open["icon"]
            .as_str()
            .and_then(render::icon_for)
            .unwrap_or(IconName::ArrowRight);
        let (entity, command, ctx, row) = (entity.clone(), open.clone(), ctx.clone(), row.clone());
        trailing = trailing.child(
            Button::new(SharedString::from(format!("list-open-{}-{id}", spec.at)))
                .small()
                .ghost()
                .icon(icon)
                .accessibility_label(accessible.clone())
                .tooltip(accessible)
                .when(tone == "primary", |button| button.primary())
                .on_click(move |_, w, cx| {
                    cx.stop_propagation();
                    let (entity, command, mut ctx, row) =
                        (entity.clone(), command.clone(), ctx.clone(), row.clone());
                    ctx.row = Some(row);
                    entity.update(cx, |s, cx| s.trigger_command(&command, ctx, w, cx));
                }),
        );
    }
    if !spec.actions.is_empty() {
        let commands = spec.actions.to_vec();
        let (entity, ctx, row) = (entity.clone(), ctx.clone(), row.clone());
        let row_label = if title.is_empty() {
            if id.is_empty() {
                "该行".to_owned()
            } else {
                id.clone()
            }
        } else {
            title
        };
        let menu_label = format!("{row_label} 的更多操作");
        trailing = trailing.child(
            Button::new(SharedString::from(format!("list-menu-{}-{id}", spec.at)))
                .small()
                .ghost()
                .icon(IconName::Ellipsis)
                .accessibility_label(menu_label)
                .tooltip("更多操作")
                .dropdown_menu(move |mut menu, _, _| {
                    for command in &commands {
                        let label = command["label"].as_str().unwrap_or_default().to_owned();
                        let icon = command["icon"].as_str().and_then(render::icon_for);
                        let danger = command["tone"].as_str() == Some("danger");
                        let (entity, command, ctx, row) =
                            (entity.clone(), command.clone(), ctx.clone(), row.clone());
                        menu = menu.item(
                            PopupMenuItem::new(label)
                                .when_some(icon, |item, icon| item.icon(icon))
                                .when(danger, |item| item.danger())
                                .on_click(move |_, w, cx| {
                                    let (entity, command, mut ctx, row) =
                                        (entity.clone(), command.clone(), ctx.clone(), row.clone());
                                    ctx.row = Some(row);
                                    entity.update(cx, |s, cx| {
                                        s.trigger_command(&command, ctx, w, cx)
                                    });
                                }),
                        );
                    }
                    menu
                }),
        );
    }
    content = content.child(trailing);

    let mut item = ListItem::new(SharedString::from(format!("list-{}-{id}", spec.at)))
        .accessibility_label(label);
    if let Some(open) = spec.open {
        let (entity, command, ctx, row) = (entity.clone(), open.clone(), ctx, row.clone());
        item = item.on_click(move |_, w, cx| {
            let (entity, command, mut ctx, row) =
                (entity.clone(), command.clone(), ctx.clone(), row.clone());
            ctx.row = Some(row);
            entity.update(cx, |s, cx| s.trigger_command(&command, ctx, w, cx));
        });
    }
    item.child(content).into_any_element()
}

pub(super) fn render_menu(
    page: &str,
    block: &Value,
    at: &str,
    entity: &Entity<Studio>,
) -> AnyElement {
    let items = block["items"].as_array().cloned().unwrap_or_default();
    let mut menu = v_flex().gap_1().min_w_0();
    for (index, item) in items.iter().enumerate() {
        let label = item["label"].as_str().unwrap_or_default().to_owned();
        let icon = item["icon"].as_str().and_then(render::icon_for);
        let primary = item["tone"].as_str() == Some("primary");
        let command = item.clone();
        let ctx = CmdContext {
            page: page.to_owned(),
            table: None,
            row: None,
        };
        let entity = entity.clone();
        let mut button = Button::new(SharedString::from(format!("menu-{at}-{index}")))
            .small()
            .ghost()
            .w_full()
            .accessibility_label(label.clone())
            .when(primary, |button| button.primary())
            .on_click(move |_, w, cx| {
                let (entity, command, ctx) = (entity.clone(), command.clone(), ctx.clone());
                entity.update(cx, |s, cx| s.trigger_command(&command, ctx, w, cx));
            });
        if let Some(icon) = icon {
            button = button.icon(icon);
        }
        menu = menu.child(
            button.child(
                h_flex().flex_1().min_w_0().items_center().child(
                    div()
                        .min_w_0()
                        .whitespace_nowrap()
                        .text_ellipsis()
                        .child(label),
                ),
            ),
        );
    }
    menu.into_any_element()
}

use super::*;
use gpui_kit::component::{
    ActiveTheme, IconName, Sizable, Theme, ThemeMode,
    alert::Alert,
    button::*,
    chart::{AreaChart, BarChart},
    empty::{Empty, EmptyHeader, EmptyTitle},
    form::{field, v_form},
    group_box::GroupBox,
    input::Input,
    label::Label,
    menu::{DropdownMenu, PopupMenuItem},
    plot::shape::BarAlignment,
    tab::{Tab, TabBar},
};
use serde_json::Value;

pub(super) fn render_blocks(
    s: &Studio,
    page: &str,
    blocks: &[Value],
    path: &str,
    entity: &Entity<Studio>,
    narrow: bool,
    cx: &mut Context<Studio>,
) -> AnyElement {
    let mut list = v_flex().gap_4().min_w_0();
    for (index, block) in blocks.iter().enumerate() {
        let at = child_path(path, index);
        list = list.child(render_block(s, page, block, &at, entity, narrow, cx));
    }
    list.into_any_element()
}

enum Data {
    Loading,
    Error(String),
    Ready(Value),
}

fn load_data(s: &Studio, page: &str, at: &str, request: &Value) -> Data {
    match table::data_request_slot(s, page, at, request, None, false) {
        Err(error) => Data::Error(error),
        Ok((slot, _)) => match s.data.get(&slot) {
            Some(slot) if slot.loading && slot.result.is_null() => Data::Loading,
            Some(slot) => match &slot.error {
                Some(error) => Data::Error(error.clone()),
                None => Data::Ready(slot.result.clone()),
            },
            None => Data::Loading,
        },
    }
}

fn data_block(
    s: &Studio,
    page: &str,
    at: &str,
    block: &Value,
    _entity: &Entity<Studio>,
    cx: &mut Context<Studio>,
    render: impl FnOnce(&Value, &Studio, &mut Context<Studio>) -> AnyElement,
) -> AnyElement {
    match load_data(s, page, at, &block["data"]) {
        Data::Loading => Spinner::new().small().into_any_element(),
        Data::Error(error) => {
            Alert::error(SharedString::from(format!("data-error-{at}")), error).into_any_element()
        }
        Data::Ready(result) => render(&result, s, cx),
    }
}

fn render_block(
    s: &Studio,
    page: &str,
    block: &Value,
    at: &str,
    entity: &Entity<Studio>,
    narrow: bool,
    cx: &mut Context<Studio>,
) -> AnyElement {
    let kind = block["kind"].as_str().unwrap_or_default();
    match kind {
        "section" => {
            let mut group = GroupBox::new().id(SharedString::from(format!("section-{at}")));
            if let Some(title) = block["title"].as_str() {
                group = group.title(title.to_owned());
            }
            if let Some(description) = block["description"].as_str() {
                group = group.child(
                    Label::new(description.to_owned()).text_color(cx.theme().muted_foreground),
                );
            }
            if let Some(children) = block["blocks"].as_array() {
                group = group.child(render_blocks(s, page, children, at, entity, narrow, cx));
            }
            group.into_any_element()
        }
        "row" => {
            let children = block["blocks"].as_array().cloned().unwrap_or_default();
            let mut row = h_flex().gap_3().items_start().flex_wrap();
            for (index, child) in children.iter().enumerate() {
                let child_at = child_path(at, index);
                row = row.child(render_block(s, page, child, &child_at, entity, narrow, cx));
            }
            row.into_any_element()
        }
        "split" => {
            let main = block["main"].as_array().cloned().unwrap_or_default();
            let side = block["side"].as_array().cloned().unwrap_or_default();
            let main_view = render_blocks(s, page, &main, &child_path(at, 0), entity, narrow, cx);
            let side_view = render_blocks(s, page, &side, &child_path(at, 1), entity, narrow, cx);
            if narrow {
                v_flex()
                    .gap_4()
                    .min_w_0()
                    .child(main_view)
                    .child(side_view)
                    .into_any_element()
            } else {
                h_flex()
                    .gap_6()
                    .items_start()
                    .min_w_0()
                    .child(v_flex().flex_1().min_w_0().child(main_view))
                    .child(v_flex().w_48().flex_shrink_0().child(side_view))
                    .into_any_element()
            }
        }
        "text" => {
            let text = block["text"].as_str().unwrap_or_default().to_owned();
            let label = Label::new(text).whitespace_normal();
            let label = if block["muted"].as_bool() == Some(true) {
                label.text_color(cx.theme().muted_foreground)
            } else {
                label
            };
            let label = if block["selectable"].as_bool() == Some(true) {
                label.selectable(true)
            } else {
                label
            };
            label.into_any_element()
        }
        "notice" => {
            let text = block["text"].as_str().unwrap_or_default().to_owned();
            let id = SharedString::from(format!("notice-{at}"));
            match block["tone"].as_str().unwrap_or("info") {
                "success" => Alert::success(id, text),
                "warning" => Alert::warning(id, text),
                "danger" => Alert::error(id, text),
                _ => Alert::info(id, text),
            }
            .into_any_element()
        }
        "link" => {
            let label = block["label"].as_str().unwrap_or_default().to_owned();
            let target = block["page"].as_str().unwrap_or_default().to_owned();
            let mut filters = HashMap::new();
            if let Some(map) = block["filters"].as_object() {
                let bindings = s.bindings_for(
                    &CmdContext {
                        page: page.to_owned(),
                        ..Default::default()
                    },
                    None,
                    None,
                );
                for (name, value) in map {
                    if let Some(text) = value.as_str() {
                        if text.starts_with('$') {
                            if let Ok(Some(resolved)) = forms::resolve_binding(text, &bindings)
                                && let Some(resolved) = forms::scalar_text(&resolved)
                            {
                                filters.insert(name.clone(), resolved);
                            }
                        } else {
                            filters.insert(name.clone(), text.to_owned());
                        }
                    }
                }
            }
            let entity2 = entity.clone();
            Button::new(SharedString::from(format!("link-{at}")))
                .small()
                .label(label)
                .on_click(move |_, w, cx| {
                    let (entity, target, filters) =
                        (entity2.clone(), target.clone(), filters.clone());
                    entity.update(cx, |s, cx| s.navigate(target, Some(filters), w, cx));
                })
                .into_any_element()
        }
        "image" => {
            let path = block["path"].as_str().unwrap_or_default();
            if let Some(image) = s.documents.images.get(&format!("/{path}")) {
                img(image.clone())
                    .object_fit(ObjectFit::Contain)
                    .into_any_element()
            } else {
                let description = block["description"].as_str().unwrap_or(path).to_owned();
                Label::new(description)
                    .text_color(cx.theme().muted_foreground)
                    .into_any_element()
            }
        }
        "filter" => render_filter(s, block, at, entity, cx),
        "metrics" => data_block(s, page, at, block, entity, cx, |data, _, cx| {
            let fields = block["fields"].as_array().cloned().unwrap_or_default();
            let mut row = h_flex().gap_3().items_stretch().flex_wrap();
            for pair in &fields {
                let label = pair[1].as_str().unwrap_or_default().to_owned();
                let value = render::info_text(pair, data);
                row = row.child(
                    GroupBox::new().child(
                        v_flex()
                            .gap_1()
                            .child(
                                Label::new(label)
                                    .text_color(cx.theme().muted_foreground)
                                    .text_sm(),
                            )
                            .child(Label::new(value).text_xl()),
                    ),
                );
            }
            row.into_any_element()
        }),
        "description" => data_block(s, page, at, block, entity, cx, |data, _, cx| {
            let fields = block["fields"].as_array().cloned().unwrap_or_default();
            let mut list = v_flex().gap_3();
            for pair in &fields {
                let label = pair[1].as_str().unwrap_or_default().to_owned();
                let value = render::info_text(pair, data);
                list = list.child(
                    v_flex()
                        .gap_1()
                        .child(
                            Label::new(label)
                                .text_color(cx.theme().muted_foreground)
                                .text_sm(),
                        )
                        .child(Label::new(value).selectable(true).whitespace_normal()),
                );
            }
            list.into_any_element()
        }),
        "chart" => data_block(s, page, at, block, entity, cx, |data, _, cx| {
            render_chart(block, at, data, cx)
        }),
        "code" => data_block(s, page, at, block, entity, cx, |data, _, cx| {
            let value = render::pointer(data, block["path"].as_str().unwrap_or(""));
            let text = value
                .as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| render::raw_text(&value));
            let mut card = v_flex().gap_2().min_w_0();
            if let Some(title) = block["title"].as_str() {
                card = card.child(
                    Label::new(title.to_owned())
                        .text_color(cx.theme().muted_foreground)
                        .text_sm(),
                );
            }
            card = card.child(
                h_flex().min_w_0().child(
                    Label::new(text.clone())
                        .selectable(true)
                        .whitespace_normal(),
                ),
            );
            if let Some(copy) = block["copy"].as_str() {
                let copy_text = text;
                card = card.child(
                    Button::new(SharedString::from(format!("copy-{at}")))
                        .small()
                        .icon(IconName::Copy)
                        .label(copy.to_owned())
                        .on_click(move |_, _, cx| {
                            cx.write_to_clipboard(ClipboardItem::new_string(copy_text.clone()));
                        }),
                );
            }
            card.into_any_element()
        }),
        "table" => table::render_table(s, page, block, at, entity, cx),
        "list" => list::render_list(s, page, block, at, entity, cx),
        "menu" => list::render_menu(page, block, at, entity),
        "button" => {
            let label = block["label"].as_str().unwrap_or_default().to_owned();
            let tone = block["tone"].as_str().unwrap_or("default").to_owned();
            let icon = block["icon"].as_str().and_then(render::icon_for);
            let command = block.clone();
            let ctx = CmdContext {
                page: page.to_owned(),
                table: None,
                row: None,
            };
            let entity2 = entity.clone();
            Button::new(SharedString::from(format!("button-{at}")))
                .label(label)
                .when_some(icon, |button, icon| button.icon(icon))
                .when(tone == "primary", |button| button.primary())
                .when(tone == "danger", |button| button.danger())
                .on_click(move |_, w, cx| {
                    let (entity, command, ctx) = (entity2.clone(), command.clone(), ctx.clone());
                    entity.update(cx, |s, cx| s.trigger_command(&command, ctx, w, cx));
                })
                .into_any_element()
        }
        "form" => {
            let fields = block["fields"].as_array().cloned().unwrap_or_default();
            let submit = block["submit"].clone();
            let target = forms::FieldTarget::Inline {
                path: at.to_owned(),
            };
            let mut form = v_form().small().columns(if narrow { 1 } else { 2 });
            for def in &fields {
                let state = forms::field_state(s, def, &target);
                form = form.child(forms::field_element(def, &target, state, entity));
            }
            let label = submit["label"].as_str().unwrap_or_default().to_owned();
            let tone = submit["tone"].as_str().unwrap_or("default").to_owned();
            let (entity2, page2, at2) = (entity.clone(), page.to_owned(), at.to_owned());
            let button = Button::new(SharedString::from(format!("submit-{at}")))
                .small()
                .label(label)
                .when(tone == "primary", |button| button.primary())
                .when(tone == "danger", |button| button.danger())
                .on_click(move |_, w, cx| {
                    let (entity, page, at, submit) =
                        (entity2.clone(), page2.clone(), at2.clone(), submit.clone());
                    entity.update(cx, |s, cx| s.submit_inline(&submit, &page, &at, w, cx));
                });
            v_flex()
                .gap_3()
                .child(form)
                .child(h_flex().child(button))
                .into_any_element()
        }
        "explorer" => explorer::explorer_view(s, entity, cx),
        "preferences" => {
            let title = block["title"].as_str().unwrap_or_default().to_owned();
            let system = block["system"].as_str().unwrap_or("跟随系统").to_owned();
            let light = block["light"].as_str().unwrap_or_default().to_owned();
            let dark = block["dark"].as_str().unwrap_or_default().to_owned();
            let selected = match s.desk.borrow().history.dark {
                None => 0,
                Some(false) => 1,
                Some(true) => 2,
            };
            let entity2 = entity.clone();
            GroupBox::new()
                .id("preferences")
                .title(title)
                .child(
                    TabBar::new("theme")
                        .small()
                        .segmented()
                        .child(Tab::new().prefix(IconName::Palette).label(system))
                        .child(Tab::new().prefix(IconName::Sun).label(light))
                        .child(Tab::new().prefix(IconName::Moon).label(dark))
                        .selected_index(selected)
                        .on_click(move |index: &usize, w, cx| {
                            let choice = match *index {
                                1 => Some(false),
                                2 => Some(true),
                                _ => None,
                            };
                            match choice {
                                None => Theme::sync_system_appearance(Some(w), cx),
                                Some(true) => Theme::change(ThemeMode::Dark, Some(w), cx),
                                Some(false) => Theme::change(ThemeMode::Light, Some(w), cx),
                            }
                            let entity = entity2.clone();
                            entity.update(cx, |s, cx| {
                                s.desk.borrow_mut().history.dark = choice;
                                crate::persist(&s.desk, cx);
                            });
                        }),
                )
                .into_any_element()
        }
        "server_note" => {
            let label = block["label"].as_str().unwrap_or_default().to_owned();
            let help = block["help"].as_str().map(str::to_owned);
            let save = block["save"].as_str().unwrap_or_default().to_owned();
            let entity2 = entity.clone();
            let mut group = GroupBox::new().id("server-note").title(label.clone());
            if let Some(help) = help {
                group = group.child(Label::new(help).text_color(cx.theme().muted_foreground));
            }
            group
                .child(
                    Input::new(&s.server_note_input)
                        .small()
                        .aria_label(label)
                        .cleanable(true),
                )
                .child(
                    Button::new("save-server-note")
                        .small()
                        .label(save)
                        .on_click(move |_, w, cx| {
                            let entity = entity2.clone();
                            entity.update(cx, |s, cx| s.save_server_note(w, cx));
                        }),
                )
                .into_any_element()
        }
        _ => v_flex().into_any_element(),
    }
}

fn render_filter(
    s: &Studio,
    block: &Value,
    at: &str,
    entity: &Entity<Studio>,
    _cx: &mut Context<Studio>,
) -> AnyElement {
    let name = block["name"].as_str().unwrap_or_default().to_owned();
    let label = block["label"].as_str().unwrap_or_default().to_owned();
    let mut wrapper = field().label(label.clone());
    if let Some(help) = block["help"].as_str() {
        wrapper = wrapper.description(help.to_owned());
    }
    if block["type"].as_str() == Some("select") {
        let options: Vec<(String, String)> = block["options"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|pair| Some((pair[0].as_str()?.to_owned(), pair[1].as_str()?.to_owned())))
            .collect();
        let current = s.filters.get(&name).cloned().unwrap_or_default();
        let current_label = options
            .iter()
            .find(|(value, _)| *value == current)
            .map(|(_, caption)| caption.clone())
            .unwrap_or_else(|| current.clone());
        let entity2 = entity.clone();
        let name2 = name;
        let button = Button::new(SharedString::from(format!("filter-{at}")))
            .small()
            .label(current_label)
            .icon(IconName::ChevronDown)
            .accessibility_label(label)
            .dropdown_menu(move |mut menu, _, _| {
                for (value, caption) in &options {
                    let value = value.clone();
                    let (entity, name) = (entity2.clone(), name2.clone());
                    menu = menu.item(PopupMenuItem::new(caption.clone()).on_click(
                        move |_, w, cx| {
                            let value = value.clone();
                            let (entity, name) = (entity.clone(), name.clone());
                            entity.update(cx, |s, cx| {
                                s.filters.insert(name.clone(), value);
                                s.refresh_page_data(w, cx);
                            });
                        },
                    ));
                }
                menu
            });
        wrapper.child(button).into_any_element()
    } else {
        let key = format!("filter:{name}");
        if let Some(input) = s.inputs.get(&key) {
            wrapper
                .child(Input::new(input).small().aria_label(label))
                .into_any_element()
        } else {
            v_flex().into_any_element()
        }
    }
}

#[derive(Clone)]
struct ChartPoint {
    label: String,
    values: Vec<f64>,
}

fn render_chart(block: &Value, at: &str, data: &Value, cx: &App) -> AnyElement {
    let points = render::pointer(data, block["points"].as_str().unwrap_or("/items"))
        .as_array()
        .cloned()
        .unwrap_or_default();
    let label_path = block["label"].as_str().unwrap_or("/day");
    let series = block["series"].as_array().cloned().unwrap_or_default();
    if points.is_empty() || series.is_empty() {
        return Empty::new()
            .header(EmptyHeader::new().title(EmptyTitle::new().child("暂无数据")))
            .into_any_element();
    }
    let points: Vec<ChartPoint> = points
        .iter()
        .map(|point| ChartPoint {
            label: render::raw_text(&render::pointer(point, label_path)),
            values: series
                .iter()
                .map(|pair| {
                    render::pointer(point, pair[0].as_str().unwrap_or(""))
                        .as_f64()
                        .unwrap_or(0.0)
                })
                .collect(),
        })
        .collect();
    let theme = cx.theme();
    let palette = [
        theme.chart_1,
        theme.chart_2,
        theme.chart_3,
        theme.chart_4,
        theme.chart_5,
    ];
    let title = block["title"].as_str().unwrap_or("趋势图").to_owned();
    if block["type"].as_str() == Some("bar") {
        let name = series[0][1].as_str().unwrap_or_default().to_owned();
        let bars: Vec<(String, f64, gpui_kit::Hsla)> = points
            .iter()
            .map(|point| {
                (
                    point.label.clone(),
                    point.values.first().copied().unwrap_or(0.0),
                    palette[0],
                )
            })
            .collect();
        let summary = format!("{title}柱状图");
        return BarChart::new(bars)
            .id(SharedString::from(format!("chart-{at}")))
            .accessibility_label(summary)
            .alignment(BarAlignment::Left)
            .band(|bar| bar.0.clone())
            .value(|bar| bar.1)
            .fill(|bar, _, _, _| bar.2)
            .label(|bar| format!("{:.0}", bar.1))
            .name(name)
            .tooltip_title(|bar| bar.0.clone().into())
            .tooltip_value(|bar, _| format!("{:.0}", bar.1).into())
            .grid(false)
            .appear(false)
            .into_any_element();
    }
    let ticks = points.len().clamp(2, 8);
    let max = points
        .iter()
        .flat_map(|point| point.values.iter().copied())
        .fold(0.0_f64, f64::max)
        .max(1.0);
    let mut chart = AreaChart::new(points)
        .id(SharedString::from(format!("chart-{at}")))
        .accessibility_label(title)
        .x(|point: &ChartPoint| point.label.clone())
        .tooltip_title(|point: &ChartPoint| point.label.clone().into());
    for (index, pair) in series.iter().enumerate() {
        let color = palette[index % palette.len()];
        let name = pair[1].as_str().unwrap_or_default().to_owned();
        chart = chart
            .y(move |point: &ChartPoint| point.values.get(index).copied().unwrap_or(0.0))
            .linear()
            .stroke(color)
            .fill(Background::default())
            .name(name)
            .tooltip_value(move |point: &ChartPoint, _, _| {
                format!("{:.0}", point.values.get(index).copied().unwrap_or(0.0)).into()
            });
    }
    chart = chart
        .y_axis(true)
        .y_domain(0.0, max * 1.1)
        .y_padding(0., 0.)
        .y_tick_format(|value| format!("{value:.0}"))
        .y_tick_count(5)
        .x_tick_count(ticks)
        .appear(false);
    chart.into_any_element()
}

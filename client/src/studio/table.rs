use super::*;
use gpui_kit::component::{
    IconName,
    alert::Alert,
    button::*,
    checkbox::Checkbox,
    empty::{Empty, EmptyHeader, EmptyTitle},
    input::Input,
    label::Label,
    menu::DropdownMenu,
    menu::PopupMenuItem,
    table::{Table, TableBody, TableCell, TableHead, TableHeader, TableRow},
    toolbar::Toolbar,
};
use serde_json::Value;

pub(super) struct RequestJob {
    pub(super) slot: String,
    pub(super) prepared: Result<Prepared, String>,
}

pub(super) fn data_request_slot(
    s: &Studio,
    page: &str,
    at: &str,
    request: &Value,
    cursor: Option<Value>,
    table: bool,
) -> Result<(String, Prepared), String> {
    let bindings = s.bindings_full(
        &CmdContext {
            page: page.to_owned(),
            ..Default::default()
        },
        None,
        None,
        cursor,
    );
    let prepared = s.prepare_request(request, &bindings)?;
    let slot = if table {
        format!("table:{page}:{at}")
    } else {
        format!(
            "data:{page}:{}|{}|{}",
            prepared.op,
            prepared.action.clone().unwrap_or_default(),
            serde_json::to_string(&prepared.input.clone().unwrap_or(Value::Null))
                .unwrap_or_default()
        )
    };
    Ok((slot, prepared))
}

pub(super) fn collect_requests(s: &Studio, blocks: &[Value]) -> Vec<RequestJob> {
    fn walk(s: &Studio, page: &str, blocks: &[Value], path: &str, out: &mut Vec<RequestJob>) {
        for (index, block) in blocks.iter().enumerate() {
            let at = child_path(path, index);
            match block["kind"].as_str().unwrap_or_default() {
                "section" | "row" => {
                    if let Some(children) = block["blocks"].as_array() {
                        walk(s, page, children, &at, out);
                    }
                }
                "split" => {
                    for (part, key) in ["main", "side"].into_iter().enumerate() {
                        if let Some(children) = block[key].as_array() {
                            walk(s, page, children, &child_path(&at, part), out);
                        }
                    }
                }
                "table" => {
                    let cursor = s.tables.get(&at).and_then(|state| state.cursor.clone());
                    match data_request_slot(s, page, &at, &block["data"], cursor, true) {
                        Ok((slot, prepared)) => out.push(RequestJob {
                            slot,
                            prepared: Ok(prepared),
                        }),
                        Err(error) => out.push(RequestJob {
                            slot: format!("table:{page}:{at}"),
                            prepared: Err(error),
                        }),
                    }
                }
                "list" | "metrics" | "description" | "chart" | "code" => {
                    if let Ok((slot, prepared)) =
                        data_request_slot(s, page, &at, &block["data"], None, false)
                    {
                        out.push(RequestJob {
                            slot,
                            prepared: Ok(prepared),
                        });
                    }
                }
                _ => {}
            }
        }
    }
    let mut out = Vec::new();
    walk(s, &s.page, blocks, "", &mut out);
    out
}

pub(super) fn find_block(blocks: &[Value], target: &str) -> Option<Value> {
    find_at(blocks, "", target)
}

fn find_at(blocks: &[Value], path: &str, target: &str) -> Option<Value> {
    for (index, block) in blocks.iter().enumerate() {
        let at = child_path(path, index);
        if at == target {
            return Some(block.clone());
        }
        match block["kind"].as_str() {
            Some("section" | "row") => {
                if let Some(children) = block["blocks"].as_array()
                    && let Some(found) = find_at(children, &at, target)
                {
                    return Some(found);
                }
            }
            Some("split") => {
                for (part, key) in ["main", "side"].into_iter().enumerate() {
                    if let Some(children) = block[key].as_array()
                        && let Some(found) = find_at(children, &child_path(&at, part), target)
                    {
                        return Some(found);
                    }
                }
            }
            _ => {}
        }
    }
    None
}

fn row_matches(columns: &[Value], row: &Value, query: &str) -> bool {
    let cells = columns
        .iter()
        .map(|column| {
            let value = render::pointer(row, column["path"].as_str().unwrap_or(""));
            render::format_text(
                column["format"].as_str().unwrap_or("text"),
                Some(column),
                &value,
            )
        })
        .collect::<Vec<_>>();
    matches_keywords(query, &cells)
}

pub(super) fn matches_keywords(query: &str, values: &[String]) -> bool {
    if query.trim().is_empty() {
        return true;
    }
    let fields: Vec<String> = values.iter().map(|value| value.to_lowercase()).collect();
    query
        .split_whitespace()
        .all(|word| fields.iter().any(|field| field.contains(word)))
}

pub(super) fn render_table(
    s: &Studio,
    page: &str,
    block: &Value,
    at: &str,
    entity: &Entity<Studio>,
    _cx: &mut Context<Studio>,
) -> AnyElement {
    let columns = block["columns"].as_array().cloned().unwrap_or_default();
    let slot_key = format!("table:{page}:{at}");
    let slot = s.data.get(&slot_key);
    let result = slot.map(|slot| &slot.result).unwrap_or(&Value::Null);
    let rows_path = block["rows"].as_str().unwrap_or("/items");
    let all_rows = render::pointer(result, rows_path)
        .as_array()
        .cloned()
        .unwrap_or_default();
    let search_local = s.local_search.get(at).cloned().unwrap_or_default();
    let rows: Vec<Value> = if search_local.trim().is_empty() {
        all_rows
    } else {
        all_rows
            .iter()
            .filter(|row| row_matches(&columns, row, &search_local))
            .cloned()
            .collect()
    };
    let selectable = block["selectable"].as_bool() == Some(true);
    let id_path = block["id_path"].as_str().unwrap_or("/id");
    let selected = s
        .tables
        .get(at)
        .map(|state| state.selected.clone())
        .unwrap_or_default();
    let ctx = CmdContext {
        page: page.to_owned(),
        table: Some(at.to_owned()),
        row: None,
    };

    let mut tools = Toolbar::new(SharedString::from(format!("table-tools-{at}")))
        .small()
        .flex_wrap();
    if let Some(search) = block["search"].as_object() {
        let name = search["name"].as_str().unwrap_or_default();
        let remote = search["mode"].as_str() == Some("remote");
        let key = if remote {
            format!("filter:{name}")
        } else {
            format!("search:{at}")
        };
        if let Some(input) = s.inputs.get(&key) {
            let aria = search["placeholder"]
                .as_str()
                .or_else(|| search.get("label").and_then(Value::as_str))
                .unwrap_or("搜索")
                .to_owned();
            tools = tools.content(
                h_flex()
                    .flex_1()
                    .min_w_0()
                    .child(Input::new(input).small().aria_label(aria)),
            );
        }
    }
    if let Some(filters) = block["filters"].as_array() {
        for filter in filters {
            let name = filter["name"].as_str().unwrap_or_default().to_owned();
            let options: Vec<(String, String)> = filter["options"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|pair| {
                    Some((pair[0].as_str()?.to_owned(), pair[1].as_str()?.to_owned()))
                })
                .collect();
            let current = s.filters.get(&name).cloned().unwrap_or_default();
            let current_label = options
                .iter()
                .find(|(value, _)| *value == current)
                .map(|(_, caption)| caption.clone())
                .unwrap_or_else(|| current.clone());
            let entity2 = entity.clone();
            let name2 = name.clone();
            let button = Button::new(SharedString::from(format!("table-filter-{at}-{name}")))
                .small()
                .label(current_label)
                .icon(IconName::ChevronDown)
                .accessibility_label(filter["label"].as_str().unwrap_or("筛选").to_owned())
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
                                    s.refresh_page(w, cx);
                                });
                            },
                        ));
                    }
                    menu
                });
            tools = tools.content(button);
        }
    }
    if let Some(actions) = block["actions"].as_array() {
        for (index, command) in actions.iter().enumerate() {
            let label = command["label"].as_str().unwrap_or_default().to_owned();
            let tone = command["tone"].as_str().unwrap_or("default").to_owned();
            let needs_selection = command["requires_selection"].as_bool() == Some(true);
            let icon = command["icon"].as_str().and_then(render::icon_for);
            let button = Button::new(SharedString::from(format!("table-action-{at}-{index}")))
                .small()
                .label(label)
                .when_some(icon, |button, icon| button.icon(icon))
                .when(tone == "primary", |button| button.primary())
                .when(tone == "danger", |button| button.danger())
                .disabled(needs_selection && selected.is_empty());
            let command = command.clone();
            let ctx = ctx.clone();
            let entity = entity.clone();
            tools = tools.child(button.on_click(move |_, w, cx| {
                let (command, ctx, entity) = (command.clone(), ctx.clone(), entity.clone());
                entity.update(cx, |s, cx| s.trigger_command(&command, ctx.clone(), w, cx));
            }));
        }
    }
    if let Some(exports) = block["exports"].as_array() {
        for (index, export) in exports.iter().enumerate() {
            let label = export["label"].as_str().unwrap_or_default().to_owned();
            let button = Button::new(SharedString::from(format!("table-export-{at}-{index}")))
                .small()
                .label(label);
            let export = export.clone();
            let (entity, page, at) = (entity.clone(), page.to_owned(), at.to_owned());
            tools = tools.child(button.on_click(move |_, w, cx| {
                let (export, page, at) = (export.clone(), page.clone(), at.clone());
                entity.update(cx, |s, cx| s.export_table(&page, &at, &export, w, cx));
            }));
        }
    }
    tools = tools.content(h_flex().flex_1());
    let previous = s
        .tables
        .get(at)
        .map(|state| !state.previous.is_empty())
        .unwrap_or(false);
    let next = result
        .get("after")
        .filter(|value| !value.is_null())
        .cloned();
    let page_number = s
        .tables
        .get(at)
        .map(|state| state.previous.len() + 1)
        .unwrap_or(1);
    if previous || next.is_some() {
        let prev_entity = entity.clone();
        let at_prev = at.to_owned();
        let next_entity = entity.clone();
        let at_next = at.to_owned();
        tools = tools
            .child(
                Button::new(SharedString::from(format!("prev-{at}")))
                    .xsmall()
                    .ghost()
                    .icon(IconName::ChevronLeft)
                    .accessibility_label("上一页")
                    .tooltip("上一页")
                    .disabled(!previous)
                    .on_click(move |_, w, cx| {
                        let (entity, at) = (prev_entity.clone(), at_prev.clone());
                        entity.update(cx, |s, cx| s.table_page(&at, -1, w, cx));
                    }),
            )
            .content(Label::new(format!("第 {page_number} 页")))
            .child(
                Button::new(SharedString::from(format!("next-{at}")))
                    .xsmall()
                    .ghost()
                    .icon(IconName::ChevronRight)
                    .accessibility_label("下一页")
                    .tooltip("下一页")
                    .disabled(next.is_none())
                    .on_click(move |_, w, cx| {
                        let (entity, at) = (next_entity.clone(), at_next.clone());
                        entity.update(cx, |s, cx| s.table_page(&at, 1, w, cx));
                    }),
            );
    }
    let refresh_entity = entity.clone();
    tools = tools.child(
        Button::new(SharedString::from(format!("refresh-{at}")))
            .xsmall()
            .ghost()
            .icon(IconName::RefreshCw)
            .accessibility_label("刷新")
            .tooltip("刷新")
            .on_click(move |_, w, cx| {
                let entity = refresh_entity.clone();
                entity.update(cx, |s, cx| s.refresh_page(w, cx));
            }),
    );

    let mut body = v_flex().gap_2().child(tools);
    if let Some(error) = slot.and_then(|slot| slot.error.clone()) {
        return body
            .child(Alert::error(
                SharedString::from(format!("table-error-{at}")),
                error,
            ))
            .into_any_element();
    }
    if slot.is_none_or(|slot| slot.loading && slot.result.is_null()) {
        return body.child(Spinner::new().small()).into_any_element();
    }
    if rows.is_empty() {
        let text = block["empty"].as_str().unwrap_or("暂无数据").to_owned();
        return body
            .child(Empty::new().header(EmptyHeader::new().title(EmptyTitle::new().child(text))))
            .into_any_element();
    }
    let has_actions = block.get("row_open").is_some_and(Value::is_object)
        || block
            .get("row_actions")
            .and_then(Value::as_array)
            .is_some_and(|items| !items.is_empty())
        || block.get("row_detail").is_some_and(Value::is_object);
    let all_selected = !rows.is_empty()
        && rows.iter().all(|row| {
            render::pointer(row, id_path)
                .as_str()
                .is_some_and(|id| selected.contains(id))
        });
    let mut header = TableRow::new();
    if selectable {
        let entity2 = entity.clone();
        let at2 = at.to_owned();
        let ids: Vec<String> = rows
            .iter()
            .filter_map(|row| render::pointer(row, id_path).as_str().map(str::to_owned))
            .collect();
        header = header.child(
            TableHead::new().child(
                Checkbox::new(SharedString::from(format!("select-all-{at}")))
                    .small()
                    .checked(all_selected)
                    .on_change(move |value: &bool, _, cx| {
                        let value = *value;
                        let (entity, at, ids) = (entity2.clone(), at2.clone(), ids.clone());
                        entity.update(cx, |s, cx| {
                            let table = s.tables.entry(at).or_default();
                            for id in &ids {
                                if value {
                                    table.selected.insert(id.clone());
                                } else {
                                    table.selected.remove(id);
                                }
                            }
                            cx.notify();
                        });
                    }),
            ),
        );
    }
    for column in &columns {
        header = header.child(
            TableHead::new()
                .col_span(column["span"].as_u64().unwrap_or(1).clamp(1, 2) as usize)
                .child(
                    Label::new(column["label"].as_str().unwrap_or_default().to_owned()).truncate(),
                ),
        );
    }
    if has_actions {
        header = header.child(TableHead::new().child(Label::new("操作").truncate()));
    }
    let mut table_body = TableBody::new().w_0().min_w_full();
    for row in &rows {
        let id = render::pointer(row, id_path).as_str().map(str::to_owned);
        let mut line = TableRow::new();
        if selectable && let Some(id) = &id {
            let checked = selected.contains(id);
            let (entity2, at2, id2) = (entity.clone(), at.to_owned(), id.clone());
            line = line.child(
                TableCell::new().child(
                    Checkbox::new(SharedString::from(format!("sel-{at}-{id}")))
                        .small()
                        .checked(checked)
                        .on_change(move |value: &bool, _, cx| {
                            let value = *value;
                            let (entity, at, id) = (entity2.clone(), at2.clone(), id2.clone());
                            entity.update(cx, |s, cx| {
                                let table = s.tables.entry(at.clone()).or_default();
                                if value {
                                    table.selected.insert(id);
                                } else {
                                    table.selected.remove(&id);
                                }
                                cx.notify();
                            });
                        }),
                ),
            );
        }
        for column in &columns {
            let value = render::pointer(row, column["path"].as_str().unwrap_or(""));
            line = line.child(
                TableCell::new()
                    .col_span(column["span"].as_u64().unwrap_or(1).clamp(1, 2) as usize)
                    .child(render::cell_element(column, &value)),
            );
        }
        if has_actions {
            let mut actions = h_flex().gap_1();
            if let Some(detail) = block.get("row_detail").filter(|value| value.is_object()) {
                let title = detail["title"].as_str().unwrap_or("详情").to_owned();
                let fields = detail["fields"].as_array().cloned().unwrap_or_default();
                let (entity, row) = (entity.clone(), row.clone());
                actions = actions.child(
                    Button::new(SharedString::from(format!(
                        "detail-{at}-{}",
                        id.clone().unwrap_or_default()
                    )))
                    .xsmall()
                    .ghost()
                    .label("详情")
                    .on_click(move |_, w, cx| {
                        let (entity, fields, row, title) =
                            (entity.clone(), fields.clone(), row.clone(), title.clone());
                        entity.update(cx, |s, cx| s.open_detail_sheet(title, fields, row, w, cx));
                    }),
                );
            }
            if let Some(open) = block.get("row_open").filter(|value| value.is_object()) {
                let label = open["label"].as_str().unwrap_or_default().to_owned();
                let tone = open["tone"].as_str().unwrap_or("default").to_owned();
                let icon = open["icon"].as_str().and_then(render::icon_for);
                let button = Button::new(SharedString::from(format!(
                    "open-{at}-{}",
                    id.clone().unwrap_or_default()
                )))
                .xsmall()
                .label(label)
                .when_some(icon, |button, icon| button.icon(icon))
                .when(tone == "primary", |button| button.primary());
                let (entity, command, ctx, row) =
                    (entity.clone(), open.clone(), ctx.clone(), row.clone());
                actions = actions.child(button.on_click(move |_, w, cx| {
                    let (entity, command, mut ctx, row) =
                        (entity.clone(), command.clone(), ctx.clone(), row.clone());
                    ctx.row = Some(row);
                    entity.update(cx, |s, cx| s.trigger_command(&command, ctx, w, cx));
                }));
            }
            if let Some(row_actions) = block["row_actions"]
                .as_array()
                .filter(|items| !items.is_empty())
            {
                let commands = row_actions.clone();
                let (entity3, ctx3, row3) = (entity.clone(), ctx.clone(), row.clone());
                let id3 = id.unwrap_or_default();
                actions = actions.child(
                    Button::new(SharedString::from(format!("row-menu-{at}-{id3}")))
                        .xsmall()
                        .ghost()
                        .icon(IconName::Ellipsis)
                        .accessibility_label("更多操作")
                        .tooltip("更多操作")
                        .dropdown_menu(move |mut menu, _, _| {
                            for command in &commands {
                                let label =
                                    command["label"].as_str().unwrap_or_default().to_owned();
                                let (entity, command, ctx, row) =
                                    (entity3.clone(), command.clone(), ctx3.clone(), row3.clone());
                                menu = menu.item(PopupMenuItem::new(label).on_click(
                                    move |_, w, cx| {
                                        let (entity, command, mut ctx, row) = (
                                            entity.clone(),
                                            command.clone(),
                                            ctx.clone(),
                                            row.clone(),
                                        );
                                        ctx.row = Some(row);
                                        entity.update(cx, |s, cx| {
                                            s.trigger_command(&command, ctx, w, cx)
                                        });
                                    },
                                ));
                            }
                            menu
                        }),
                );
            }
            line = line.child(TableCell::new().child(actions));
        }
        table_body = table_body.child(line);
    }
    body = body.child(
        h_flex()
            .min_w_0()
            .w_full()
            .child(
                Table::new()
                    .small()
                    .w_auto()
                    .min_w_full()
                    .flex_shrink_0()
                    .id(SharedString::from(format!("table-{at}")))
                    .accessibility_label(block["id"].as_str().unwrap_or("列表").to_owned())
                    .child(TableHeader::new().child(header))
                    .child(table_body),
            )
            .overflow_x_scrollbar()
            .id(SharedString::from(format!("scroll-{at}"))),
    );
    body.into_any_element()
}

impl Studio {
    pub(super) fn table_page(
        &mut self,
        at: &str,
        delta: i32,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let page = self.page.clone();
        let Some(block) = self
            .catalog
            .page(&page)
            .and_then(|page| find_block(&page.blocks, at))
        else {
            return;
        };
        let slot_key = format!("table:{page}:{at}");
        let after = self
            .data
            .get(&slot_key)
            .and_then(|slot| slot.result.get("after"))
            .filter(|value| !value.is_null())
            .cloned();
        let state = self.tables.entry(at.to_owned()).or_default();
        if delta < 0 {
            let Some(previous) = state.previous.pop() else {
                return;
            };
            state.cursor = previous;
        } else {
            let Some(after) = after else {
                return;
            };
            let current = state.cursor.clone();
            state.previous.push(current);
            state.cursor = Some(after);
        }
        let cursor = self.tables.get(at).and_then(|state| state.cursor.clone());
        match data_request_slot(self, &page, at, &block["data"], cursor, true) {
            Ok((slot_key, prepared)) => {
                let entry = self.data.entry(slot_key.clone()).or_default();
                entry.loading = true;
                entry.error = None;
                let (source, app) = (self.source.clone(), self.app.clone());
                self.run_async(
                    w,
                    cx,
                    move || call_prepared(&source, &app, &prepared),
                    move |s, result, w, cx| {
                        let entry = s.data.entry(slot_key).or_default();
                        entry.loading = false;
                        match result {
                            Ok(value) => {
                                entry.result = value;
                                entry.error = None;
                            }
                            Err(error) => {
                                entry.error = Some(error.clone());
                                s.report_error(error, w, cx);
                            }
                        }
                    },
                );
            }
            Err(error) => {
                if let Some(slot) = self.data.get_mut(&slot_key) {
                    slot.error = Some(error.clone());
                    slot.loading = false;
                }
                self.report_error(error, w, cx);
            }
        }
    }

    pub(super) fn export_table(
        &mut self,
        page: &str,
        at: &str,
        export: &Value,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(block) = self
            .catalog
            .page(page)
            .and_then(|page| find_block(&page.blocks, at))
        else {
            return;
        };
        let scope = export["scope"].as_str().unwrap_or("page").to_owned();
        let name = export["name"].as_str().unwrap_or("export.csv").to_owned();
        let columns = export["columns"].as_array().cloned().unwrap_or_default();
        let rows_path = block["rows"].as_str().unwrap_or("/items").to_owned();
        let id_path = block["id_path"].as_str().unwrap_or("/id").to_owned();
        let slot_key = format!("table:{page}:{at}");
        let current_rows = self
            .data
            .get(&slot_key)
            .map(|slot| {
                render::pointer(&slot.result, &rows_path)
                    .as_array()
                    .cloned()
                    .unwrap_or_default()
            })
            .unwrap_or_default();
        let rows = match scope.as_str() {
            "selected" => {
                let selected = self
                    .tables
                    .get(at)
                    .map(|state| state.selected.clone())
                    .unwrap_or_default();
                if selected.is_empty() {
                    w.push_notification(Notification::warning("请先勾选要导出的项"), cx);
                    return;
                }
                current_rows
                    .into_iter()
                    .filter(|row| {
                        render::pointer(row, &id_path)
                            .as_str()
                            .is_some_and(|id| selected.contains(id))
                    })
                    .collect::<Vec<_>>()
            }
            "all" => {
                let request = block["data"].clone();
                let bindings = self.bindings_full(
                    &CmdContext {
                        page: page.to_owned(),
                        ..Default::default()
                    },
                    None,
                    None,
                    None,
                );
                let (source, app) = (self.source.clone(), self.app.clone());
                self.run_async(
                    w,
                    cx,
                    move || {
                        let mut rows = Vec::new();
                        let mut cursor: Option<Value> = None;
                        for _ in 0..500 {
                            let mut bindings = bindings.clone();
                            bindings.cursor = cursor.clone();
                            let prepared = forms::prepare_request(&request, &bindings)?;
                            let result = call_prepared(&source, &app, &prepared)?;
                            rows.extend(
                                render::pointer(&result, &rows_path)
                                    .as_array()
                                    .cloned()
                                    .unwrap_or_default(),
                            );
                            if rows.len() > 50_000 {
                                return Err("导出行数超过 50000，请改用分批导出".into());
                            }
                            match result.get("after").filter(|value| !value.is_null()) {
                                Some(after) if Some(after) != cursor.as_ref() => {
                                    cursor = Some(after.clone());
                                }
                                _ => break,
                            }
                        }
                        Ok(rows)
                    },
                    move |s, result, w, cx| match result {
                        Ok(rows) => s.write_export(name.clone(), columns, rows, w, cx),
                        Err(error) => s.report_error(error, w, cx),
                    },
                );
                return;
            }
            _ => current_rows,
        };
        self.write_export(name, columns, rows, w, cx);
    }

    fn write_export(
        &mut self,
        name: String,
        columns: Vec<Value>,
        rows: Vec<Value>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let dir = match crate::data_dir() {
            Ok(dir) => dir,
            Err(error) => {
                self.report_error(error.to_string(), w, cx);
                return;
            }
        };
        let picker = cx.prompt_for_new_path(&dir, Some(&name));
        let origin = self.source.clone();
        cx.spawn_in(w, async move |weak, cx| {
            let picked = picker
                .await
                .map_err(|e| e.to_string())
                .and_then(|result| result.map_err(|e| e.to_string()));
            Studio::settle(weak, cx, &origin, |s, w, cx| match picked {
                Ok(Some(path)) => match write_csv(&path, &columns, &rows) {
                    Ok(count) => s.toast(format!("已导出 {count} 行"), w, cx),
                    Err(error) => s.report_error(error, w, cx),
                },
                Ok(None) => {}
                Err(error) => s.report_error(error, w, cx),
            });
        })
        .detach();
    }
}

fn write_csv(path: &std::path::Path, columns: &[Value], rows: &[Value]) -> Result<usize, String> {
    let mut file = tempfile::NamedTempFile::new_in(path.parent().ok_or("请选择导出目录")?)
        .map_err(|e| e.to_string())?;
    {
        let mut writer = csv::Writer::from_writer(&mut file);
        writer
            .write_record(
                columns
                    .iter()
                    .map(|column| column["label"].as_str().unwrap_or_default().to_owned()),
            )
            .map_err(|e| e.to_string())?;
        for row in rows {
            let record = columns
                .iter()
                .map(|column| {
                    let value = render::pointer(row, column["path"].as_str().unwrap_or(""));
                    render::export_text(column["format"].as_str().unwrap_or("text"), &value)
                })
                .collect::<Vec<_>>();
            writer.write_record(record).map_err(|e| e.to_string())?;
        }
        writer.flush().map_err(|e| e.to_string())?;
    }
    file.persist_noclobber(path)
        .map_err(|e| format!("导出失败，请选择新文件名。{e}"))?;
    Ok(rows.len())
}

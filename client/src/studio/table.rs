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
    let query = query.to_lowercase();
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
    let had_rows = !all_rows.is_empty();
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
                                    s.refresh_page_data(w, cx);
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
                entity.update(cx, |s, cx| s.refresh_page_data(w, cx));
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
        let text = if had_rows && !search_local.trim().is_empty() {
            "没有匹配的结果"
        } else {
            block["empty"].as_str().unwrap_or("暂无数据")
        }
        .to_owned();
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
        let chosen: Vec<(String, Value)> = rows
            .iter()
            .filter_map(|row| {
                let id = render::pointer(row, id_path).as_str()?.to_owned();
                Some((id, row.clone()))
            })
            .collect();
        header = header.child(
            TableHead::new().child(
                Checkbox::new(SharedString::from(format!("select-all-{at}")))
                    .small()
                    .accessibility_label("选择本页全部")
                    .checked(all_selected)
                    .on_change(move |value: &bool, _, cx| {
                        let value = *value;
                        let (entity, at, chosen) = (entity2.clone(), at2.clone(), chosen.clone());
                        entity.update(cx, |s, cx| {
                            let table = s.tables.entry(at).or_default();
                            for (id, row) in &chosen {
                                table.mark(id.clone(), row.clone(), value);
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
            let (entity2, at2, id2, row2) =
                (entity.clone(), at.to_owned(), id.clone(), row.clone());
            line = line.child(
                TableCell::new().child(
                    Checkbox::new(SharedString::from(format!("sel-{at}-{id}")))
                        .small()
                        .accessibility_label(format!("选择 {id}"))
                        .checked(checked)
                        .on_change(move |value: &bool, _, cx| {
                            let value = *value;
                            let (entity, at, id, row) =
                                (entity2.clone(), at2.clone(), id2.clone(), row2.clone());
                            entity.update(cx, |s, cx| {
                                s.tables.entry(at).or_default().mark(id, row, value);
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
                let row_label = if id3.is_empty() {
                    columns.first().map_or_else(String::new, |column| {
                        render::format_text(
                            column["format"].as_str().unwrap_or("text"),
                            Some(column),
                            &render::pointer(row, column["path"].as_str().unwrap_or("")),
                        )
                    })
                } else {
                    id3.clone()
                };
                let more_label = if row_label.trim().is_empty() || row_label == "—" {
                    "更多操作".to_owned()
                } else {
                    format!("{row_label} 的更多操作")
                };
                actions = actions.child(
                    Button::new(SharedString::from(format!("row-menu-{at}-{id3}")))
                        .xsmall()
                        .ghost()
                        .icon(IconName::Ellipsis)
                        .accessibility_label(more_label)
                        .tooltip("更多操作")
                        .dropdown_menu(move |mut menu, _, _| {
                            for command in &commands {
                                let label =
                                    command["label"].as_str().unwrap_or_default().to_owned();
                                let icon = command["icon"].as_str().and_then(render::icon_for);
                                let danger = command["tone"].as_str() == Some("danger");
                                let (entity, command, ctx, row) =
                                    (entity3.clone(), command.clone(), ctx3.clone(), row3.clone());
                                menu = menu.item(
                                    PopupMenuItem::new(label)
                                        .when_some(icon, |item, icon| item.icon(icon))
                                        .when(danger, |item| item.danger())
                                        .on_click(move |_, w, cx| {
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
                                        }),
                                );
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
        if self.data.get(&slot_key).is_some_and(|slot| slot.loading) {
            return;
        }
        let after = self
            .data
            .get(&slot_key)
            .and_then(|slot| slot.result.get("after"))
            .filter(|value| !value.is_null())
            .cloned();
        let (before_cursor, before_previous) = self
            .tables
            .get(at)
            .map(|state| (state.cursor.clone(), state.previous.clone()))
            .unwrap_or_default();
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
                let generation = self.next_generation();
                let entry = self.data.entry(slot_key.clone()).or_default();
                entry.start(generation);
                let (source, app) = (self.source.clone(), self.app.clone());
                let at_key = at.to_owned();
                self.run_async(
                    w,
                    cx,
                    move || call_prepared(&source, &app, &prepared),
                    move |s, result, w, cx| {
                        let error = result.as_ref().err().cloned();
                        let applied = s
                            .data
                            .get_mut(&slot_key)
                            .is_some_and(|entry| entry.settle(generation, result));
                        if applied && let Some(error) = error {
                            if let Some(state) = s.tables.get_mut(&at_key) {
                                state.rollback_page(before_cursor, before_previous);
                            }
                            s.report_error(error, w, cx);
                        }
                    },
                );
            }
            Err(error) => {
                let generation = self.next_generation();
                if let Some(slot) = self.data.get_mut(&slot_key) {
                    slot.generation = generation;
                    slot.error = Some(error.clone());
                    slot.loading = false;
                }
                if let Some(state) = self.tables.get_mut(at) {
                    state.rollback_page(before_cursor, before_previous);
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
                // 勾选保留跨页的行值，导出所选不只覆盖当前页。
                let Some(table) = self
                    .tables
                    .get(at)
                    .filter(|table| !table.selected_rows.is_empty())
                else {
                    w.push_notification(Notification::warning("请先勾选要导出的项"), cx);
                    return;
                };
                selected_export_rows(table)
            }
            "all" => {
                let request = block["data"].clone();
                // 「导出全部」不带页面的筛选与本地搜索值，避免只导出筛选命中的行。
                let bindings = all_export_bindings(self.bindings_full(
                    &CmdContext {
                        page: page.to_owned(),
                        ..Default::default()
                    },
                    None,
                    None,
                    None,
                ));
                let (source, app) = (self.source.clone(), self.app.clone());
                self.run_async(
                    w,
                    cx,
                    move || {
                        collect_export_rows(&rows_path, |cursor| {
                            let mut bindings = bindings.clone();
                            bindings.cursor = cursor.cloned();
                            let prepared = forms::prepare_request(&request, &bindings)?;
                            call_prepared(&source, &app, &prepared)
                        })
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

const EXPORT_PAGES: usize = 2500;
const EXPORT_ROWS: usize = 50_000;

/// 导出全部时忽略 $filter/$local 来源的绑定，保留请求里的固定输入。
fn all_export_bindings(mut bindings: forms::Bindings) -> forms::Bindings {
    bindings.filters.clear();
    bindings.local_search.clear();
    bindings
}

/// 导出所选：使用勾选时保留的行值，因此包含之前分页勾选的行。
fn selected_export_rows(table: &TableState) -> Vec<Value> {
    table
        .selected_rows
        .iter()
        .filter(|(id, _)| table.selected.contains(id))
        .map(|(_, row)| row.clone())
        .collect()
}

/// CSV 单元格以公式或控制字符开头时加前导单引号，避免在表格软件中被当作公式执行。
fn csv_safe(text: String) -> String {
    match text.chars().next() {
        Some('=' | '+' | '-' | '@' | '\t' | '\r' | '\'') => format!("'{text}"),
        _ => text,
    }
}

/// 逐页读取全部行；游标用尽才结束，超过页数或行数上限时报错而不是静默截断。
fn collect_export_rows(
    rows_path: &str,
    mut fetch: impl FnMut(Option<&Value>) -> Result<Value, String>,
) -> Result<Vec<Value>, String> {
    let mut rows = Vec::new();
    let mut cursor: Option<Value> = None;
    let mut more = false;
    for _ in 0..EXPORT_PAGES {
        let result = fetch(cursor.as_ref())?;
        rows.extend(
            render::pointer(&result, rows_path)
                .as_array()
                .cloned()
                .unwrap_or_default(),
        );
        if rows.len() > EXPORT_ROWS {
            return Err("导出行数超过 50000，请改用分批导出".into());
        }
        match result.get("after").filter(|value| !value.is_null()) {
            Some(after) if Some(after) != cursor.as_ref() => {
                cursor = Some(after.clone());
                more = true;
            }
            _ => {
                more = false;
                break;
            }
        }
    }
    if more {
        return Err("导出页数超过上限，请缩小筛选范围后分批导出".into());
    }
    Ok(rows)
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
                    csv_safe(render::export_text(
                        column["format"].as_str().unwrap_or("text"),
                        &value,
                    ))
                })
                .collect::<Vec<_>>();
            writer.write_record(record).map_err(|e| e.to_string())?;
        }
        writer.flush().map_err(|e| e.to_string())?;
    }
    // 保存对话框已确认覆盖同名文件，这里直接替换临时文件。
    file.persist(path).map_err(|e| format!("导出失败，{e}"))?;
    Ok(rows.len())
}

#[cfg(test)]
mod tests {
    use super::{
        all_export_bindings, collect_export_rows, csv_safe, matches_keywords, selected_export_rows,
    };
    use serde_json::{Value, json};

    #[test]
    fn export_all_reads_every_page_and_reports_unfinished() {
        let pages = [
            json!({"items": [{"id": "a"}], "after": "p2"}),
            json!({"items": [{"id": "b"}], "after": "p3"}),
            json!({"items": [{"id": "c"}]}),
        ];
        let seen = std::cell::RefCell::new(Vec::new());
        let mut index = 0;
        let rows = collect_export_rows("/items", |cursor| {
            seen.borrow_mut()
                .push(cursor.and_then(Value::as_str).map(str::to_owned));
            let page = pages[index].clone();
            index += 1;
            Ok(page)
        })
        .expect("导出全部");
        assert_eq!(
            *seen.borrow(),
            [None, Some("p2".to_owned()), Some("p3".to_owned())]
        );
        assert_eq!(
            rows.iter().map(|row| row["id"].clone()).collect::<Vec<_>>(),
            [json!("a"), json!("b"), json!("c")]
        );

        // 游标没有前进时视为已到末页，避免死循环。
        let mut calls = 0;
        let stuck = collect_export_rows("/items", |_| {
            calls += 1;
            Ok(json!({"items": [{"id": calls}], "after": "same"}))
        });
        assert_eq!(
            stuck.expect("重复游标结束").len(),
            2,
            "重复游标应停在第二次请求"
        );
        assert_eq!(calls, 2);

        // 每页都有新游标但超过页数上限时必须报错，不能当作导出了全部。
        let mut fetched = 0;
        let capped = collect_export_rows("/items", |_| {
            fetched += 1;
            Ok(json!({"items": [{"id": fetched}], "after": fetched}))
        });
        assert!(capped.is_err());
        assert_eq!(fetched, super::EXPORT_PAGES);
    }

    #[test]
    fn local_search_ignores_case_of_the_query() {
        let values = ["使用中 active".to_owned(), "ABC".to_owned()];
        assert!(matches_keywords("ACTIVE", &values));
        assert!(matches_keywords("abc", &values));
        assert!(!matches_keywords("missing", &values));
    }

    #[test]
    fn export_replaces_an_existing_file_after_confirmation() {
        let dir = tempfile::tempdir().expect("临时目录");
        let path = dir.path().join("licenses.csv");
        let columns = vec![json!({"label": "卡密", "path": "/key"})];
        std::fs::write(&path, "旧内容").expect("旧文件");
        assert_eq!(
            super::write_csv(&path, &columns, &[json!({"key": "new"})]).expect("覆盖导出"),
            1
        );
        let text = std::fs::read_to_string(&path).expect("导出文件");
        assert_eq!(text.lines().collect::<Vec<_>>(), ["卡密", "new"]);
        assert_eq!(
            super::write_csv(&path, &columns, &[json!({"key": "old"})]).expect("再次覆盖"),
            1
        );
        let text = std::fs::read_to_string(&path).expect("导出文件");
        assert_eq!(text.lines().collect::<Vec<_>>(), ["卡密", "old"]);
    }

    #[test]
    fn export_all_ignores_page_filters() {
        let mut bindings = super::forms::Bindings::default();
        bindings
            .filters
            .insert("search".to_owned(), "abc".to_owned());
        bindings
            .filters
            .insert("status".to_owned(), "banned".to_owned());
        bindings.local_search.insert("0".to_owned(), "x".to_owned());
        let bindings = all_export_bindings(bindings);
        assert!(bindings.filters.is_empty() && bindings.local_search.is_empty());
        let request = json!({"op": "invoke", "action": "licenses", "input": {
            "search": "$filter.search",
            "status": "$filter.status",
            "fixed": "keep",
            "after": "$cursor"
        }});
        let prepared = super::forms::prepare_request(&request, &bindings).expect("请求");
        assert_eq!(prepared.input, Some(json!({"fixed": "keep"})));
    }

    #[test]
    fn csv_escapes_formula_cells_and_round_trips() {
        for (original, escaped) in [
            ("=2+2", "'=2+2"),
            ("+1", "'+1"),
            ("-1", "'-1"),
            ("@cmd", "'@cmd"),
            ("\tx", "'\tx"),
            ("\rx", "'\rx"),
            ("'=HYPERLINK(\"x\")", "''=HYPERLINK(\"x\")"),
            ("'普通", "''普通"),
            ("普通", "普通"),
            ("x=1", "x=1"),
        ] {
            assert_eq!(csv_safe(original.to_owned()), escaped, "{original:?}");
        }
        let dir = tempfile::tempdir().expect("临时目录");
        let path = dir.path().join("export.csv");
        let columns = vec![
            json!({"label": "卡密", "path": "/key"}),
            json!({"label": "备注", "path": "/note"}),
        ];
        let rows = vec![json!({"key": "=2+2", "note": "'=HYPERLINK(\"x\")"})];
        super::write_csv(&path, &columns, &rows).expect("导出");
        let mut reader = csv::Reader::from_path(&path).expect("读取导出");
        let record = reader.records().next().expect("一行").expect("记录");
        assert_eq!(&record[0], "'=2+2");
        assert_eq!(&record[1], "''=HYPERLINK(\"x\")");
    }

    #[test]
    fn export_selected_uses_rows_kept_from_earlier_pages() {
        let mut table = super::TableState::default();
        table.mark("a".into(), json!({"id": "a", "key": "A"}), true);
        table.mark("b".into(), json!({"id": "b", "key": "B"}), true);
        table.mark("c".into(), json!({"id": "c", "key": "C"}), true);
        table.unselect("c");
        assert_eq!(
            selected_export_rows(&table),
            [
                json!({"id": "a", "key": "A"}),
                json!({"id": "b", "key": "B"})
            ]
        );
    }
}

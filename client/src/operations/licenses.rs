use super::table::{columns_for, record_value};
use super::*;

const STATUSES: [(&str, &str); 6] = [
    ("", "全部状态"),
    ("unused", "未使用"),
    ("active", "使用中"),
    ("banned", "已封禁"),
    ("expired", "已过期"),
    ("frozen", "已冻结"),
];

fn status_title(status: &str) -> &str {
    STATUSES
        .iter()
        .find(|(id, _)| *id == status)
        .map_or(status, |(_, label)| *label)
}

pub(super) fn card_value(row: &Value, pointer: &str) -> String {
    let value = row.pointer(pointer).unwrap_or(&Value::Null);
    if value.is_null() {
        return "—".into();
    }
    match pointer {
        "/key" => {
            let key = value.as_str().unwrap_or_default();
            let start = key.chars().count().saturating_sub(4);
            if start == 0 {
                return "••••".into();
            }
            format!("••••  {}", key.chars().skip(start).collect::<String>())
        }
        "/status" => status_title(value.as_str().unwrap_or("未知")).to_owned(),
        "/activated" | "/created" | "/expires" => value
            .as_f64()
            .and_then(|s| jiff::Timestamp::from_second(s as i64).ok())
            .map(|time| {
                time.to_zoned_datetime(jiff::tz::TimeZone::UTC)
                    .date()
                    .to_string()
            })
            .unwrap_or_else(|| literal(value)),
        "/bound" => format!("{} 台", literal(value)),
        "/sessions" => format!("{} 个", literal(value)),
        _ => literal(value),
    }
}

pub(super) fn set_page_selection(s: &mut Studio, cards: &[(String, String)], checked: bool) {
    s.confirm = None;
    for (id, key) in cards {
        if checked {
            s.cards.selected.insert(id.clone(), key.clone());
        } else {
            s.cards.selected.remove(id);
        }
    }
}

fn card_commands(
    mut menu: PopupMenu,
    view: WeakEntity<Studio>,
    card: Option<(String, String)>,
) -> PopupMenu {
    let copy_view = view.clone();
    let copy_key = card.as_ref().map(|(_, key)| key.clone());
    menu = menu
        .item(
            PopupMenuItem::new(if card.is_some() {
                "复制卡密"
            } else {
                "复制所选卡密"
            })
            .on_click(move |_, _, cx| {
                if let Some(studio) = copy_view.upgrade() {
                    let text = copy_key.clone().unwrap_or_else(|| {
                        studio
                            .read(cx)
                            .cards
                            .selected
                            .values()
                            .cloned()
                            .collect::<Vec<_>>()
                            .join("\n")
                    });
                    cx.write_to_clipboard(ClipboardItem::new_string(text))
                }
            }),
        )
        .separator();
    let edit = view.clone();
    let target = card.clone();
    menu = menu.item(
        PopupMenuItem::new(if card.is_some() {
            "编辑卡密"
        } else {
            "批量编辑"
        })
        .on_click(move |_, w, cx| {
            if let Some(studio) = edit.upgrade() {
                studio.update(cx, |s, cx| s.start_card_edit(target.clone(), w, cx))
            }
        }),
    );
    if let Some(item) = card.as_ref() {
        for (kind, label) in [
            ("devices", "查看设备"),
            ("sessions", "查看会话"),
            ("audit", "查看操作记录"),
        ] {
            let link = view.clone();
            let card = item.clone();
            menu = menu.item(PopupMenuItem::new(label).on_click(move |_, w, cx| {
                if let Some(studio) = link.upgrade() {
                    studio.update(cx, |s, cx| s.show_related(kind, Some(card.clone()), w, cx))
                }
            }));
        }
    }
    menu = menu.separator();
    for (action, label) in [
        ("ban", "封禁"),
        ("unban", "解封"),
        ("freeze", "冻结"),
        ("thaw", "解冻"),
        ("unbind", "解绑"),
        ("reset_first", "重置首次绑定"),
        ("revoke", "删除"),
    ] {
        let weak = view.clone();
        let target = card.as_ref().map(|(id, _)| id.clone());
        menu = menu.item(PopupMenuItem::new(label).on_click(move |_, w, cx| {
            if let Some(studio) = weak.upgrade() {
                studio.update(cx, |s, cx| {
                    s.prepare_target(label, action, target.as_deref(), w, cx)
                })
            }
        }));
    }
    menu
}

impl Studio {
    pub(super) fn license_rows(
        &self,
        block: &Value,
        rows: &[Value],
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let records = self.records.get("licenses");
        let cards: Rc<[_]> = rows
            .iter()
            .filter_map(|r| Some((r["id"].as_str()?.to_owned(), r["key"].as_str()?.to_owned())))
            .collect();
        let checked = cards
            .iter()
            .filter(|(id, _)| self.cards.selected.contains_key(id))
            .count();
        let all = checked > 0 && checked == cards.len();
        let status = self.cards.status_filter.clone();
        let weak = cx.weak_entity();
        let filter = Button::new("license-filter")
            .small()
            .ghost()
            .label(status_title(&status).to_owned())
            .disabled(self.busy())
            .icon(IconName::ChevronDown)
            .dropdown_menu(move |mut menu, _, _| {
                for (key, title) in STATUSES {
                    let view = weak.clone();
                    menu = menu.item(PopupMenuItem::new(title).checked(status == key).on_click(
                        move |_, w, cx| {
                            if let Some(view) = view.upgrade() {
                                view.update(cx, |s, cx| {
                                    if s.cards.status_filter != key {
                                        s.cards.status_filter = key.into();
                                        s.query("licenses", None, true, w, cx)
                                    }
                                })
                            }
                        },
                    ));
                }
                menu
            });
        let weak = cx.weak_entity();
        let for_export = cards.clone();
        let selected_count = self.cards.selected.len();
        let more = Button::new("license-more")
            .ghost()
            .small()
            .icon(IconName::Ellipsis)
            .accessibility_label("更多卡密操作")
            .tooltip("更多卡密操作")
            .disabled(self.busy())
            .dropdown_menu(move |menu, _, _| {
                let import = weak.clone();
                let export = weak.clone();
                let detailed = weak.clone();
                let entire = weak.clone();
                let page = for_export.clone();
                menu.item(PopupMenuItem::new("导入卡密").on_click(move |_, _, cx| {
                    if let Some(view) = import.upgrade() {
                        view.update(cx, |s, cx| {
                            s.confirm = None;
                            s.cards.panel = Some("import");
                            cx.notify()
                        })
                    }
                }))
                .when(selected_count > 0, |menu| {
                    menu.item(
                        PopupMenuItem::new(format!("导出已选 {selected_count} 张 JSON")).on_click(
                            move |_, w, cx| {
                                if let Some(view) = detailed.upgrade() {
                                    view.update(cx, |s, cx| {
                                        s.confirm = None;
                                        s.export_details(false, w, cx)
                                    })
                                }
                            },
                        ),
                    )
                })
                .item(
                    PopupMenuItem::new("导出全部卡密 JSON").on_click(move |_, _, cx| {
                        if let Some(view) = entire.upgrade() {
                            view.update(cx, |s, cx| {
                                s.confirm = Some(Request {
                                    label: format!(
                                        "导出「{}」全部卡密？将忽略筛选和勾选，文件包含卡密原文。",
                                        literal(&s.app["name"])
                                    ),
                                    op: "export_all_json".into(),
                                    params: Value::Null,
                                });
                                cx.notify();
                            })
                        }
                    }),
                )
                .item(
                    PopupMenuItem::new("导出本页 CSV").on_click(move |_, w, cx| {
                        if let Some(view) = export.upgrade() {
                            view.update(cx, |s, cx| s.export(page.to_vec(), w, cx))
                        }
                    }),
                )
            });
        let toggle = |name: &'static str| {
            cx.listener(move |s, _: &ClickEvent, w, cx| {
                s.confirm = None;
                if name == "advanced" && s.cards.created_since.is_none() {
                    s.cards.created_since = Some(cx.new(|cx| {
                        DatePickerState::new(w, cx)
                            .date_format("%Y-%m-%d %H:%M:%S")
                            .time_precision(TimePrecision::Second)
                            .time_zone(jiff::tz::TimeZone::UTC)
                    }));
                }
                s.cards.panel = if s.cards.panel == Some(name) {
                    None
                } else {
                    Some(name)
                };
                cx.notify();
            })
        };
        let mut body = GroupBox::new().id("card-controls").fill().child(
            Toolbar::new("license-tools")
                .small()
                .flex_wrap()
                .content(Label::new("搜索卡密"))
                .content(
                    h_flex().flex_1().child(
                        Input::new(&self.inputs["search"])
                            .small()
                            .aria_label("搜索卡密、ID 或备注")
                            .cleanable(true),
                    ),
                )
                .child(
                    Button::new("search-cards")
                        .icon(IconName::Search)
                        .label("查询")
                        .disabled(self.busy())
                        .on_click(
                            cx.listener(|s, _, w, cx| s.query("licenses", None, true, w, cx)),
                        ),
                )
                .content(filter)
                .child(
                    Button::new("advanced")
                        .label("高级筛选")
                        .selected(self.cards.panel == Some("advanced"))
                        .on_click(toggle("advanced")),
                )
                .content(
                    Button::new("issue")
                        .small()
                        .when(
                            self.cards.selected.is_empty() && self.cards.panel.is_none(),
                            |v| v.primary(),
                        )
                        .selected(self.cards.panel == Some("issue"))
                        .label("生成卡密")
                        .icon(IconName::Plus)
                        .on_click(toggle("issue")),
                )
                .content(more)
                .when(records.is_some_and(|r| !r.paginated()), |bar| {
                    bar.content(Label::new("").secondary(format!("{} 张", rows.len())))
                }),
        );
        if !self.cards.selected.is_empty() && self.cards.panel.is_none() {
            let weak = cx.weak_entity();
            body = body.child(
                Toolbar::new("bulk-actions")
                    .small()
                    .flex_wrap()
                    .content(
                        Tag::secondary()
                            .small()
                            .child(format!("已选 {} 张", self.cards.selected.len())),
                    )
                    .content(
                        Button::new("renew")
                            .small()
                            .primary()
                            .label("批量续期")
                            .on_click(cx.listener(|s, _, w, cx| s.start_card_edit(None, w, cx))),
                    )
                    .content(
                        Button::new("batch")
                            .small()
                            .label("批量操作")
                            .icon(IconName::ChevronDown)
                            .dropdown_menu(move |menu, _, _| {
                                card_commands(menu, weak.clone(), None)
                            }),
                    )
                    .content(
                        Button::new("export-selected")
                            .small()
                            .label("导出所选 CSV")
                            .on_click(cx.listener(|s, _, w, cx| {
                                let selected = s
                                    .cards
                                    .selected
                                    .iter()
                                    .map(|(id, key)| (id.clone(), key.clone()))
                                    .collect();
                                s.export(selected, w, cx)
                            })),
                    )
                    .child(
                        Button::new("clear-selection")
                            .label("取消选择")
                            .on_click(cx.listener(|s, _, _, cx| {
                                s.cards.selected.clear();
                                s.confirm = None;
                                s.cards.panel = None;
                                cx.notify()
                            })),
                    ),
            );
        }
        if self.cards.panel == Some("advanced") {
            body = body.child(
                Toolbar::new("advanced-options")
                    .small()
                    .flex_wrap()
                    .content(
                        h_flex()
                            .flex_1()
                            .child(self.fields(&[("duration", "有效时长（小时）")])),
                    )
                    .when_some(self.cards.created_since.as_ref(), |bar, picker| {
                        bar.content(
                            v_form().small().child(
                                field().label("创建时间起（UTC）").child(
                                    DatePicker::new(picker)
                                        .small()
                                        .w_auto()
                                        .accessibility_label("创建时间起（UTC）")
                                        .placeholder("不限")
                                        .cleanable(true)
                                        .disabled(self.busy()),
                                ),
                            ),
                        )
                    })
                    .content(
                        Button::new("apply-filter")
                            .small()
                            .disabled(self.busy())
                            .primary()
                            .label("应用筛选")
                            .on_click(
                                cx.listener(|s, _, w, cx| s.query("licenses", None, true, w, cx)),
                            ),
                    )
                    .child(
                        Button::new("reset-filter")
                            .small()
                            .disabled(self.busy())
                            .label("重置")
                            .on_click(cx.listener(|s, _, w, cx| {
                                if let Some(picker) = &s.cards.created_since {
                                    picker.update(cx, |p, cx| {
                                        p.set_date_time(DateTime::Single(None), w, cx)
                                    });
                                }
                                for key in ["duration", "search"] {
                                    s.set(key, String::new(), w, cx);
                                }
                                s.cards.status_filter.clear();
                                s.query("licenses", None, true, w, cx)
                            })),
                    )
                    .child(
                        Button::new("close-panel")
                            .small()
                            .ghost()
                            .label("关闭")
                            .on_click(cx.listener(|s, _, _, cx| {
                                s.cards.panel = None;
                                cx.notify()
                            })),
                    ),
            );
        }
        let mut body = v_flex().size_full().min_w_0().child(body.flex_shrink_0());
        if let Some(kind @ ("issue" | "import" | "renew")) = self.cards.panel {
            body = body.child(self.card_panel(kind, cx));
        }
        let cols = columns_for("licenses", block);
        let mut header = TableRow::new();
        for (index, (label, _)) in cols.iter().enumerate() {
            let head = TableHead::new();
            header = header.child(if index == 0 {
                let page = cards.clone();
                head.child(
                    Checkbox::new("license-all")
                        .small()
                        .label(label.clone())
                        .accessibility_label(format!("{}，全选本页", label))
                        .checked(all)
                        .disabled(page.is_empty() || self.busy())
                        .indeterminate(checked > 0 && !all)
                        .on_change(cx.listener(move |s, value: &bool, _, cx| {
                            set_page_selection(s, &page, *value);
                            cx.notify()
                        })),
                )
            } else {
                head.child(Label::new(label.clone()))
            });
        }
        let mut table_body = TableBody::new();
        for record in rows {
            let Some(id) = record["id"].as_str() else {
                continue;
            };
            let key = literal(&record["key"]);
            let mut row = TableRow::new().id(SharedString::from(id.to_owned()));
            for (index, (_, path)) in cols.iter().enumerate() {
                let value = record_value("licenses", record, path);
                let mut cell = TableCell::new();
                if index == 0 {
                    let card = (id.to_owned(), key.clone());
                    cell = cell.child(
                        Checkbox::new(SharedString::from(format!("check-{id}")))
                            .small()
                            .accessibility_label(format!("选择卡密 {value}"))
                            .label(value)
                            .disabled(self.busy())
                            .checked(self.cards.selected.contains_key(id))
                            .on_change(cx.listener(move |s, value: &bool, _, cx| {
                                set_page_selection(s, std::slice::from_ref(&card), *value);
                                cx.notify()
                            })),
                    );
                } else if path == "/status" {
                    let tag = match record["status"].as_str() {
                        Some("active") => Tag::success(),
                        Some("banned") => Tag::danger(),
                        Some("frozen") => Tag::warning(),
                        Some("unused") => Tag::info(),
                        _ => Tag::secondary(),
                    };
                    cell = cell.child(tag.outline().child(value));
                } else {
                    cell = cell.child(Label::new(value).truncate());
                }
                row = row.child(cell);
            }
            let weak = cx.weak_entity();
            let card = (id.to_owned(), key);
            let custom = self.bound_actions(block, record);
            let actions = Button::new(SharedString::from(format!("actions-{id}")))
                .ghost()
                .xsmall()
                .icon(IconName::Ellipsis)
                .accessibility_label(format!("卡密操作 {}", card_value(record, "/key")))
                .tooltip("更多卡密操作")
                .disabled(self.busy())
                .dropdown_menu(move |menu, _, _| {
                    let menu = card_commands(menu, weak.clone(), Some(card.clone()));
                    if custom.is_empty() {
                        menu
                    } else {
                        linked::row_menu(menu.separator(), &weak, &custom)
                    }
                });
            table_body = table_body.child(row.child(TableCell::new().child(actions)));
        }
        let grid = Table::new()
            .small()
            .id("license-list")
            .accessibility_label("卡密列表")
            .child(TableHeader::new().child(header.child(TableHead::new().child("操作"))))
            .child(table_body);
        let mut scroll = v_flex().flex_1().min_w_0().min_h_0().child(
            GroupBox::new()
                .id("license-records")
                .fill()
                .flex_shrink_0()
                .child(
                    h_flex()
                        .w_full()
                        .child(grid.w_auto().min_w_full().flex_shrink_0()),
                ),
        );
        if rows.is_empty() && records.is_some() && !self.busy() {
            scroll = scroll.child(Empty::new().header(
                EmptyHeader::new().title(EmptyTitle::new().child("本页没有符合条件的卡密")),
            ));
        }
        let scroll = scroll.overflow_scrollbar().id("card-scroll");
        let previous = records.and_then(|r| r.previous());
        let next = records
            .and_then(|r| r.result.get("after"))
            .filter(|c| !c.is_null())
            .cloned();
        if previous.is_none() && next.is_none() {
            return body.child(scroll).into_any_element();
        }
        let count = records.map_or(1, |r| r.number());
        let footer = Toolbar::new("license-footer")
            .small()
            .content(Label::new(format!("本页 {} 张", rows.len())))
            .content(h_flex().flex_1())
            .child(
                Button::new("previous")
                    .icon(IconName::ChevronLeft)
                    .accessibility_label("上一页")
                    .tooltip("上一页")
                    .disabled(self.busy() || previous.is_none())
                    .on_click(cx.listener(move |s, _, w, cx| {
                        if let Some(cursor) = &previous {
                            s.query("licenses", cursor.clone(), false, w, cx);
                        }
                    })),
            )
            .content(Label::new(format!("第 {count} 页")))
            .child(
                Button::new("next")
                    .icon(IconName::ChevronRight)
                    .accessibility_label("下一页")
                    .tooltip("下一页")
                    .disabled(self.busy() || next.is_none())
                    .on_click(cx.listener(move |s, _, w, cx| {
                        if next.is_some() {
                            s.query("licenses", next.clone(), false, w, cx);
                        }
                    })),
            );
        body.child(scroll)
            .child(
                GroupBox::new()
                    .id("license-page")
                    .fill()
                    .flex_shrink_0()
                    .child(footer),
            )
            .into_any_element()
    }
}

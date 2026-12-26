use super::*;

fn status_chart(block: &Value, data: &Value, cx: &App) -> Option<AnyElement> {
    let fields = block["fields"].as_array()?;
    if fields.is_empty() {
        return None;
    }
    let theme = cx.theme();
    let colors = [
        theme.info,
        theme.success,
        theme.muted_foreground,
        theme.warning,
        theme.danger,
    ];
    let total = total_cards(data);
    let mut states = Vec::new();
    let mut shown = HashSet::new();
    for pair in fields {
        let path = pair[1].as_str()?;
        let key = path.strip_prefix("/status/")?;
        let index = STATUSES.iter().position(|k| *k == key)?;
        if !shown.insert(index) {
            return None;
        }
        let count = data
            .pointer(path)
            .and_then(Value::as_u64)
            .unwrap_or_default();
        states.push((literal(&pair[0]), count, colors[index]));
    }
    if total == 0 {
        return Some(
            Empty::new()
                .header(EmptyHeader::new().title(EmptyTitle::new().child("暂无卡密")))
                .into_any_element(),
        );
    }
    let other = total - states.iter().map(|s| s.1).sum::<u64>();
    if other > 0 {
        states.push(("其他".to_owned(), other, theme.chart_2));
    }
    let mut summary = format!("卡密状态数量和占比，共 {total} 张");
    let bars = states
        .into_iter()
        .map(|(name, count, color)| {
            let share = count as f64 * 100. / total as f64;
            let percent = if count > 0 && share < 0.05 {
                "<0.1%".to_owned()
            } else if count < total && share >= 99.95 {
                ">99.9%".to_owned()
            } else {
                format!("{share:.1}%")
            };
            summary.push_str(&format!("，{name}，{count} 张，占比 {percent}"));
            (name, count, color, format!("{count} 张  {percent}"))
        })
        .collect::<Vec<_>>();
    Some(
        BarChart::new(bars)
            .id("license-status")
            .accessibility_label(summary)
            .alignment(BarAlignment::Left)
            .band(|b| b.0.clone())
            .value(|b| b.1 as f64)
            .fill(|b, _, _, _| b.2)
            .label(|b| b.3.clone())
            .name("卡密")
            .tooltip_title(|b| b.0.clone().into())
            .tooltip_value(|b, _| b.3.clone().into())
            .grid(false)
            .appear(false)
            .into_any_element(),
    )
}

impl Studio {
    pub(in crate::operations) fn chart_row(
        &self,
        page_id: &str,
        trend: &Value,
        status: &Value,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let Some(stats) = self.records.get("software") else {
            return v_flex().into_any_element();
        };
        let Some(chart) = status_chart(status, &stats.result, cx) else {
            return v_form()
                .columns(3)
                .child(
                    field()
                        .col_span(2)
                        .child(self.statistics(page_id, trend, false, cx)),
                )
                .child(field().child(self.statistics(page_id, status, false, cx)))
                .into_any_element();
        };
        let group = GroupBox::new()
            .id(SharedString::from(format!("{page_id}-trend")))
            .fill();
        let title = status["title"]
            .as_str()
            .unwrap_or("当前卡密状态")
            .to_owned();
        self.trend(group, trend, &stats.result, false, Some((title, chart)), cx)
    }

    pub(in crate::operations) fn statistics(
        &self,
        page_id: &str,
        block: &Value,
        compact: bool,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let Some(stats) = self.records.get("software") else {
            return v_flex().into_any_element();
        };
        let data = &stats.result;
        let kind = block["kind"].as_str().unwrap_or_default();
        let title = block["title"].as_str();
        let mut group = GroupBox::new().id(SharedString::from(format!("{page_id}-{kind}")));
        if kind == "trend" {
            return self.trend(group.fill(), block, data, compact, None, cx);
        }
        let fields = block["fields"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_default();
        if kind == "distribution" {
            group = group
                .fill()
                .title(title.unwrap_or("当前卡密状态").to_owned());
            if let Some(chart) = status_chart(block, data, cx) {
                return group
                    .child(h_flex().w_full().aspect_ratio(2.5).child(chart))
                    .into_any_element();
            }
        }
        let mut values = if kind == "details" {
            DescriptionList::new().small().columns(2)
        } else {
            DescriptionList::vertical()
                .large()
                .bordered(false)
                .columns(fields.len().clamp(1, 5))
        };
        for pair in fields {
            let path = pair[1].as_str().unwrap_or_default();
            let value = if path == "/total" {
                total_cards(data).to_string()
            } else {
                literal(
                    data.pointer(path)
                        .or_else(|| self.app.pointer(path))
                        .unwrap_or(&Value::Null),
                )
            };
            values = values.item(literal(&pair[0]), value, 1);
        }
        group
            .when(kind == "metrics", |g| {
                g.fill().when(title.is_none(), |g| g.title("关键指标"))
            })
            .when_some(title, |g, t| g.title(t.to_owned()))
            .child(values)
            .into_any_element()
    }

    fn trend(
        &self,
        mut group: GroupBox,
        block: &Value,
        data: &Value,
        compact: bool,
        status: Option<(String, AnyElement)>,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let today = data["today"].as_i64().unwrap_or_default();
        let series = block["series"].as_str();
        let created = series != Some("activated");
        let activated = series != Some("created");
        let title = block["title"].as_str().unwrap_or("卡密趋势");
        group = group.title(title.to_owned());
        let days = points(data);
        let mut controls = Toolbar::new("trend-period").small().flex_wrap();
        if let (Some(picker), Some(range)) = (&self.overview.picker, self.overview.range) {
            let weak = cx.weak_entity();
            controls = controls
                .content(
                    DatePicker::new(picker)
                        .small()
                        .w_auto()
                        .accessibility_label("趋势日期范围")
                        .disabled(self.busy())
                        .presets(presets(today))
                        .number_of_months(if compact { 1 } else { 2 }),
                )
                .content(
                    Button::new("trend-timezone")
                        .small()
                        .ghost()
                        .icon(IconName::ChevronDown)
                        .label(if range.offset == 0 {
                            "UTC"
                        } else {
                            "UTC+08:00"
                        })
                        .tooltip("统计时区")
                        .disabled(self.busy())
                        .dropdown_menu(move |mut menu, _, _| {
                            for (offset, name) in [(0, "UTC"), (480, "UTC+08:00")] {
                                let view = weak.clone();
                                menu = menu.item(
                                    PopupMenuItem::new(name)
                                        .checked(range.offset == offset)
                                        .on_click(move |_, w, cx| {
                                            if offset != range.offset
                                                && let Some(view) = view.upgrade()
                                            {
                                                view.update(cx, |s, cx| {
                                                    let new_today =
                                                        (now() + offset * 60).div_euclid(86400);
                                                    let shift = if range.end == today {
                                                        new_today - today
                                                    } else {
                                                        0
                                                    };
                                                    s.fetch_overview(
                                                        Some(Range {
                                                            start: range.start + shift,
                                                            end: range.end + shift,
                                                            offset,
                                                        }),
                                                        w,
                                                        cx,
                                                    );
                                                });
                                            }
                                        }),
                                );
                            }
                            menu
                        }),
                );
            for (length, name) in [(7, "近 7 天"), (30, "近 30 天")] {
                let next = Range::ending(today, length, range.offset);
                controls = controls.child(
                    Button::new(name)
                        .ghost()
                        .label(name)
                        .selected(range == next)
                        .disabled(self.busy())
                        .on_click(cx.listener(move |s, _, w, cx| {
                            if range != next {
                                s.fetch_overview(Some(next), w, cx)
                            }
                        })),
                );
            }
        }
        let export = Button::new("export-trend")
            .label("导出 CSV")
            .tooltip("导出所选日期的逐日统计")
            .disabled(self.busy() || days.is_empty())
            .on_click(cx.listener(move |s, _, w, cx| {
                let Some(stats) = s.records.get("software") else {
                    return;
                };
                let rows = csv_rows(&stats.result);
                s.export_csv(
                    "overview.csv",
                    ["date", "created", "activated", "utc_offset_minutes"],
                    rows,
                    "天的趋势数据",
                    w,
                    cx,
                );
            }));
        let mut choices = Vec::new();
        if created && activated {
            choices.push((
                Mode::Compare,
                if days.len() == 1 {
                    "单日对比"
                } else {
                    "趋势对比"
                },
            ));
        }
        if created {
            choices.push((Mode::Created, "新增柱图"));
        }
        if activated {
            choices.push((Mode::Activated, "激活柱图"));
        }
        choices.push((Mode::Table, "逐日明细"));
        let selected = choices
            .iter()
            .position(|(mode, _)| *mode == self.overview.mode)
            .unwrap_or(0);
        let mode = choices[selected].0;
        let mut tabs = TabBar::new("trend-mode")
            .small()
            .segmented()
            .selected_index(selected);
        for (_, label) in &choices {
            tabs = tabs.child(Tab::new().label(*label));
        }
        let tabs = tabs.on_click(cx.listener(move |s, index: &usize, _, cx| {
            s.overview.mode = choices[*index].0;
            s.overview.table_page = 1;
            cx.notify();
        }));
        group = if compact {
            group
                .child(controls.content(h_flex().flex_1()).child(export))
                .child(tabs)
        } else {
            group.child(
                controls
                    .content(h_flex().flex_1())
                    .content(tabs.w_auto().flex_shrink_0())
                    .child(export),
            )
        };
        let labels = ["新增", "激活"];
        let colors = [cx.theme().chart_2, cx.theme().success];
        let visible = [created, activated];
        let mut legend = Toolbar::new("series-total").small().flex_wrap();
        for (i, label) in labels.iter().enumerate() {
            if !visible[i] {
                continue;
            }
            let total: u64 = days.iter().map(|d| d.counts[i]).sum();
            legend = legend
                .content(Icon::new(IconName::Minus).small().text_color(colors[i]))
                .content(Label::new(format!("{label} {total} 张")));
        }
        if mode != Mode::Table && days.len() > 62 {
            legend = legend.content(Label::new("").secondary("按 7 天汇总"));
        }
        let charts = |primary: AnyElement| {
            if let Some((title, chart)) = status {
                group
                    .child(
                        v_form()
                            .columns(3)
                            .child(field().col_span(2).child(legend))
                            .child(
                                field().child(
                                    Toolbar::new("status-title")
                                        .small()
                                        .content(Label::new(title)),
                                ),
                            )
                            .child(field().label_indent(false).col_span(2).child(primary))
                            .child(
                                field()
                                    .label_indent(false)
                                    .grid()
                                    .grid_rows(1)
                                    .child(h_flex().min_w_0().h_full().child(chart)),
                            ),
                    )
                    .into_any_element()
            } else {
                group.child(legend).child(primary).into_any_element()
            }
        };
        if mode == Mode::Table {
            let page = self.overview.table_page.max(1);
            let mut head = TableRow::new().child(TableHead::new().child("日期"));
            for i in 0..2 {
                if visible[i] {
                    head = head.child(TableHead::new().min_w_0().child(labels[i]));
                }
            }
            let mut rows = TableBody::new();
            for p in days
                .iter()
                .rev()
                .skip((page - 1) * PAGE_SIZE)
                .take(PAGE_SIZE)
            {
                let mut row = TableRow::new().child(TableCell::new().child(p.date.to_string()));
                for (i, show) in visible.iter().enumerate() {
                    if *show {
                        row = row.child(TableCell::new().min_w_0().child(p.counts[i].to_string()));
                    }
                }
                rows = rows.child(row);
            }
            return charts(
                GroupBox::new()
                    .id("daily-table")
                    .child(
                        Table::new()
                            .small()
                            .accessibility_label("逐日新增和激活")
                            .child(TableHeader::new().child(head))
                            .child(rows),
                    )
                    .when(days.len() > PAGE_SIZE, |g| {
                        g.child(
                            Pagination::new("trend-page")
                                .small()
                                .total_pages(days.len().div_ceil(PAGE_SIZE))
                                .current_page(page)
                                .on_click(cx.listener(|s, n: &usize, _, cx| {
                                    s.overview.table_page = *n;
                                    cx.notify();
                                })),
                        )
                    })
                    .into_any_element(),
            );
        }
        let series = grouped(&days);
        let peak = series.iter().flat_map(|p| p.counts).max().unwrap_or(0);
        let ticks = if compact { 4 } else { 7 };
        let plot = h_flex()
            .w_full()
            .aspect_ratio(if compact { 3. } else { 2.5 });
        let chart = if mode == Mode::Compare && peak > 0 && series.len() > 1 {
            let step = peak / 4 + 1;
            let ymax = if step > 5 {
                step.next_multiple_of(5)
            } else {
                step
            } * 4;
            let lines = AreaChart::new(series)
                .id("compare-licenses")
                .accessibility_label("新增和激活卡密，共用日期和数量坐标轴")
                .x(|p| p.label())
                .y(|p| p.counts[0] as f64)
                .linear()
                .stroke(colors[0])
                .fill(Background::default())
                .name(labels[0])
                .y(|p| p.counts[1] as f64)
                .linear()
                .stroke(colors[1])
                .fill(Background::default())
                .name(labels[1])
                .tooltip_title(PointData::title)
                .tooltip_value(|p, i, _| format!("{} 张", p.counts[i]).into())
                .y_axis(true)
                .y_domain(0., ymax as f64)
                .y_padding(0., 0.)
                .y_tick_format(|n| format!("{n:.0}"))
                .y_tick_count(5)
                .x_tick_count(ticks)
                .appear(false);
            plot.child(lines)
        } else {
            let index = usize::from(mode == Mode::Activated);
            let bars: Vec<_> = if mode == Mode::Compare {
                series
                    .iter()
                    .flat_map(|p| {
                        (0..2)
                            .map(move |i| (labels[i].to_owned(), p.title(), p.counts[i], colors[i]))
                    })
                    .collect()
            } else {
                series
                    .iter()
                    .map(|p| (p.label(), p.title(), p.counts[index], colors[index]))
                    .collect()
            };
            let high = bars.iter().map(|b| b.2).max().unwrap_or(0);
            if high == 0 {
                return charts(
                    plot.justify_center()
                        .child(Empty::new().header(EmptyHeader::new().title(
                            EmptyTitle::new().child(match mode {
                                Mode::Created => "所选日期没有新增卡密",
                                Mode::Activated => "所选日期没有激活卡密",
                                _ => "所选日期没有新增或激活卡密",
                            }),
                        )))
                        .into_any_element(),
                );
            }
            let count = high.min(4) + 1;
            let bars = BarChart::new(bars)
                .id("license-bars")
                .accessibility_label(match mode {
                    Mode::Created => "新增卡密柱形图",
                    Mode::Activated => "激活卡密柱形图",
                    _ => "单日新增和激活对比",
                })
                .name(if mode == Mode::Compare {
                    "卡密"
                } else {
                    labels[index]
                })
                .band(|b| b.0.clone())
                .value(|b| b.2 as f64)
                .fill(|b, _, _, _| b.3)
                .tooltip_title(|b| b.1.clone())
                .tooltip_value(|b, _| format!("{} 张", b.2).into())
                .value_axis(true)
                .value_tick_count(count as usize)
                .band_tick_count(ticks)
                .appear(false);
            plot.child(bars)
        };
        charts(chart.into_any_element())
    }
}

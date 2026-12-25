use super::*;
use gpui_kit::component::{
    ActiveTheme, Icon,
    calendar::Date as CalendarDate,
    chart::{AreaChart, BarChart},
    date_picker::{DatePicker, DatePickerEvent, DatePickerState, DateRangePreset},
    description_list::DescriptionList,
    pagination::Pagination,
    plot::shape::BarAlignment,
    tab::{Tab, TabBar},
};
use jiff::{Timestamp, civil::Date, tz::TimeZone};
use std::collections::HashSet;

const STATUSES: [&str; 5] = ["unused", "active", "expired", "frozen", "banned"];
const PAGE_SIZE: usize = 7;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Range {
    start: i64,
    end: i64,
    offset: i64,
}

fn date(day: i64) -> Option<Date> {
    let stamp = Timestamp::from_second(day.checked_mul(86400)?).ok()?;
    Some(TimeZone::UTC.to_datetime(stamp).date())
}

fn day_number(date: Date) -> Option<i64> {
    Some(
        TimeZone::UTC
            .to_timestamp(date.at(0, 0, 0, 0))
            .ok()?
            .as_second()
            .div_euclid(86400),
    )
}

impl Range {
    pub(crate) fn ending(end: i64, days: i64, offset: i64) -> Self {
        Self {
            start: end - days + 1,
            end,
            offset,
        }
    }

    fn from_result(data: &Value) -> Option<Self> {
        Some(Self {
            start: data["start_day"].as_i64()?,
            end: data["end_day"].as_i64()?,
            offset: data["offset"].as_i64()?,
        })
    }

    fn allowed(self, today: i64) -> bool {
        (0..=today).contains(&self.start)
            && (self.start..=today).contains(&self.end)
            && self.end - self.start < 366
            && (-840..=840).contains(&self.offset)
            && date(self.end).is_some()
    }

    fn input(self) -> Value {
        json!({"start_day":self.start,"end_day":self.end,"offset":self.offset})
    }

    fn calendar(self) -> CalendarDate {
        CalendarDate::Range(date(self.start), date(self.end))
    }
}

#[derive(Default, Clone, Copy, PartialEq, Eq)]
enum Mode {
    #[default]
    Compare,
    Created,
    Activated,
    Table,
}

#[derive(Default)]
pub(crate) struct Overview {
    pub(super) range: Option<Range>,
    pub(super) public_key: Option<String>,
    picker: Option<Entity<DatePickerState>>,
    mode: Mode,
    table_page: usize,
}

pub(super) fn signing_key(result: &Value) -> Result<&str, String> {
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    result["public_key"]
        .as_str()
        .filter(|pin| pin.len() == 44 && STANDARD.decode(pin).is_ok_and(|key| key.len() == 32))
        .ok_or_else(|| "签名公钥格式无效，请核对服务器".to_owned())
}

// 仅使用已核对的公开字段，不能从管理连接推导授权地址。
fn sdk_parameters(
    address: &str,
    id: &str,
    key: &str,
    lua: bool,
    management_port: Option<u16>,
) -> Result<String, &'static str> {
    if id.len() != 36 || uuid::Uuid::try_parse(id).is_err() {
        return Err("软件 ID 无效，请刷新软件");
    }
    let url = address.trim().strip_suffix('/').unwrap_or(address.trim());
    let invalid = "请填写 HTTPS 授权域名或 http://127.0.0.1:本机授权端口";
    let (scheme, origin) = url.split_once("://").ok_or(invalid)?;
    let (host, port) = match origin.split_once(':') {
        Some((host, digits)) => {
            let port = digits
                .parse::<u16>()
                .ok()
                .filter(|&p| p != 0 && digits.bytes().all(|b| b.is_ascii_digit()))
                .ok_or("授权端口应为 1 到 65535 之间的数字")?;
            (host, port)
        }
        None if scheme == "https" => (origin, 443),
        None => return Err(invalid),
    };
    let tls = match scheme {
        "http" if host == "127.0.0.1" => {
            if management_port == Some(port) {
                return Err("请填写授权端口，不能使用当前管理端口");
            }
            ""
        }
        "https"
            if host.contains('.')
                && host.len() <= 253
                && host
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-'))
                && !host.ends_with('.')
                && rustls::pki_types::DnsName::try_from(host).is_ok() =>
        {
            "\n    connect = assert(connect_tls),"
        }
        _ => return Err(invalid),
    };
    if lua {
        Ok(format!(
            "local sdk = require('sdk.traaauth')\nlocal client = sdk.new('{id}', {{\n    host = '{host}', port = {port},\n    public_key = '{key}',{tls}\n    on_stop = assert(on_stop),\n}})"
        ))
    } else {
        Ok(format!(
            "export TRAAUTH_URL='{url}'\nexport TRAAUTH_APP_ID='{id}'\nexport TRAAUTH_PUBLIC_KEY='{key}'"
        ))
    }
}

impl Studio {
    pub(super) fn sdk_panel(&self, key: &str, cx: &mut Context<Self>) -> AnyElement {
        let mut actions = Toolbar::new("copy-sdk").small().flex_wrap();
        for (lua, label) in [(false, "复制 C11 参数"), (true, "复制 Lua 参数")] {
            actions = actions.child(Button::new(label).label(label).on_click(
                cx.listener(move |s, _, _, cx| {
                    let Some(pin) = &s.overview.public_key else { return };
                    let management_port = s.current.as_ref().and_then(|c| c.api.local_management_port());
                    match sdk_parameters(&s.get("auth_url", cx), &literal(&s.app["id"]), pin, lua, management_port) {
                        Ok(text) => {
                            cx.write_to_clipboard(ClipboardItem::new_string(text));
                            s.message = if lua { "已复制 Lua 接入代码，请提供 on_stop，公网还需 connect_tls 校验证书和主机名" } else { "已复制 C11 示例使用的 Bash 环境变量" }.into();
                        }
                        Err(message) => s.message = message.into(),
                    }
                    cx.notify();
                }),
            ));
        }
        GroupBox::new().title("终端接入")
            .child(v_form().small()
                .child(field().label("签名公钥").child(Label::new(key.to_owned()).selectable(true)))
                .child(field().label("授权地址").description(
                    "填写 HTTPS 授权地址，可指定端口。本机或 SSH 转发示例 http://127.0.0.1:8081"
                ).child(Input::new(&self.inputs["auth_url"]).aria_label("授权地址").small().cleanable(true))))
            .child(actions)
            .into_any_element()
    }
}

pub(super) fn valid_page(data: &Value, input: &Value) -> bool {
    let Some(today) = data["today"]
        .as_i64()
        .filter(|day| *day >= 6 && date(*day).is_some())
    else {
        return false;
    };
    let Some(range) = Range::from_result(data) else {
        return false;
    };
    let offset = match input.get("offset") {
        None => 0,
        Some(value) => match value.as_i64() {
            Some(offset) => offset,
            None => return false,
        },
    };
    if !range.allowed(today) || range.offset != offset {
        return false;
    }
    if input.get("start_day").is_none() && input.get("end_day").is_none() {
        if range != Range::ending(today, 7, offset) {
            return false;
        }
    } else if range.start != input["start_day"] || range.end != input["end_day"] {
        return false;
    }
    let days = (range.end - range.start + 1) as usize;
    data["sessions"].is_u64()
        && data["activated_count"].is_u64()
        && STATUSES.iter().all(|k| data["status"][*k].is_u64())
        && ["created", "activated"].iter().all(|k| {
            data[*k]
                .as_array()
                .is_some_and(|v| v.len() == days && v.iter().all(Value::is_u64))
        })
}

fn merge(result: &mut Value, next: &Value) -> Result<(), String> {
    fn add(total: &mut Value, number: &Value) -> Result<(), String> {
        *total = json!(
            total
                .as_u64()
                .and_then(|n| n.checked_add(number.as_u64()?))
                .ok_or("统计字段无效")?
        );
        Ok(())
    }
    if Range::from_result(result) != Range::from_result(next) {
        return Err("统计日期变化，请刷新概览".into());
    }
    for field in ["activated_count", "sessions"] {
        add(&mut result[field], &next[field])?;
    }
    for field in STATUSES {
        add(&mut result["status"][field], &next["status"][field])?;
    }
    for key in ["created", "activated"] {
        for (i, total) in result[key]
            .as_array_mut()
            .ok_or("缺少趋势数据")?
            .iter_mut()
            .enumerate()
        {
            add(total, &next[key][i])?;
        }
    }
    result["after"] = next["after"].clone();
    Ok(())
}

impl Studio {
    pub(crate) fn fetch_overview(
        &mut self,
        range: Option<Range>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(conn) = self.current.clone() else {
            return;
        };
        let mut request = json!({"id":self.app["id"], "revision":self.app["revision"], "action":"overview",
            "input": range.map_or_else(||json!({}),Range::input)});
        self.confirm = None;
        self.run_named(
            "正在汇总软件概览",
            w,
            cx,
            move || {
                let mut result = conn.api.call("invoke", request.clone())?;
                linked::check_result("software", &result, &request)?;
                // 首页确定统计边界，后续批次跨过午夜也使用相同的日期。
                let range = Range::from_result(&result).ok_or("概览缺少日期范围")?;
                request["input"] = range.input();
                let mut seen = HashSet::new();
                while let Some(after) = result["after"].as_str() {
                    if !seen.insert(after.to_owned()) {
                        return Err("概览分页位置重复，请刷新".into());
                    }
                    request["input"]["after"] = json!(after);
                    let next = conn.api.call("invoke", request.clone())?;
                    linked::check_result("software", &next, &request)?;
                    merge(&mut result, &next)?;
                }
                Ok((result, range))
            },
            |s, (result, range), w, cx| {
                s.set_overview(result, range, w, cx);
                s.load_visible(w, cx);
            },
        )
    }

    fn set_overview(
        &mut self,
        result: Value,
        range: Range,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.overview.range = Some(range);
        self.overview.table_page = 1;
        let picker = self.overview.picker.get_or_insert_with(|| {
            let picker = cx.new(|cx| DatePickerState::range(w, cx).date_format("%Y-%m-%d"));
            cx.subscribe_in(&picker, w, |s, picker, event: &DatePickerEvent, w, cx| {
                let DatePickerEvent::Change(value) = event;
                let Some(previous) = s.overview.range else {
                    return;
                };
                // 收到完整响应再显示新日期，查询失败时旧图与日期仍相符。
                picker.update(cx, |p, cx| p.set_date(previous.calendar(), w, cx));
                if let CalendarDate::Range(Some(start), Some(end)) = value.date()
                    && let (Some(start), Some(end)) = (day_number(start), day_number(end))
                {
                    let range = Range {
                        start,
                        end,
                        ..previous
                    };
                    let Some(today) = s
                        .records
                        .get("software")
                        .and_then(|r| r.result["today"].as_i64())
                    else {
                        return;
                    };
                    if !range.allowed(today) {
                        s.message = "请选择截至今天、最多 366 天的日期范围".into();
                        cx.notify();
                    } else if range != previous {
                        s.fetch_overview(Some(range), w, cx)
                    }
                }
            })
            .detach();
            picker
        });
        picker.update(cx, |p, cx| p.set_date(range.calendar(), w, cx));
        self.records
            .entry("software".to_string())
            .or_default()
            .result = result;
    }
}

#[derive(Clone)]
struct PointData {
    date: Date,
    end: Date,
    counts: [u64; 2],
}

impl PointData {
    fn label(&self) -> String {
        format!("{:02}/{:02}", self.date.month(), self.date.day())
    }
    fn title(&self) -> SharedString {
        if self.date == self.end {
            self.date.to_string().into()
        } else {
            format!("{} 至 {}", self.date, self.end).into()
        }
    }
}

fn points(data: &Value) -> Vec<PointData> {
    let Some(start) = data["start_day"].as_i64() else {
        return Vec::new();
    };
    data["created"]
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
        .filter_map(|(i, created)| {
            let date = date(start + i as i64)?;
            Some(PointData {
                date,
                end: date,
                counts: [created.as_u64()?, data["activated"][i].as_u64()?],
            })
        })
        .collect()
}

fn grouped(days: &[PointData]) -> Vec<PointData> {
    let width = if days.len() > 62 { 7 } else { 1 };
    days.chunks(width)
        .map(|chunk| {
            let mut point = chunk[0].clone();
            for day in &chunk[1..] {
                point.end = day.date;
                for i in 0..2 {
                    point.counts[i] += day.counts[i];
                }
            }
            point
        })
        .collect()
}

fn csv_rows(data: &Value) -> Vec<[String; 4]> {
    let offset = data["offset"].to_string();
    points(data)
        .into_iter()
        .map(|p| {
            [
                p.date.to_string(),
                p.counts[0].to_string(),
                p.counts[1].to_string(),
                offset.clone(),
            ]
        })
        .collect()
}

fn presets(today: i64) -> Vec<DateRangePreset> {
    let Some(end) = date(today) else {
        return Vec::new();
    };
    let first = today - i64::from(end.day()) + 1;
    let previous = date(first - 1).map_or(first - 1, |d| first - i64::from(d.day()));
    [
        ("今天", today, today),
        ("昨天", today - 1, today - 1),
        ("近 7 天", today - 6, today),
        ("近 30 天", today - 29, today),
        ("本月", first, today),
        ("上月", previous, first - 1),
        ("近 90 天", today - 89, today),
    ]
    .into_iter()
    .filter_map(|(title, start, end)| Some(DateRangePreset::range(title, date(start)?, date(end)?)))
    .collect()
}

pub(super) fn chart_pair(row: &Value) -> Option<(&Value, &Value)> {
    let [trend, status] = row["blocks"].as_array()?.as_slice() else {
        return None;
    };
    (row["kind"] == "row" && trend["kind"] == "trend" && status["kind"] == "distribution")
        .then_some((trend, status))
}

fn total_cards(data: &Value) -> u64 {
    STATUSES
        .iter()
        .filter_map(|key| data["status"][*key].as_u64())
        .sum()
}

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
    pub(super) fn chart_row(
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

    pub(super) fn statistics(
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

#[cfg(test)]
mod tests {
    use super::{
        Range, csv_rows, grouped, merge, points, sdk_parameters, signing_key, valid_page, write_csv,
    };
    use serde_json::{Value, json};

    #[test]
    fn sdk_settings_keep_custom_ports() {
        let id = uuid::Uuid::nil().to_string();
        for (url, port, tls) in [
            ("http://127.0.0.1:18081", 18081, false),
            ("https://api.example.com:8443", 8443, true),
        ] {
            let lua = sdk_parameters(url, &id, "test", true, Some(18080)).expect("授权地址");
            assert!(lua.contains(&format!("port = {port},")));
            assert_eq!(lua.contains("connect = assert(connect_tls)"), tls);
            let c = sdk_parameters(url, &id, "test", false, Some(18080)).expect("授权地址");
            assert!(c.contains(&format!("TRAAUTH_URL='{url}'")));
        }
        let local = "http://127.0.0.1:18081";
        assert!(sdk_parameters(local, &id, "test", false, Some(18081)).is_err());
    }

    #[test]
    fn sdk_settings_exclude_management_fields_and_require_tls_for_domains() {
        use base64::{Engine as _, engine::general_purpose::STANDARD};
        let reply = json!({"public_key":STANDARD.encode([0; 32]), "token":"not-in-output"});
        let key = signing_key(&reply).expect("public key");
        assert!(signing_key(&json!({"public_key":"bad"})).is_err());
        let id = uuid::Uuid::nil().to_string();
        let c =
            sdk_parameters("http://127.0.0.1:8081", &id, key, false, Some(18080)).expect("tunnel");
        assert_eq!(c.lines().count(), 3);
        assert!(c.contains(&id) && c.contains(key) && !c.contains("not-in-output"));
        let lua =
            sdk_parameters("https://api.example.com/", &id, key, true, Some(18080)).expect("TLS");
        assert!(lua.contains("port = 443") && lua.contains("connect = assert(connect_tls)"));
        assert!(
            !sdk_parameters("http://127.0.0.1:8081", &id, key, true, Some(18080))
                .expect("local")
                .contains("connect_tls")
        );
        for value in [
            "",
            "http://127.0.0.1:18080",
            "http://127.0.0.1:0",
            "http://api.example.com:8081",
            "https://api.example.com:65536",
            "https://api.example.com:",
            "https://api.example.com:+443",
            "https://api.example.com:443/api/manage",
            "https://user@api.example.com",
            "https://api.example.com/api/manage",
            "https://api.example.com?token=abc",
            "https://api.example.com'",
        ] {
            assert!(sdk_parameters(value, &id, key, false, Some(18080)).is_err());
        }
    }

    fn page(days: usize) -> Value {
        let mut data = Range::ending(20811, days as i64, 480).input();
        data["today"] = json!(20811);
        data["created"] = json!(vec![1; days]);
        data["activated"] = json!(vec![0; days]);
        data["activated_count"] = json!(0);
        data["sessions"] = json!(0);
        data["status"] = json!({"active":0,"unused":days,"banned":0,"expired":0,"frozen":0});
        data
    }

    #[test]
    fn default_period_requires_explicit_response_dates() {
        let mut data = page(7);
        data["offset"] = json!(0);
        assert!(valid_page(&data, &json!({})));
        for name in ["start_day", "end_day", "offset"] {
            let mut incomplete = data.clone();
            incomplete
                .as_object_mut()
                .expect("概览响应对象")
                .remove(name);
            assert!(!valid_page(&incomplete, &json!({})));
        }
    }

    #[test]
    fn a_page_must_match_the_requested_interval() {
        let mut first = page(30);
        let input = Range::ending(20811, 30, 480).input();
        assert!(valid_page(&first, &input));
        let mut next = page(30);
        next["today"] = json!(20812);
        assert!(valid_page(&next, &input));
        merge(&mut first, &next).expect("相同范围合并");
        assert_eq!(first["created"][29], 2);
        assert_eq!(first["status"]["unused"], 60);
        next["offset"] = json!(0);
        assert!(!valid_page(&next, &input));
        assert!(merge(&mut first, &next).is_err());
        assert!(!valid_page(
            &page(367),
            &Range::ending(20811, 367, 480).input()
        ));
        next["offset"] = json!(480);
        next["activated"][29] = json!(-1);
        assert!(!valid_page(&next, &input));
    }

    #[test]
    fn weekly_buckets_keep_the_tail_and_csv_keeps_every_day() {
        let data = page(366);
        let days = points(&data);
        let buckets = grouped(&days);
        assert_eq!(buckets.len(), 53);
        assert_eq!(buckets[52].counts, [2, 0]);
        assert_eq!(buckets[52].end, days[365].date);
        assert_eq!(buckets.iter().map(|b| b.counts[0]).sum::<u64>(), 366);
        let rows = csv_rows(&data);
        let dir = tempfile::tempdir().expect("临时导出");
        let path = dir.path().join("overview.csv");
        let header = ["date", "created", "activated", "utc_offset_minutes"];
        assert_eq!(write_csv(&path, header, &rows).expect("导出"), 366);
        assert!(write_csv(&path, header, &[]).is_err());
        let mut reader = csv::Reader::from_path(path).expect("打开导出");
        assert_eq!(
            reader.headers().expect("表头"),
            &csv::StringRecord::from(header.to_vec())
        );
        let records = reader
            .records()
            .collect::<Result<Vec<_>, _>>()
            .expect("读取导出");
        assert_eq!(records.len(), 366);
        assert_eq!(&records[0][0], "2025-12-24");
        assert_eq!(&records[365][0], "2026-12-24");
        assert_eq!(&records[365][3], "480");
    }
}

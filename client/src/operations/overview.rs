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
use jiff::civil::Date;
use std::collections::HashSet;
mod charts;
mod statistics;
pub(crate) use statistics::Range;
pub(super) use statistics::valid_page;
use statistics::{STATUSES, date, day_number, merge};
const PAGE_SIZE: usize = 7;

impl Range {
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

impl Studio {
    pub(crate) fn fetch_overview(
        &mut self,
        range: Option<Range>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(conn) = self.source.connection().cloned() else {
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

#[cfg(test)]
mod tests {
    use super::{Range, csv_rows, grouped, merge, points, valid_page, write_csv};
    use serde_json::{Value, json};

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

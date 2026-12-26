use jiff::{Timestamp, civil::Date, tz::TimeZone};
use serde_json::{Value, json};

pub(super) const STATUSES: [&str; 5] = ["unused", "active", "expired", "frozen", "banned"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Range {
    pub(super) start: i64,
    pub(super) end: i64,
    pub(super) offset: i64,
}

pub(super) fn date(day: i64) -> Option<Date> {
    let stamp = Timestamp::from_second(day.checked_mul(86400)?).ok()?;
    Some(TimeZone::UTC.to_datetime(stamp).date())
}

pub(super) fn day_number(date: Date) -> Option<i64> {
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

    pub(super) fn from_result(data: &Value) -> Option<Self> {
        Some(Self {
            start: data["start_day"].as_i64()?,
            end: data["end_day"].as_i64()?,
            offset: data["offset"].as_i64()?,
        })
    }

    pub(super) fn allowed(self, today: i64) -> bool {
        (0..=today).contains(&self.start)
            && (self.start..=today).contains(&self.end)
            && self.end - self.start < 366
            && (-840..=840).contains(&self.offset)
            && date(self.end).is_some()
    }

    pub(super) fn input(self) -> Value {
        json!({"start_day":self.start,"end_day":self.end,"offset":self.offset})
    }
}

pub(in crate::operations) fn valid_page(data: &Value, input: &Value) -> bool {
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

pub(super) fn merge(result: &mut Value, next: &Value) -> Result<(), String> {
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

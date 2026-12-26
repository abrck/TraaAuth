use super::*;

#[derive(Default)]
pub(crate) struct Records {
    pub(crate) result: Value,
    previous: Vec<Option<Value>>,
    cursor: Option<Value>,
}

impl Records {
    fn commit(&mut self, after: Option<Value>, result: Value, reset: bool) {
        if reset {
            self.previous.clear();
        } else if self.cursor != after {
            if self.previous.last() == Some(&after) {
                self.previous.pop();
            } else {
                self.previous.push(self.cursor.take());
            }
        }
        self.cursor = after;
        self.result = result;
    }

    pub(super) fn cursor(&self) -> Option<Value> {
        self.cursor.clone()
    }

    pub(super) fn previous(&self) -> Option<Option<Value>> {
        self.previous.last().cloned()
    }

    pub(super) fn number(&self) -> usize {
        self.previous.len() + 1
    }

    pub(super) fn paginated(&self) -> bool {
        !self.previous.is_empty() || !self.result["after"].is_null()
    }
}

impl Studio {
    pub fn query(
        &mut self,
        kind: &str,
        after: Option<Value>,
        reset: bool,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if kind == "software" {
            self.fetch_overview(self.overview.range, w, cx);
            return;
        }
        let Some(conn) = self.source.connection().cloned() else {
            return;
        };
        self.confirm = None;
        let mut input = json!({});
        let link = self.related.get(kind).map(|(id, _)| id.clone());
        let (op, action, loading) = match kind {
            "licenses" => {
                input["search"] = json!(self.get("search", cx));
                input["status"] = json!(self.cards.status_filter);
                let duration = self.get("duration", cx);
                if !duration.trim().is_empty() {
                    let Ok(hours) = duration.trim().parse::<u64>() else {
                        self.message = "有效时长请填写非负整数".into();
                        cx.notify();
                        return;
                    };
                    input["duration"] = json!(hours);
                }
                if let Some(start) = self
                    .cards
                    .created_since
                    .as_ref()
                    .and_then(|picker| picker.read(cx).date_time().start())
                {
                    let Ok(stamp) = jiff::tz::TimeZone::UTC.to_timestamp(start) else {
                        self.message = "创建时间超出范围".into();
                        cx.notify();
                        return;
                    };
                    if stamp.as_second() < 0 {
                        self.message = "创建时间不能早于 1970-01-01 UTC".into();
                        cx.notify();
                        return;
                    }
                    input["since"] = json!(stamp.as_second());
                }
                ("invoke", "licenses", "正在查询卡密")
            }
            "sessions" | "audit" => {
                input["mode"] = json!(kind);
                (
                    "invoke",
                    "activity",
                    if kind == "sessions" {
                        "正在加载会话"
                    } else {
                        "正在加载审计记录"
                    },
                )
            }
            "devices" => ("invoke", "devices", "正在加载设备"),
            "data" => {
                input["prefix"] = json!(self.data_prefix);
                ("data_list", "", "正在加载业务数据")
            }
            "diagnostics" => ("diagnostics_list", "", "正在加载运行诊断"),
            "modules" => ("actions", "", "正在加载业务模块"),
            _ => return,
        };
        if let Some(id) = &link {
            input["license"] = json!(id);
        }
        if let Some(cursor) = &after {
            input["after"] = cursor.clone()
        }
        let params = json!({"id":self.app["id"],"revision":self.app["revision"],"action":action,"input":input});
        let page = kind.to_string();
        let check_page = page.clone();
        self.run_named(
            loading,
            w,
            cx,
            move || {
                let result = conn.api.call(op, params.clone())?;
                linked::check_result(&check_page, &result, &params)?;
                Ok(result)
            },
            move |s, result, w, cx| {
                if reset && page == "licenses" {
                    s.cards.selected.clear();
                }
                s.records
                    .entry(page)
                    .or_default()
                    .commit(after, result, reset);
                s.load_visible(w, cx);
            },
        )
    }
}

#[cfg(test)]
mod tests {
    use super::Records;
    use serde_json::json;

    #[test]
    fn refresh_and_back_keep_the_original_cursor() {
        let mut page = Records::default();
        page.commit(None, json!({"after":"next"}), true);
        page.commit(Some(json!("next")), json!({}), false);
        page.commit(page.cursor(), json!({}), false);
        assert_eq!(page.number(), 2);
        assert_eq!(page.previous(), Some(None));
        page.commit(None, json!({"after":"next"}), false);
        assert_eq!(page.number(), 1);
        page.commit(None, json!({}), true);
        assert!(!page.paginated());
    }
}

use super::*;

impl Studio {
    pub(in crate::operations) fn card_panel(
        &self,
        kind: &str,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let close = Button::new("close-card-panel")
            .small()
            .ghost()
            .label("关闭")
            .on_click(cx.listener(|s, _, _, cx| {
                s.cards.panel = None;
                s.confirm = None;
                s.cards.preview = None;
                s.cards.target = None;
                s.output.clear();
                cx.notify();
            }));
        let mut panel = GroupBox::new().id("card-parameters").fill().flex_shrink_0();
        match kind {
            "issue" => {
                let weak = cx.weak_entity();
                let selected = self.cards.charset;
                let charset = Button::new("issue-charset")
                    .small()
                    .label(CHARSETS[selected].1)
                    .icon(IconName::ChevronDown)
                    .accessibility_label("随机卡密字符集")
                    .dropdown_menu(move |mut menu, _, _| {
                        for (index, &(_, title)) in CHARSETS.iter().enumerate() {
                            let weak = weak.clone();
                            menu = menu.item(
                                PopupMenuItem::new(title)
                                    .checked(index == selected)
                                    .on_click(move |_, _, cx| {
                                        if let Some(view) = weak.upgrade() {
                                            view.update(cx, |s, cx| {
                                                s.cards.charset = index;
                                                cx.notify();
                                            });
                                        }
                                    }),
                            );
                        }
                        menu
                    });
                let entry = |id: &'static str, label: &'static str| {
                    field().label(label).child(
                        Input::new(&self.inputs[id])
                            .small()
                            .aria_label(label)
                            .disabled(self.busy()),
                    )
                };
                panel = panel
                    .child(
                        v_form()
                            .small()
                            .columns(4)
                            .child(entry("count", "发卡数量"))
                            .child(entry("issue_key", "指定卡密（可选）"))
                            .when(!self.cards.permanent, |form| {
                                form.child(entry("hours", "有效时长（小时）"))
                            })
                            .child(
                                field().label("有效期").child(
                                    Checkbox::new("issue-permanent")
                                        .small()
                                        .label("永久卡")
                                        .checked(self.cards.permanent)
                                        .disabled(self.busy())
                                        .on_change(cx.listener(|s, v: &bool, _, cx| {
                                            s.cards.permanent = *v;
                                            s.confirm = None;
                                            cx.notify()
                                        })),
                                ),
                            ),
                    )
                    .child(
                        v_form()
                            .small()
                            .columns(4)
                            .child(entry("issue_prefix", "随机前缀"))
                            .child(entry("issue_length", "含前缀总长度"))
                            .child(field().label("字符集").child(charset)),
                    )
                    .child(self.fields(&[
                        ("issue_devices", "设备上限"),
                        ("issue_sessions", "会话上限"),
                        ("issue_unbinds", "自助解绑次数"),
                        ("issue_note", "备注"),
                    ]))
                    .child(
                        h_flex()
                            .flex_wrap()
                            .child(self.actions(&[("issue_many", "生成")], cx))
                            .child(close)
                            .when(!self.cards.permanent, |v| {
                                v.child(Label::new("首次成功登录开始计时"))
                            })
                            .when(!self.cards.generated.is_empty() && !self.busy(), |v| {
                                v.child(Label::new(format!(
                                    "上次确认生成 {} 张",
                                    self.cards.generated.len()
                                )))
                                .child(
                                    Button::new("copy-issued")
                                        .small()
                                        .label("复制新卡密")
                                        .on_click(cx.listener(|s, _, _, cx| {
                                            let text = s
                                                .cards
                                                .generated
                                                .iter()
                                                .map(|(_, key)| key.as_str())
                                                .collect::<Vec<_>>()
                                                .join("\n");
                                            cx.write_to_clipboard(ClipboardItem::new_string(text));
                                        })),
                                )
                                .child(
                                    Button::new("export-issued")
                                        .small()
                                        .label("导出新卡密")
                                        .on_click(cx.listener(|s, _, w, cx| {
                                            s.export(s.cards.generated.clone(), w, cx);
                                        })),
                                )
                            }),
                    );
            }
            "import" => {
                let mut file = Toolbar::new("import-source").small().flex_wrap().content(
                    Button::new("pick-card-file")
                        .small()
                        .label("选择文件")
                        .disabled(self.busy())
                        .on_click(cx.listener(|s, _, w, cx| s.choose_card_file(w, cx))),
                );
                if let Some(path) = &self.cards.file {
                    file = file
                        .content(
                            Label::new(
                                path.file_name()
                                    .unwrap_or_default()
                                    .to_string_lossy()
                                    .into_owned(),
                            )
                            .truncate(),
                        )
                        .child(
                            Button::new("clear-card-file")
                                .small()
                                .ghost()
                                .label("移除文件")
                                .on_click(cx.listener(|s, _, _, cx| {
                                    s.cards.file = None;
                                    s.cards.preview = None;
                                    s.confirm = None;
                                    s.output.clear();
                                    cx.notify();
                                })),
                        );
                } else {
                    file = file.content(Label::new("TXT、CSV 或 JSON")).content(
                        h_flex()
                            .flex_1()
                            .child(self.fields(&[("import_args", "或粘贴 JSON")])),
                    );
                }
                panel =
                    panel
                        .child(file)
                        .child(Label::new(
                            "文件参数优先，重复项保留首条，不覆盖已有卡密。导入不恢复设备、历史和冻结封禁状态，迁移服务器请用备份。",
                        ))
                        .child(
                            Toolbar::new("import-policy")
                                .small()
                                .flex_wrap()
                                .when(!self.cards.import_permanent, |v| {
                                    v.content(h_flex().flex_1().child(
                                        self.fields(&[("import_hours", "默认时长（小时）")]),
                                    ))
                                })
                                .child(
                                    Checkbox::new("import-permanent")
                                        .small()
                                        .label("默认永久")
                                        .checked(self.cards.import_permanent)
                                        .on_change(cx.listener(|s, v: &bool, _, cx| {
                                            s.cards.import_permanent = *v;
                                            s.cards.preview = None;
                                            cx.notify();
                                        })),
                                )
                                .child(
                                    Checkbox::new("expired")
                                        .small()
                                        .label("包含已过期卡密")
                                        .checked(self.cards.include_expired)
                                        .on_change(cx.listener(|s, v: &bool, _, cx| {
                                            s.cards.include_expired = *v;
                                            s.cards.preview = None;
                                            cx.notify();
                                        })),
                                )
                                .child(
                                    Checkbox::new("infer")
                                        .small()
                                        .label("推算激活时间")
                                        .checked(self.cards.infer)
                                        .on_change(cx.listener(|s, v: &bool, _, cx| {
                                            s.cards.infer = *v;
                                            s.cards.preview = None;
                                            cx.notify();
                                        })),
                                ),
                        )
                        .child(self.fields(&[
                            ("import_devices", "设备上限"),
                            ("import_sessions", "会话上限"),
                            ("import_unbinds", "自助解绑次数"),
                            ("import_note", "备注"),
                        ]))
                        .child(
                            h_flex()
                                .flex_wrap()
                                .child(self.actions(&[("import_preview", "预览导入")], cx))
                                .when_some(self.cards.preview.as_ref(), |v, p| {
                                    v.child(Label::new(format!(
                                        "可导入 {} 张，跳过 {} 张",
                                        p.count, p.skipped
                                    )))
                                    .when(p.count > 0, |v| {
                                        v.child(self.actions(&[("import_cards", "导入卡密")], cx))
                                    })
                                })
                                .child(close),
                        );
            }
            "renew" => {
                let count = if self.cards.target.is_some() {
                    1
                } else {
                    self.cards.selected.len()
                };
                let title = self.cards.target.as_ref().map_or_else(
                    || format!("已选 {count} 张"),
                    |(_, key)| format!("编辑 {}", card_value(&json!({"key":key}), "/key")),
                );
                let mut controls = h_flex().flex_wrap().child(Label::new(title));
                for (index, &(id, verb)) in ADJUSTMENTS.iter().enumerate() {
                    controls = controls.child(
                        Button::new(id)
                            .small()
                            .label(verb)
                            .selected(index == self.cards.adjust)
                            .on_click(cx.listener(move |s, _, _, cx| {
                                s.cards.adjust = index;
                                s.output.clear();
                                s.confirm = None;
                                cx.notify();
                            })),
                    );
                }
                if ADJUSTMENTS[self.cards.adjust].0 != "keep" {
                    controls = controls.child(
                        h_flex()
                            .flex_1()
                            .child(self.fields(&[("edit_hours", "调整时长（小时）")])),
                    );
                }
                panel = panel
                    .child(controls)
                    .child(Label::new("以下字段留空则保留原值。"))
                    .child(
                        h_flex()
                            .child(h_flex().flex_1().child(self.fields(&[
                                ("edit_devices", "设备上限"),
                                ("edit_sessions", "会话上限"),
                                ("edit_unbinds", "自助解绑次数"),
                            ])))
                            .when(!self.cards.clear_note, |v| {
                                v.child(
                                    h_flex()
                                        .flex_1()
                                        .child(self.fields(&[("edit_note", "备注")])),
                                )
                            })
                            .child(
                                Checkbox::new("clear-note")
                                    .small()
                                    .label("清空备注")
                                    .checked(self.cards.clear_note)
                                    .on_change(cx.listener(|s, v: &bool, _, cx| {
                                        s.cards.clear_note = *v;
                                        cx.notify();
                                    })),
                            ),
                    )
                    .child(
                        h_flex()
                            .flex_wrap()
                            .child(self.actions(
                                &[
                                    (
                                        "preview_license",
                                        if count > 1 {
                                            "预览首张"
                                        } else {
                                            "预览变更"
                                        },
                                    ),
                                    ("edit_license", "提交变更"),
                                ],
                                cx,
                            ))
                            .child(close),
                    );
            }
            _ => {}
        }
        v_flex()
            .min_h_0()
            .w_full()
            .id("card-panel-scroll")
            .overflow_y_scroll()
            .child(panel)
            .into_any_element()
    }
}

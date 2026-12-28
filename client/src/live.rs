use super::{History, remote};
use crate::workspace::{Connection, Workspace};
#[expect(unused_imports, reason = "隐藏窗口测试使用这两个 trait 方法")]
use gpui_kit::{AppContext as _, Focusable as _};

#[test]
fn history_is_scoped() {
    let mut list = History::default();
    for url in ["one", "two", "one"] {
        list.remember_server(url);
    }
    assert_eq!(list.servers, ["one", "two"]);
    list.server_notes.insert("one".into(), "机房".into());
    assert_eq!(list.server_label("one"), "机房 · one");
    assert_eq!(list.server_label("two"), "two");
}

#[test]
fn server_argument_ignores_missing_or_empty_address() {
    fn parse(items: &[&str]) -> Option<String> {
        crate::server_argument(items.iter().map(|item| (*item).to_owned()))
    }
    assert_eq!(
        parse(&["--server", "http://127.0.0.1:8080"]),
        Some("http://127.0.0.1:8080".into())
    );
    assert_eq!(parse(&["--server", "  "]), None);
    assert_eq!(parse(&["--server"]), None);
    assert_eq!(parse(&[]), None);
    assert_eq!(parse(&["--server", "--other"]), Some("--other".into()));
    assert_eq!(parse(&["http://127.0.0.1:8080"]), None);
    assert_eq!(parse(&["--other", "--server", "https://example.org"]), None);
}

#[test]
fn history_store_overwrites_only_known_preferences() -> Result<(), String> {
    let dir = tempfile::tempdir_in(".").map_err(|e| e.to_string())?;
    let mut list = History::default();
    list.remember_server("https://example.org");
    list.server_notes
        .insert("https://example.org".into(), "机房".into());
    list.dark = Some(true);
    list.store(dir.path().to_path_buf())?;
    let text = std::fs::read_to_string(dir.path().join("start.json")).map_err(|e| e.to_string())?;
    assert!(!text.contains("token"));
    let saved: History = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    assert_eq!(saved.servers, ["https://example.org"]);
    assert_eq!(saved.server_notes["https://example.org"], "机房");
    assert_eq!(saved.dark, Some(true));
    let mut next = History::default();
    next.remember_server("https://other.example");
    next.store(dir.path().to_path_buf())?;
    let saved: History = serde_json::from_str(
        &std::fs::read_to_string(dir.path().join("start.json")).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    assert_eq!(saved.servers, ["https://other.example"]);
    assert!(saved.server_notes.is_empty());
    assert_eq!(saved.dark, None);
    Ok(())
}

#[test]
fn preference_writer_coalesces_to_latest_and_flushes_before_ack() {
    use std::sync::{Arc, Mutex, mpsc};
    let (tx, rx) = mpsc::channel();
    let writes = Arc::new(Mutex::new(Vec::<Vec<String>>::new()));
    let sink = writes.clone();
    let writer = std::thread::spawn(move || {
        crate::run_writer(rx, move |history| {
            sink.lock().expect("写入记录").push(history.servers.clone());
        });
    });
    let mut old = History::default();
    old.remember_server("https://old.example");
    let mut new = History::default();
    new.remember_server("https://new.example");
    tx.send(crate::SaveMessage::Snapshot(old)).expect("旧快照");
    tx.send(crate::SaveMessage::Snapshot(new)).expect("新快照");
    let (ack, done) = mpsc::channel();
    tx.send(crate::SaveMessage::Flush(ack)).expect("刷新");
    done.recv().expect("写入完成");
    let last = writes.lock().expect("写入记录").last().cloned();
    assert_eq!(last, Some(vec!["https://new.example".to_owned()]));
    drop(tx);
    writer.join().expect("写入线程");
}

#[test]
#[ignore = "临时空库的隐藏工作台核对"]
fn workbench() {
    use crate::{Shared, Studio, settings, size_hidden};
    use std::time::Duration;
    let (_api, url, app, other) = remote::verify_live();
    let peer_address = format!(
        "http://127.0.0.1:{}",
        std::env::var("TRAAUTH_PEER_PORT").expect("临时服务端口")
    );
    let peer_token = std::env::var("TRAAUTH_PEER_TOKEN").expect("第二个临时令牌");
    let peer = remote::Remote::new(&peer_address, &peer_token).expect("临时服务");
    assert!(peer.list_apps(None).expect("临时空库").is_empty());
    let peer_ws = Workspace::Workbench(Connection {
        url: peer_address.clone(),
        api: peer,
    });
    let old = peer_ws.read("ui/Login.json").expect("登录定义");
    let updated = old.replace("TraaAuth", "独立服务");
    assert_ne!(old, updated);
    peer_ws
        .save("ui/Login.json", &old, &updated)
        .expect("保存第二台的登录页");
    assert_eq!(
        remote::Remote::login(&peer_address).expect("新页面").brand,
        "独立服务"
    );
    assert_eq!(
        remote::Remote::login(&url).expect("原页面").brand,
        "TraaAuth"
    );
    let token = std::env::var("TRAAUTH_TEST_TOKEN").expect("临时令牌");
    let id_a = app["id"].as_str().expect("软件一").to_owned();
    let id_b = other["id"].as_str().expect("软件二").to_owned();
    gpui_kit::application()
        .with_assets(gpui_kit::assets::Assets)
        .run(move |cx| {
            gpui_kit::init(cx);
            let desk = Shared::default();
            crate::track_windows(&desk, cx);
            let local_desk = desk.clone();
            let local_task = gpui_kit::open_window(settings(cx), cx, move |w, cx| {
                size_hidden(w, cx);
                cx.new(|cx| Studio::new(local_desk, None, w, cx))
            });
            cx.spawn(async move |cx| {
                let (win, view) = local_task.await.expect("window");
                macro_rules! idle {
                    () => {{
                        for _ in 0..400 {
                            cx.background_executor()
                                .timer(Duration::from_millis(25))
                                .await;
                            if cx.update(|cx| view.read(cx).probe_idle()) {
                                break;
                            }
                        }
                        cx.update(|cx| assert!(view.read(cx).probe_idle(), "等待超时"));
                    }};
                }
                macro_rules! act {
                    (|$s:ident,$w:ident,$c:ident| $body:expr) => {{
                        cx.update(|cx| {
                            win.update(cx, |_, w, cx| {
                                view.update(cx, |$s, $c| {
                                    let $w = w;
                                    $body
                                })
                            })
                            .expect("hidden window");
                        });
                        idle!();
                    }};
                }
                macro_rules! draw {
                    () => {{
                        cx.update(|cx| {
                            win.update(cx, |_, w, cx| {
                                w.draw(cx).clear(cx);
                            })
                        })
                        .expect("绘制页面");
                    }};
                }
                idle!();
                cx.update(|cx| {
                    win.update(cx, |_, w, cx| {
                        view.update(cx, |s, cx| {
                            assert!(s.probe_address_focused(w, cx));
                            assert!(s.probe_token_empty_masked(cx));
                            assert_eq!(s.probe_pages(), 0);
                            s.probe_set_address("bad address", w, cx);
                            s.probe_load_login(w, cx);
                        })
                    })
                    .expect("hidden window");
                });
                idle!();
                cx.update(|cx| {
                    let s = view.read(cx);
                    assert!(!s.probe_message().is_empty(), "无效地址应提示");
                    assert!(!s.probe_login_page());
                });
                cx.update(|cx| {
                    win.update(cx, |_, w, cx| {
                        view.update(cx, |s, cx| {
                            s.probe_set_address(url.trim_start_matches("http://"), w, cx);
                            s.probe_load_login(w, cx);
                        })
                    })
                    .expect("hidden window");
                });
                idle!();
                cx.update(|cx| {
                    let s = view.read(cx);
                    assert!(s.probe_login_page(), "{}", s.probe_message());
                    assert_eq!(s.probe_login_brand(), "TraaAuth");
                    assert!(s.probe_message().is_empty());
                });
                draw!();
                cx.update(|cx| {
                    win.update(cx, |_, w, cx| {
                        view.update(cx, |s, cx| {
                            s.probe_set_token("invalid-test-value", w, cx);
                            s.probe_connect(w, cx);
                        })
                    })
                    .expect("hidden window");
                });
                idle!();
                cx.update(|cx| {
                    let s = view.read(cx);
                    assert!(s.probe_message().contains("401"), "{}", s.probe_message());
                    assert!(!s.probe_signed_in());
                    assert!(s.probe_login_page());
                });
                cx.update(|cx| {
                    win.update(cx, |_, w, cx| {
                        view.update(cx, |s, cx| {
                            s.probe_set_token(&token, w, cx);
                            s.probe_connect(w, cx);
                        })
                    })
                    .expect("hidden window");
                });
                idle!();
                cx.update(|cx| {
                    let s = view.read(cx);
                    assert!(s.probe_signed_in(), "{}", s.probe_message());
                    assert_eq!(s.probe_page(), "software");
                    assert_eq!(s.probe_pages(), 7);
                    assert_eq!(s.probe_brand(), "TraaAuth");
                    assert_eq!(s.probe_center_label(), "管理软件");
                    let software = s.catalog.page("software").expect("管理软件页面");
                    assert_eq!(software.icon.as_deref(), Some("layout-dashboard"));
                    assert_eq!(
                        software.description.as_deref(),
                        Some("选择软件进入工作台，或新建软件")
                    );
                    assert!(!s.probe_login_page());
                    assert!(s.probe_errors().is_empty(), "{:?}", s.probe_errors());
                    assert_eq!(s.probe_software_names().len(), 2);
                    assert!(s.probe_commands().contains(&"refresh".to_owned()));
                    assert_eq!(s.desk.borrow().windows[&url].0.window_id(), win.window_id());
                    assert_eq!(s.desk.borrow().history.servers, std::slice::from_ref(&url));
                });
                draw!();
                println!("登录页、错误令牌、正确令牌进入管理软件通过");
                for page in [
                    "server",
                    "logs",
                    "schema",
                    "resources",
                    "preferences",
                    "manual",
                    "software",
                ] {
                    act!(|s, w, c| s.probe_nav(page, w, c));
                    cx.update(|cx| {
                        let s = view.read(cx);
                        assert_eq!(s.probe_page(), page);
                        if page == "server" || page == "software" {
                            assert!(s.probe_errors().is_empty(), "{:?}", s.probe_errors());
                        }
                    });
                    draw!();
                }
                println!("主工作台页面全部可进入并绘制");
                // 进入软件 A 的概览
                act!(|s, w, c| s.probe_open_software(&id_a, w, c));
                cx.update(|cx| {
                    let s = view.read(cx);
                    assert_eq!(s.probe_page(), "overview", "{}", s.probe_message());
                    assert_eq!(s.probe_pages(), 11);
                    assert_eq!(s.probe_app_id(), id_a);
                    let overview = s.catalog.page("overview").expect("概览页面");
                    assert_eq!(overview.icon.as_deref(), Some("layout-dashboard"));
                    assert_eq!(
                        overview.description.as_deref(),
                        Some("软件运行概况与卡密趋势")
                    );
                    let licenses = s.catalog.page("licenses").expect("卡密页面");
                    assert_eq!(licenses.icon.as_deref(), Some("gallery-vertical-end"));
                    let dashboard = s.probe_dashboard().unwrap_or_else(|| {
                        panic!("概览数据: {:?} {}", s.probe_errors(), s.probe_message())
                    });
                    assert_eq!(dashboard["total"], 0);
                    assert_eq!(dashboard["items"].as_array().expect("按天数据").len(), 30);
                });
                draw!();
                println!("同一窗口进入软件 A，概览与 30 天趋势通过");
                for page in [
                    "sessions",
                    "devices",
                    "audit",
                    "settings",
                    "data",
                    "modules",
                    "diagnostics",
                    "resources",
                    "overview",
                ] {
                    act!(|s, w, c| s.probe_nav(page, w, c));
                    cx.update(|cx| {
                        let s = view.read(cx);
                        assert_eq!(s.probe_page(), page);
                        assert!(
                            s.probe_message().is_empty(),
                            "{page}: {}",
                            s.probe_message()
                        );
                    });
                    draw!();
                }
                println!("软件工作区页面全部可进入并绘制");
                // 终端接入：默认管理地址不能作为授权地址，换成本机其他端口后生成参数
                act!(|s, w, c| s.probe_nav("integration", w, c));
                cx.update(|cx| {
                    assert!(!view.read(cx).probe_code_ready());
                });
                draw!();
                act!(|s, w, c| s.probe_set_filter("address", "http://127.0.0.1:18081", w, c));
                cx.update(|cx| {
                    let s = view.read(cx);
                    assert!(s.probe_code_ready(), "{:?}", s.probe_errors());
                    let value = s.probe_slot_json("TRAAUTH_URL").expect("C11 参数");
                    assert!(
                        value["c11"]
                            .as_str()
                            .expect("C11")
                            .contains("TRAAUTH_APP_ID")
                    );
                });
                draw!();
                println!("终端接入公钥与接入参数通过");
                // 卡密：生成 21 张，分页、跨页勾选和分批封禁
                act!(|s, w, c| s.probe_nav("licenses", w, c));
                cx.update(|cx| {
                    let s = view.read(cx);
                    assert_eq!(s.probe_table("0").expect("卡密列表").0, 0);
                });
                // 取消表单对话框后可以再次打开且代次更新；无草稿时关闭请求直接放行。
                act!(|s, w, c| {
                    assert!(!s.probe_request_close(w, c));
                    s.probe_issue(1, w, c);
                    assert!(s.probe_dialog_open(), "生成对话框");
                    assert!(!s.probe_dialog_busy());
                    let id = s.probe_dialog_id().expect("对话框代次");
                    assert!(s.probe_cancel_dialog(w, c));
                    assert!(!s.probe_dialog_open(), "取消后关闭对话框");
                    assert!(s.probe_dialog_id().is_none());
                    s.probe_issue(1, w, c);
                    assert!(s.probe_dialog_open(), "取消后可再次打开对话框");
                    assert_ne!(s.probe_dialog_id().expect("新对话框代次"), id);
                    assert!(s.probe_cancel_dialog(w, c));
                    assert!(!s.probe_dialog_open());
                });
                act!(|s, w, c| s.probe_issue(21, w, c));
                cx.update(|cx| {
                    win.update(cx, |_, w, cx| {
                        view.update(cx, |s, cx| {
                            assert!(s.probe_dialog_open(), "生成对话框");
                            s.probe_dialog_input("count", "21", w, cx);
                        })
                    })
                    .expect("hidden window");
                });
                draw!();
                cx.update(|cx| {
                    win.update(cx, |_, w, cx| {
                        view.update(cx, |s, cx| s.probe_submit_dialog(w, cx))
                    })
                    .expect("hidden window");
                });
                idle!();
                cx.update(|cx| {
                    let s = view.read(cx);
                    assert!(
                        !s.probe_dialog_open(),
                        "提交后关闭对话框 {:?}",
                        s.probe_dialog_error()
                    );
                    let result = s.probe_sheet_result().expect("发卡结果面板");
                    assert_eq!(result["items"].as_array().expect("新卡密").len(), 21);
                    let (rows, after, page) = s.probe_table("0").expect("卡密列表");
                    assert_eq!((rows, after, page), (20, true, 1));
                });
                draw!();
                let first_page: Vec<String> = cx.update(|cx| {
                    view.read(cx).probe_table_result("0").expect("列表数据")["items"]
                        .as_array()
                        .expect("卡密行")
                        .iter()
                        .filter_map(|row| row["id"].as_str().map(str::to_owned))
                        .collect()
                });
                act!(|s, w, c| {
                    s.probe_select("0", &first_page.clone());
                    s.probe_table_page("0", 1, w, c);
                });
                cx.update(|cx| {
                    let s = view.read(cx);
                    let (rows, after, page) = s.probe_table("0").expect("第二页");
                    assert_eq!((rows, after, page), (1, false, 2));
                });
                let second_page: Vec<String> = cx.update(|cx| {
                    view.read(cx).probe_table_result("0").expect("第二页数据")["items"]
                        .as_array()
                        .expect("卡密行")
                        .iter()
                        .filter_map(|row| row["id"].as_str().map(str::to_owned))
                        .collect()
                });
                act!(|s, w, c| {
                    s.probe_select("0", &second_page.clone());
                    assert_eq!(s.probe_selected("0"), 21);
                    s.probe_table_page("0", -1, w, c);
                });
                cx.update(|cx| assert_eq!(view.read(cx).probe_selected("0"), 21));
                act!(|s, w, c| s.probe_bulk_ban("0", w, c));
                cx.update(|cx| {
                    let s = view.read(cx);
                    assert_eq!(s.probe_selected("0"), 0);
                    assert!(s.probe_table("0").expect("刷新后的卡密列表").2 == 1);
                });
                act!(|s, w, c| s.probe_nav("overview", w, c));
                cx.update(|cx| {
                    let dashboard = view.read(cx).probe_dashboard().expect("概览数据");
                    assert_eq!(dashboard["status"]["banned"], 21);
                    assert_eq!(dashboard["total"], 21);
                });
                println!("发卡 21 张、分页、跨页勾选与分批封禁通过");
                // 导入：预览计划随确认提交
                act!(|s, w, c| s.probe_nav("licenses", w, c));
                act!(|s, w, c| s.probe_import_text("extra-one\nextra-two", w, c));
                cx.update(|cx| {
                    win.update(cx, |_, w, cx| {
                        view.update(cx, |s, cx| s.probe_submit_dialog(w, cx))
                    })
                    .expect("hidden window");
                });
                idle!();
                cx.update(|cx| {
                    let s = view.read(cx);
                    assert!(!s.probe_dialog_open(), "{:?}", s.probe_dialog_error());
                    let result = s.probe_table_result("0").expect("卡密列表");
                    assert_eq!(result["items"].as_array().expect("卡密行").len(), 20);
                });
                act!(|s, w, c| s.probe_nav("overview", w, c));
                cx.update(|cx| {
                    let dashboard = view.read(cx).probe_dashboard().expect("概览数据");
                    assert_eq!(dashboard["total"], 23);
                });
                println!("导入文本预览后携带计划提交通过");
                // 业务数据
                act!(|s, w, c| s.probe_nav("data", w, c));
                act!(|s, w, c| s.probe_create_data("sample:one", "false", w, c));
                cx.update(|cx| {
                    win.update(cx, |_, w, cx| {
                        view.update(cx, |s, cx| s.probe_submit_dialog(w, cx))
                    })
                    .expect("hidden window");
                });
                idle!();
                cx.update(|cx| {
                    let s = view.read(cx);
                    assert!(!s.probe_dialog_open(), "{:?}", s.probe_dialog_error());
                    let rows = s.probe_slot_json("sample:one").expect("数据列表");
                    assert!(rows.to_string().contains("sample:one"));
                });
                println!("业务数据新建通过");
                // 业务入口运行
                act!(|s, w, c| s.probe_nav("modules", w, c));
                cx.update(|cx| {
                    win.update(cx, |_, w, cx| {
                        view.update(cx, |s, cx| {
                            s.probe_set_inline_input("form:0:run", "ping", w, cx);
                            s.probe_submit_inline_with(
                                "modules",
                                "0",
                                &serde_json::json!({
                                    "label": "运行",
                                    "request": {"op": "run", "input": "$form.run"},
                                    "result": "sheet"
                                }),
                                w,
                                cx,
                            );
                        })
                    })
                    .expect("hidden window");
                });
                idle!();
                cx.update(|cx| {
                    let s = view.read(cx);
                    let result = s.probe_sheet_result().expect("运行结果");
                    assert!(
                        result["output"]
                            .as_str()
                            .is_some_and(|text| text.ends_with("：ping")),
                        "{result}"
                    );
                });
                println!("业务入口运行结果通过");
                // 软件设置：只提交本组设置
                act!(|s, w, c| s.probe_nav("settings", w, c));
                cx.update(|cx| {
                    win.update(cx, |_, w, cx| {
                        view.update(cx, |s, cx| {
                            s.probe_set_inline_input("form:1:name", "重命名甲", w, cx);
                            s.probe_set_inline_input("form:1:description", "联调说明", w, cx);
                            s.probe_submit_inline("settings", "1", w, cx);
                            s.probe_submit_inline("settings", "1", w, cx);
                            assert_eq!(s.probe_pending(), 1, "重复提交只发出一次请求");
                        })
                    })
                    .expect("hidden window");
                });
                idle!();
                cx.update(|cx| {
                    let s = view.read(cx);
                    assert_eq!(s.probe_pending(), 0);
                    assert_eq!(s.probe_app_name(), "重命名甲", "{}", s.probe_message());
                    assert_eq!(s.app["settings"]["description"], "联调说明");
                    assert_eq!(s.probe_revision(), 2);
                });
                draw!();
                println!("软件设置分组合并保存通过");
                // 资源工作区：新建、编辑并保存
                act!(|s, w, c| s.probe_nav("resources", w, c));
                act!(|s, w, c| s.probe_create_file("notes.txt", w, c));
                cx.update(|cx| {
                    assert!(view.read(cx).probe_has_file("notes.txt"));
                });
                act!(|s, w, c| s.probe_edit_file("notes.txt", w, c));
                cx.update(|cx| assert_eq!(view.read(cx).probe_active_doc(), "/notes.txt"));
                act!(|s, w, c| s.probe_set_editor("/notes.txt", "hello", w, c));
                act!(|s, w, c| s.probe_save_document(w, c));
                cx.update(|cx| {
                    let s = view.read(cx);
                    assert!(!s.probe_has_drafts(cx), "{}", s.probe_message());
                    assert_eq!(s.source.read("notes.txt").expect("保存后读取"), "hello");
                });
                draw!();
                println!("资源工作区新建、编辑、保存通过");
                // 401 后当前窗口重新验证，验证后回到原页面
                act!(|s, w, c| {
                    s.probe_nav("licenses", w, c);
                    s.probe_revoke();
                    s.probe_refresh(w, c);
                });
                cx.update(|cx| {
                    let s = view.read(cx);
                    assert!(!s.probe_signed_in());
                    assert!(
                        s.probe_login_page(),
                        "signed={} page={} msg={} errors={:?}",
                        s.probe_signed_in(),
                        s.probe_page(),
                        s.probe_message(),
                        s.probe_errors()
                    );
                    assert_eq!(s.probe_page(), "licenses");
                    assert_eq!(s.probe_login_brand(), "TraaAuth");
                });
                cx.update(|cx| {
                    win.update(cx, |_, w, cx| {
                        view.update(cx, |s, cx| {
                            s.probe_set_token(&token, w, cx);
                            s.probe_connect(w, cx);
                        })
                    })
                    .expect("hidden window");
                });
                idle!();
                cx.update(|cx| {
                    let s = view.read(cx);
                    assert!(s.probe_signed_in(), "{}", s.probe_message());
                    assert!(!s.probe_login_page());
                    assert_eq!(s.probe_page(), "licenses");
                    assert!(s.probe_table("0").is_some(), "重新加载卡密列表");
                    assert_eq!(s.probe_pages(), 11);
                });
                println!("令牌失效后在当前窗口重新验证并保留页面通过");
                // 对话框内请求遇到 401：关闭对话框并进入重新验证，重新验证后回到原页面。
                cx.update(|cx| {
                    win.update(cx, |_, w, cx| {
                        view.update(cx, |s, cx| {
                            s.probe_trigger_command(
                                &serde_json::json!({
                                    "label":"批量修改",
                                    "form":{"fields":[{"name":"note","label":"备注"}]},
                                    "request":{"op":"invoke","action":"no_such_action","input":{"note":"$form.note"}}
                                }),
                                w,
                                cx,
                            );
                            assert!(s.probe_dialog_open(), "带表单的命令对话框");
                            s.probe_revoke();
                            s.probe_submit_dialog(w, cx);
                        })
                    })
                    .expect("hidden window");
                });
                idle!();
                cx.update(|cx| {
                    let s = view.read(cx);
                    assert!(!s.probe_dialog_open(), "401 后关闭对话框");
                    assert!(!s.probe_signed_in());
                    assert!(
                        s.probe_login_page(),
                        "page={} msg={}",
                        s.probe_page(),
                        s.probe_message()
                    );
                    assert_eq!(s.probe_page(), "licenses");
                });
                cx.update(|cx| {
                    win.update(cx, |_, w, cx| {
                        view.update(cx, |s, cx| {
                            s.probe_set_token(&token, w, cx);
                            s.probe_connect(w, cx);
                        })
                    })
                    .expect("hidden window");
                });
                idle!();
                cx.update(|cx| {
                    let s = view.read(cx);
                    assert!(s.probe_signed_in(), "{}", s.probe_message());
                    assert!(!s.probe_login_page());
                    assert_eq!(s.probe_page(), "licenses");
                    assert!(s.probe_table("0").is_some(), "重新加载卡密列表");
                });
                println!("对话框内 401 关闭对话框并进入重新验证通过");
                // 切换到软件 B，再回到软件中心
                act!(|s, w, c| s.probe_open_software(&id_b, w, c));
                cx.update(|cx| {
                    let s = view.read(cx);
                    assert_eq!(s.probe_app_id(), id_b);
                    assert_eq!(s.probe_page(), "overview");
                    assert_eq!(s.probe_dashboard().expect("概览")["total"], 0);
                });
                act!(|s, w, c| s.probe_open_center(w, c));
                cx.update(|cx| {
                    let s = view.read(cx);
                    assert_eq!(s.probe_page(), "software");
                    assert_eq!(s.probe_app_id(), "");
                    assert!(
                        s.probe_software_names()
                            .iter()
                            .any(|name| name == "重命名甲")
                    );
                    assert!(
                        s.probe_software_names()
                            .iter()
                            .any(|name| name == "临时软件二")
                    );
                });
                draw!();
                println!("软件切换与返回管理软件通过");
                // 服务器资源维护
                act!(|s, w, c| s.probe_open_maintenance(w, c));
                cx.update(|cx| {
                    let s = view.read(cx);
                    assert_eq!(s.probe_page(), "resources", "{}", s.probe_message());
                    assert_eq!(s.probe_pages(), 1);
                    assert!(s.probe_maintenance_access());
                    assert!(s.probe_has_file("templates/ui/App.json"));
                });
                draw!();
                act!(|s, w, c| s.probe_open_center(w, c));
                cx.update(|cx| assert_eq!(view.read(cx).probe_page(), "software"));
                println!("服务器资源维护进入与返回通过");
                // 切换服务器：A 的窗口被重新绑定到 B，A 不再占用该窗口
                cx.update(|cx| {
                    win.update(cx, |_, w, cx| {
                        view.update(cx, |s, cx| s.probe_choose_server(&peer_address, w, cx))
                    })
                    .expect("hidden window");
                });
                idle!();
                cx.update(|cx| {
                    let s = view.read(cx);
                    assert!(s.probe_login_page(), "{}", s.probe_message());
                    assert_eq!(s.probe_login_brand(), "独立服务");
                    assert!(s.probe_brand().is_empty());
                    assert!(!s.probe_signed_in());
                    assert!(!s.desk.borrow().windows.contains_key(&url));
                });
                cx.update(|cx| {
                    win.update(cx, |_, w, cx| {
                        view.update(cx, |s, cx| {
                            s.probe_set_token(&peer_token, w, cx);
                            s.probe_connect(w, cx);
                        })
                    })
                    .expect("hidden window");
                });
                idle!();
                cx.update(|cx| {
                    let s = view.read(cx);
                    assert!(s.probe_signed_in(), "{}", s.probe_message());
                    assert_eq!(s.probe_brand(), "独立服务");
                    assert_eq!(s.probe_page(), "software");
                    assert_eq!(s.probe_pages(), 7);
                    assert!(s.probe_software_names().is_empty());
                    assert_eq!(
                        s.desk.borrow().windows[&peer_address].0.window_id(),
                        win.window_id()
                    );
                    assert_eq!(
                        s.desk.borrow().history.servers.first().map(String::as_str),
                        Some(peer_address.as_str())
                    );
                });
                draw!();
                println!("切换服务器：品牌、列表和窗口绑定独立通过");
                // 断开连接回到登录页，释放窗口绑定
                cx.update(|cx| {
                    win.update(cx, |_, w, cx| {
                        view.update(cx, |s, cx| s.probe_disconnect(w, cx))
                    })
                    .expect("hidden window");
                });
                cx.update(|cx| {
                    let s = view.read(cx);
                    assert!(s.ready());
                    assert!(!s.probe_signed_in());
                    assert!(!s.desk.borrow().windows.contains_key(&peer_address));
                    assert!(s.desk.borrow().windows.contains_key(""));
                });
                draw!();
                cx.update(|cx| {
                    win.update(cx, |_, w, _| w.remove_window())
                        .expect("关闭窗口");
                    cx.quit();
                });
            })
            .detach();
        });
}

#[test]
#[ignore = "在隐藏原生窗口验证首次启动"]
fn windows() {
    use super::{Shared, start};
    use std::time::Duration;
    gpui_kit::application()
        .with_assets(gpui_kit::assets::Assets)
        .run(|cx| {
            gpui_kit::init(cx);
            let desk = Shared::default();
            start(desk.clone(), None, cx);
            cx.spawn(async move |cx| {
                for _ in 0..100 {
                    if desk.borrow().windows.contains_key("") {
                        break;
                    }
                    cx.background_executor()
                        .timer(Duration::from_millis(25))
                        .await;
                }
                let (win, weak) = desk.borrow().windows[""].clone();
                let view = weak.upgrade().expect("主窗口");
                cx.update(|cx| {
                    assert_eq!(cx.windows().len(), 1);
                    {
                        let s = view.read(cx);
                        assert!(s.ready());
                        assert!(s.probe_token_empty_masked(cx));
                        assert_eq!(s.probe_pages(), 0);
                    }
                    win.update(cx, |_, w, cx| {
                        assert!(view.read(cx).probe_address_focused(w, cx));
                        let initial = super::settings(cx)
                            .window_bounds
                            .expect("默认尺寸")
                            .get_bounds();
                        let space = cx.primary_display().expect("主显示器").visible_bounds();
                        assert_eq!(initial.center(), space.center());
                        w.draw(cx).clear(cx);
                    })
                    .expect("绘制登录页");
                    start(desk.clone(), None, cx);
                    assert_eq!(cx.windows().len(), 1);
                    println!("首次启动单窗口，地址框聚焦，令牌默认隐藏，未加载工作台页面或命令");
                    cx.quit();
                });
            })
            .detach();
        });
}

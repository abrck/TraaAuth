use super::{History, Recent, remote};
#[test]
#[ignore = "临时空库的隐藏工作台核对"]
fn workbench() {
    use crate::{Destination, Shared, Studio, settings, size_hidden};
    use gpui_kit::{AppContext, Focusable};
    use serde_json::json;
    use std::time::Duration;
    let (api, url, app, other) = remote::verify_live();
    let peer_address = format!(
        "http://127.0.0.1:{}",
        std::env::var("TRAAUTH_PEER_PORT").expect("临时服务端口")
    );
    let peer_token = std::env::var("TRAAUTH_PEER_TOKEN").expect("第二个临时令牌");
    let peer = remote::Remote::new(&peer_address, &peer_token).expect("临时服务");
    assert!(peer.list_apps(None).expect("临时空库").is_empty());
    let peer_ws = crate::workspace::Workspace::Workbench(crate::workspace::Connection {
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
    let id = app["id"].clone();
    let actions = api.call("actions", json!({"id":id})).expect("读取管理动作");
    assert_eq!(actions["manage"].as_array().expect("管理动作").len(), 22);
    gpui_kit::application()
        .with_assets(gpui_kit::assets::Assets)
        .run(move |cx| {
            gpui_kit::init(cx);
            let desk=Shared::default();
            crate::track_windows(&desk,cx);
            let peer_desk=desk.clone();
            let local_desk=desk.clone();
            let list_url=url.clone();
            let connect=Destination::Connect(String::new());
            let local_task=gpui_kit::open_window(settings(&connect,cx),cx,move|w,cx|{
                size_hidden(w,&connect,cx);
                cx.new(|cx|Studio::new(local_desk,connect,w,cx))
            });
            let target = Destination::App(url,api.clone(),app);
            let task = gpui_kit::open_window(settings(&target,cx),cx,move |w,cx| {
                size_hidden(w,&target,cx);
                cx.new(|cx| Studio::new(desk,target,w,cx))
            });
            cx.spawn(async move |cx| {
                let (win,view)=task.await.expect("window");
                macro_rules! idle {
                    () => {{
                        for _ in 0..250 {
                            cx.background_executor().timer(Duration::from_millis(25)).await;
                            if cx.update(|cx| !view.read(cx).busy()) { break; }
                        }
                        cx.update(|cx| assert!(!view.read(cx).busy(),"timeout"));
                    }};
                }
                macro_rules! act {
                    (|$s:ident,$w:ident,$c:ident| $body:expr) => {{
                        cx.update(|cx| win.update(cx,|_,w,cx|{
                            view.update(cx,|$s,$c| { let $w=w; $body })
                        }).expect("hidden window"));
                        idle!();
                    }};
                }
                idle!();
                let (local_win,local)=local_task.await.expect("服务器窗口");
                cx.update(|cx|local_win.update(cx,|_,w,cx|{
                    local.update(cx,|s,cx|{
                        assert!(s.get("address",cx).is_empty());
                        let token=s.login_input().expect("首屏令牌框");
                        assert!(token.read(cx).presentation().is_masked());
                        token.update(cx,|v,cx|{
                            v.set_masked(false,w,cx);
                            v.replace_all("discarded",w,cx);
                        });
                        s.inputs["address"].update(cx,|v,cx|{
                            v.focus(w,cx);
                            v.replace_all(list_url.trim_start_matches("http://").to_owned(),w,cx);
                            cx.emit(crate::InputEvent::PressEnter{secondary:false,shift:false});
                        });
                    });
                }).expect("输入转发地址"));
                cx.update(|cx|{
                    let s=local.read(cx);
                    assert!(s.ready() && s.message.is_empty());
                    let token=s.login_input().expect("同页令牌框");
                    assert!(token.read(cx).value().is_empty() && token.read(cx).presentation().is_masked());
                    local_win.update(cx,|_,w,cx|w.draw(cx).clear(cx)).expect("绘制单页连接表单");
                });
                for tool in ["list","server_logs","database_schema","create"] {
                    cx.update(|cx|local_win.update(cx,|_,w,cx|local.update(cx,|s,cx|{
                        if tool=="list"{
                            let token=s.login_input().expect("管理令牌");
                            assert!(token.read(cx).value().is_empty());
                            assert!(token.focus_handle(cx).is_focused(w));
                            token.update(cx,|v,cx|{
                                v.set_value(std::env::var("TRAAUTH_TEST_TOKEN").expect("临时令牌"),w,cx);
                                cx.emit(crate::InputEvent::PressEnter{secondary:false,shift:false});
                            });
                        }else if tool=="create"{
                            s.server_form=Some("create");
                            s.set("apps_filter","不匹配".into(),w,cx);
                            s.set("name","首行定位".into(),w,cx);
                            s.prepare("创建软件","create",w,cx);
                        }else{s.load_server_tool(tool,w,cx)}
                    })).expect("读取服务器工具"));
                    for _ in 0..250{
                        cx.background_executor().timer(Duration::from_millis(25)).await;
                        if cx.update(|cx|!local.read(cx).busy()){break}
                    }
                    cx.update(|cx|{
                        let s=local.read(cx);
                        assert!(!s.busy(),"{}",s.message);
                        if tool=="create"{
                            assert_eq!(s.apps.len(),3,"{}",s.message);
                            assert_eq!(s.apps[0]["name"],"首行定位");
                            assert!(s.server_form.is_none() && s.get("apps_filter",cx).is_empty());
                            println!("单次创建成功，清除旧筛选并将新软件置于首行");
                            return;
                        }
                        assert!(s.message.is_empty(),"{}",s.message);
                        if tool=="list"{
                            assert_eq!(s.apps.len(),2);
                            assert_eq!(s.source.connection().expect("管理连接").url,list_url);
                            assert!(s.login_input().is_none() && s.server_form.is_none());
                            assert_eq!(s.active,"start");
                            assert_eq!(s.desk.borrow().windows[&crate::WindowKey::Main(list_url.clone())].0.window_id(),local_win.window_id());
                            assert_eq!(s.desk.borrow().history.servers,std::slice::from_ref(&list_url));
                            println!("首屏双输入、改址清空并恢复掩码、回车切焦、一次提交、原窗快速开始和软件列表通过");
                        }else{assert!(s.records.contains_key(tool))}
                        local_win.update(cx,|_,w,cx|w.draw(cx).clear(cx)).expect("绘制服务器工具");
                    });
                }
                cx.update(|cx|local_win.update(cx,|_,w,cx|{
                    for page in ["servers","preferences","manual","start"] {
                        local.update(cx,|s,cx|s.navigate(page.into(),w,cx));
                        assert_eq!(local.read(cx).active,page);
                        w.draw(cx).clear(cx);
                    }
                }).expect("工作台页面"));
                println!("服务器工具可访问日志和数据库结构");
                // 通过与标题栏相同的入口打开 B。A 保持在线，凭据与命令均不得共用。
                cx.update(|cx|local_win.update(cx,|_,w,cx|local.update(cx,|s,cx|{
                    s.choose_server(peer_address.clone(),w,cx)
                })).expect("打开第二台服务器"));
                let key=crate::WindowKey::Main(peer_address.clone());
                for _ in 0..250 {
                    cx.background_executor().timer(Duration::from_millis(25)).await;
                    if cx.update(|cx|peer_desk.borrow().windows.get(&key)
                        .and_then(|(_,v)|v.upgrade()).is_some_and(|v|!v.read(cx).busy())) {break;}
                }
                let (second,weak) = peer_desk.borrow().windows[&key].clone();
                let other_main=weak.upgrade().expect("第二个主窗口");
                assert_ne!(second.window_id(),local_win.window_id());
                cx.update(|cx|second.update(cx,|_,w,cx|other_main.update(cx,|s,cx|{
                    let input=s.login_input().expect("首次取得 B 的登录页");
                    input.update(cx,|v,cx|v.set_value("discarded",w,cx));
                    s.choose_server(String::new(),w,cx);
                    assert!(s.login_input().expect("已切换服务器").read(cx).value().is_empty());
                    assert!(!peer_desk.borrow().windows.contains_key(&key));
                    s.choose_server(peer_address.clone(),w,cx);
                })).expect("取消并重选 B"));
                for attempt in ["reject","login","renew"] {
                    if attempt=="renew" {
                        cx.update(|cx|second.update(cx,|_,w,cx|other_main.update(cx,|s,cx|{
                            s.source.connection().expect("管理连接").api.revoke();
                            s.choose_server(peer_address.clone(),w,cx);
                        })).expect("同窗重新验证"));
                    }
                    for _ in 0..250 {
                        cx.background_executor().timer(Duration::from_millis(25)).await;
                        if cx.update(|cx|!other_main.read(cx).busy()){break;}
                    }
                    let correct=attempt!="reject";
                    cx.update(|cx|second.update(cx,|_,w,cx|other_main.update(cx,|s,cx|{
                        let token=s.login_input().expect("B 应显示登录页");
                        assert!(token.read(cx).value().is_empty());
                        let input=if correct {peer_token.clone()} else {"invalid-test-value".to_string()};
                        token.update(cx,|v,cx|v.set_value(input,w,cx));
                        s.connect(w,cx);
                    })).expect("登录 B"));
                    for _ in 0..250 {
                        cx.background_executor().timer(Duration::from_millis(25)).await;
                        if cx.update(|cx|!other_main.read(cx).busy()){break;}
                    }
                    cx.update(|cx|{
                        let b=other_main.read(cx);
                        assert!(!b.busy());
                        assert!(local.read(cx).source.connection().expect("已认证的管理连接").api.signed_in());
                        if correct {
                            assert_eq!(b.active,"start","{}",b.message);
                            assert_eq!(b.current_brand(cx),"独立服务");
                            assert!(b.source.connection().expect("B 的凭据").api.signed_in());
                            assert!(b.apps.is_empty());
                            assert!(b.login_input().is_none());
                            assert_eq!(local.read(cx).current_brand(cx),"TraaAuth");
                        }else{
                            assert!(b.message.contains("401") && b.source.connection().is_none(),"{}",b.message);
                            assert!(b.login_input().expect("重试令牌输入框").read(cx).value().is_empty());
                        }
                    });
                }
                cx.update(|cx|second.update(cx,|_,w,cx|other_main.update(cx,|s,cx|{
                    let handle = s.source.connection().expect("已认证的管理连接").api.clone();
                    s.disconnect(w,cx);
                    assert!(!handle.signed_in() && s.ready());
                    assert!(!peer_desk.borrow().windows.contains_key(&key));
                    assert!(local.read(cx).source.connection().expect("已认证的管理连接").api.signed_in());
                    w.remove_window();
                })).expect("断开 B"));
                println!("A/B 双服务器通过，品牌独立、取消后重选、错误令牌清空、同窗重试和重新验证、仅断开 B 并释放窗口绑定");
                for save in [false,true] {
                    cx.update(|cx|local_win.update(cx,|_,w,cx|local.update(cx,|s,cx|{
                        if save {
                            assert_eq!(s.active,"/commands/main.lua","{}",s.message);
                            s.replace_command(w,cx);
                            s.disconnect(w,cx);
                            assert!(s.source.connection().is_some() && s.message.contains("未保存"));
                            s.save_command(w,cx);
                        }else{
                            assert!(s.documents.files.contains("ui/App.json"));
                            assert_eq!(s.shortcut("home",cx),"ctrl-shift-o");
                            s.edit("commands/main.lua".into(),w,cx);
                        }
                    })).expect("主工作台命令"));
                    for _ in 0..250{
                        cx.background_executor().timer(Duration::from_millis(25)).await;
                        if cx.update(|cx|!local.read(cx).busy()){break}
                    }
                }
                cx.update(|cx|{
                    assert_eq!(local.read(cx).shortcut("home",cx),"ctrl-shift-g","{}",local.read(cx).message);
                    assert_eq!(view.read(cx).shortcut("home",cx),"ctrl-shift-g");
                    println!("保存服务器命令后，主窗口和已打开的软件窗口同步，未保存草稿阻止断开");
                });
                act!(|s,w,c| s.prepare("查看签名公钥","signing_key",w,c));
                cx.update(|cx| {
                    let s=view.read(cx);
                    assert!(s.message.is_empty(),"{}",s.message);
                    win.update(cx,|_,w,cx|w.draw(cx).clear(cx)).expect("绘制终端接入");
                    println!("已校验签名公钥并绘制终端接入面板");
                });
                cx.update(|cx| {
                    let s=view.read(cx);
                    assert!(s.message.is_empty(),"{}",s.message);
                    println!("window: {} pages, initial unused={}",s.catalog.pages.len(),s.records["software"].result["status"]["unused"]);
                });
                for page in ["sessions","devices","audit","data","diagnostics","modules","licenses"] {
                    act!(|s,w,c| s.navigate(page.into(),w,c));
                    cx.update(|cx|{
                        let s=view.read(cx);
                        assert!(s.records.contains_key(page) && s.message.is_empty(),"{page} {}",s.message);
                        win.update(cx,|_,w,cx|w.draw(cx).clear(cx)).expect("绘制管理页");
                    });
                }
                act!(|s,w,c| {s.set("count","21".into(),w,c);s.probe_action("issue_many",w,c);});
                cx.update(|cx|{
                    let s=view.read(cx);
                    assert!(s.message.is_empty(),"{}",s.message);
                    let result=&s.records["licenses"].result;
                    println!("after issue 21: first page={} has_cursor={}",result["items"].as_array().expect("rows").len(),result["after"].is_string());
                });
                act!(|s,w,c| {
                    let after=s.records["licenses"].result["after"].clone();
                    s.probe_select_page();
                    s.query("licenses",Some(after),false,w,c);
                });
                act!(|s,w,c| {
                    s.probe_select_page();
                    assert_eq!(s.cards.selected.len(),21);
                    s.navigate("overview".into(),w,c);
                });
                cx.update(|cx|{
                    assert_eq!(view.read(cx).records["software"].result["status"]["unused"],21);
                    println!("发卡后返回概览，未使用 21 张");
                });
                act!(|s,w,c| s.query("software",None,true,w,c));
                cx.update(|cx|println!("overview after direct requery: unused={}",view.read(cx).records["software"].result["status"]["unused"]));
                let today=cx.update(|cx|view.read(cx).records["software"].result["today"].as_i64().expect("概览日期"));
                for (end,days,count) in [(today,30,21),(today-8,1,0),(today,366,21)] {
                    let range=crate::operations::overview::Range::ending(end,days,0);
                    act!(|s,w,c| s.fetch_overview(Some(range),w,c));
                    cx.update(|cx|{
                        let s=view.read(cx);
                        assert!(s.message.is_empty(),"{}",s.message);
                        let result=&s.records["software"].result;
                        assert_eq!(result["created"].as_array().expect("每日新增").len(),days as usize);
                        assert_eq!(result["created"][days as usize-1],count);
                        assert_eq!(result["status"]["unused"],21);
                        assert_eq!(s.cards.selected.len(),21);
                        win.update(cx,|_,w,cx|w.draw(cx).clear(cx)).expect("绘制概览");
                        println!("概览 {days} 天，末日新增 {count}，当前未使用和跨页勾选均为 21");
                    });
                }
                act!(|s,w,c| s.navigate("licenses".into(),w,c));
                act!(|s,w,c|s.probe_single(w,c));
                cx.update(|cx|{
                    let s=view.read(cx);
                    assert_eq!(s.cards.selected.len(),21);
                    assert!(s.message.is_empty() && !s.output.is_empty(),"{}",s.message);
                });
                act!(|s,w,c| {
                    s.cards.panel=None;
                    s.probe_action("ban",w,c);
                });
                cx.update(|cx|{
                    let s=view.read(cx);
                    assert!(s.cards.selected.is_empty(),"{}",s.output);
                    println!("跨页封禁 21 张，剩余选择 0");
                });
                act!(|s,w,c|s.probe_link(w,c));
                cx.update(|cx|{
                    let s=view.read(cx);
                    let items=s.records["audit"].result["items"].as_array().expect("关联记录");
                    assert!(!items.is_empty());
                    assert!(items.iter().all(|row|row["license"]==s.related["audit"].0));
                });
                act!(|s,w,c|s.navigate("licenses".into(),w,c));
                act!(|s,w,c|s.query("licenses",None,true,w,c));
                act!(|s,w,c|{
                    s.probe_select_page();
                    assert_eq!(s.cards.selected.len(),20);
                    s.cards.selected.insert("z-missing".into(),"fixture".into());
                    s.probe_action("ban",w,c);
                });
                cx.update(|cx|{
                    let s=view.read(cx);
                    assert_eq!(s.cards.selected.len(),1);
                    assert!(s.cards.selected.contains_key("z-missing") && s.output.contains("失败"));
                    println!("预览仅使用单张卡，审计仅返回该卡记录，第二批失败仅保留未确认项");
                });
                act!(|s,w,c| {
                    s.cards.selected.clear();
                    s.set("import_args",json!({"items":[{"key":"test-only-unsaved-preview"}]}).to_string(),w,c);
                    s.probe_action("import_preview",w,c);
                });
                act!(|s,w,c| s.probe_import(w,c));
                cx.update(|cx|assert!(view.read(cx).output.contains("已导入 1 张"),"{}",view.read(cx).output));
                act!(|s,w,c| s.edit("backend/main.lua".into(),w,c));
                act!(|s,w,c| s.probe_save(w,c));
                cx.update(|cx| {
                    let s=view.read(cx);
                    assert_eq!(s.app["revision"],2,"{}",s.message);
                    println!("保存 main.lua 后，客户端修订号为 2");
                });
                act!(|s,w,c| s.query("licenses",None,true,w,c));
                cx.update(|cx|assert!(view.read(cx).message.is_empty(),"{}",view.read(cx).message));
                act!(|s,w,c| s.navigate("licenses".into(),w,c));
                act!(|s,w,c| s.probe_refresh(w,c));
                cx.update(|cx|{
                    let s=view.read(cx);
                    assert_eq!(s.app["revision"],2);
                    assert!(s.message.is_empty() && s.records.contains_key("licenses"),"{}",s.message);
                    println!("保存后查询卡密、Ctrl+R 刷新均成功");
                });
                act!(|s,w,c|s.navigate("data".into(),w,c));
                act!(|s,w,c|{
                    s.set("data","sample:one".into(),w,c);
                    s.set("source","false".into(),w,c);
                    s.probe_action("data_create",w,c);
                });
                act!(|s,w,c|{s.set("prefix","sample:".into(),w,c);s.search_data(w,c)});
                cx.update(|cx|assert_eq!(view.read(cx).records["data"].result["rows"][0]["key"],"sample:one"));
                act!(|s,w,c| s.navigate("settings".into(),w,c));
                act!(|s,w,c|{
                    s.set("title","重命名甲".into(),w,c);
                    s.set("description","联调说明".into(),w,c);
                    s.probe_action("edit",w,c);
                });
                cx.update(|cx|{
                    let s=view.read(cx);
                    assert_eq!(s.app["name"],"重命名甲","{}",s.message);
                    assert_eq!(s.app["settings"]["description"],"联调说明");
                    assert!(local.read(cx).apps.iter().any(|a|a["id"]==id && a["name"]=="重命名甲"));
                    assert_eq!(s.desk.borrow().history.recent[0].id,id.as_str().expect("软件标识"));
                    println!("前缀查询、软件改名、设置、主列表和最近项目同步通过");
                });
                let second=api.clone();
                let original=id.clone();
                let mut options=cx.update(|cx|view.read(cx).app["settings"].clone());
                options["description"]=json!("外部更新");
                cx.background_executor().spawn(async move{
                    second.call("edit",json!({"id":original,"name":"外部改名","revision":3,"settings":options})).expect("模拟另一管理员改名");
                }).await;
                act!(|s,w,c|{
                    s.set("description","未保存的设置".into(),w,c);
                    s.probe_refresh(w,c);
                });
                cx.update(|cx|{
                    let s=view.read(cx);
                    assert_eq!(s.app["revision"],4);
                    assert_eq!(s.get("description",cx),"未保存的设置");
                    assert_eq!(s.app["settings"]["description"],"外部更新");
                    println!("Ctrl+R 同步其他管理员的修订号，保留未保存的设置");
                });
                let server=cx.background_executor().spawn(async move {
                    let list=api.call("list",json!({})).expect("refresh software list");
                    let current=list["apps"].as_array().expect("apps").iter().find(|item|item["id"]==id).expect("A");
                    for (label,item) in [("A",current),("B",&other)] {
                        let summary=api.call("invoke",json!({"id":item["id"],"revision":item["revision"],"action":"overview","input":{}})).expect("live overview");
                        let expected=if label=="A"{(21,1)}else{(0,0)};
                        assert_eq!(summary["status"]["banned"],expected.0);
                        assert_eq!(summary["status"]["unused"],expected.1);
                        println!("server {label}: revision={} banned={} unused={}",item["revision"],summary["status"]["banned"],summary["status"]["unused"]);
                    }
                });
                server.await;
                cx.update(|cx| win.update(cx,|_,w,_|w.remove_window()).expect("关闭软件"));
                cx.update(|cx|local_win.update(cx,|_,w,cx|local.update(cx,|s,cx|{
                    s.disconnect(w,cx);
                    assert!(s.ready() && s.shortcut("save",cx).is_empty());
                    assert!(s.login_input().expect("断开后显示空令牌框").read(cx).value().is_empty());
                    println!("断开后清除主工作台目录、命令和连接");
                })).expect("断开服务器"));
                cx.update(|cx|cx.quit());
            }).detach();
        });
}
#[test]
fn history_is_scoped() {
    let mut list = History::default();
    for url in ["one", "two", "one"] {
        list.remember(Recent {
            url: url.into(),
            id: "same".into(),
        });
    }
    assert_eq!(list.recent.len(), 2);
    assert_eq!(list.recent[0].url, "one");
}

#[test]
#[ignore = "在隐藏原生窗口验证首次启动"]
fn windows() {
    use super::{Shared, WindowKey, start};
    use std::time::Duration;
    gpui_kit::application()
        .with_assets(gpui_kit::assets::Assets)
        .run(|cx| {
            gpui_kit::init(cx);
            let desk = Shared::default();
            start(desk.clone(), None, cx);
            cx.spawn(async move |cx| {
                let key = WindowKey::Main(String::new());
                for _ in 0..100 {
                    if desk.borrow().windows.contains_key(&key) {
                        break;
                    }
                    cx.background_executor()
                        .timer(Duration::from_millis(25))
                        .await;
                }
                let (win, weak) = desk.borrow().windows[&key].clone();
                let view = weak.upgrade().expect("主窗口");
                cx.update(|cx| {
                    assert_eq!(cx.windows().len(), 1);
                    assert!(view.read(cx).ready());
                    let token = view.read(cx).login_input().expect("首屏令牌框");
                    assert!(
                        token.read(cx).value().is_empty()
                            && token.read(cx).presentation().is_masked()
                    );
                    assert!(view.read(cx).catalog.pages.is_empty());
                    assert!(view.read(cx).shortcut("save", cx).is_empty());
                    win.update(cx, |_, w, cx| {
                        use gpui_kit::Focusable;
                        let s = view.read(cx);
                        assert!(s.inputs["address"].focus_handle(cx).is_focused(w));
                        let initial =
                            super::settings(&super::Destination::Connect(String::new()), cx)
                                .window_bounds
                                .expect("连接尺寸")
                                .get_bounds();
                        let space = cx.primary_display().expect("主显示器").visible_bounds();
                        assert!(
                            initial.size.width <= w.rem_size() * 28.
                                && initial.size.height <= w.rem_size() * 19.
                        );
                        assert_eq!(initial.center(), space.center());
                        println!("连接窗口 {:?}，可用工作区 {:?}", initial, space);
                        w.draw(cx).clear(cx);
                    })
                    .expect("绘制连接表单");
                    start(desk.clone(), None, cx);
                    assert_eq!(cx.windows().len(), 1);
                    println!(
                        "首次启动单窗双输入，地址框聚焦，令牌默认隐藏，未加载工作台页面或命令"
                    );
                    cx.quit();
                });
            })
            .detach();
        });
}

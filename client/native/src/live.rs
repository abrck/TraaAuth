use super::{History, Recent, remote};
#[test]
#[ignore = "临时空库的隐藏工作台核对"]
fn desktop() {
    use crate::{Destination, Shared, Studio, settings, size_hidden};
    use gpui_kit::{AppContext, Focusable};
    use serde_json::json;
    use std::time::Duration;
    let (api, url, app, other) = remote::verify_live();
    let id = app["id"].clone();
    let actions = api.call("actions", json!({"id":id})).expect("读取管理动作");
    assert_eq!(actions["manage"].as_array().expect("管理动作").len(), 22);
    gpui_kit::application()
        .with_assets(gpui_kit::assets::Assets)
        .run(move |cx| {
            gpui_kit::init(cx);
            let desk=Shared::default();
            let local_desk=desk.clone();
            let list_url=url.clone();
            let local_task=gpui_kit::open_window(settings(false,cx),cx,move|w,cx|{
                size_hidden(w,cx,false);
                let local=cx.new(|cx|Studio::new(local_desk.clone(),Destination::Local("add".into()),w,cx));
                local_desk.borrow_mut().local=Some(local.downgrade());
                local
            });
            let target = Destination::App(url,api.clone(),app);
            let task = gpui_kit::open_window(settings(false,cx),cx,move |w,cx| {
                size_hidden(w,cx,false);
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
                        assert_eq!(s.get("address",cx),"127.0.0.1:18080");
                        assert!(s.inputs["token"].focus_handle(cx).is_focused(w));
                        s.set("token","discard-on-edit".into(),w,cx);
                        s.inputs["address"].update(cx,|v,cx|{
                            v.focus(w,cx);
                            v.replace_all(list_url.clone(),w,cx);
                            cx.emit(crate::InputEvent::PressEnter{secondary:false,shift:false});
                        });
                    });
                }).expect("输入转发地址"));
                for tool in ["list","server_logs","database_schema","create"] {
                    cx.update(|cx|local_win.update(cx,|_,w,cx|local.update(cx,|s,cx|{
                        if tool=="list"{
                            assert!(s.get("token",cx).is_empty());
                            assert!(s.inputs["token"].focus_handle(cx).is_focused(w));
                            s.set("token",std::env::var("TRAAUTH_TEST_TOKEN").expect("临时令牌"),w,cx);
                            s.inputs["token"].update(cx,|_,cx|cx.emit(crate::InputEvent::PressEnter{secondary:false,shift:false}));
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
                            assert_eq!(s.current.as_ref().expect("管理连接").url,list_url);
                            assert!(s.get("token",cx).is_empty() && s.server_form.is_none());
                            assert_eq!(s.desk.borrow().history.servers,std::slice::from_ref(&list_url));
                            println!("默认转发地址、令牌焦点、改址清空、回车连接、软件列表通过");
                        }else{assert!(s.records.contains_key(tool))}
                        local_win.update(cx,|_,w,cx|w.draw(cx).clear(cx)).expect("绘制服务器工具");
                    });
                }
                println!("服务器工具可访问日志和数据库结构");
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
                    assert_eq!(s.selected.len(),21);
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
                        assert_eq!(s.selected.len(),21);
                        win.update(cx,|_,w,cx|w.draw(cx).clear(cx)).expect("绘制概览");
                        println!("概览 {days} 天，末日新增 {count}，当前未使用和跨页勾选均为 21");
                    });
                }
                act!(|s,w,c| s.navigate("licenses".into(),w,c));
                act!(|s,w,c|s.probe_single(w,c));
                cx.update(|cx|{
                    let s=view.read(cx);
                    assert_eq!(s.selected.len(),21);
                    assert!(s.message.is_empty() && !s.output.is_empty(),"{}",s.message);
                });
                act!(|s,w,c| {
                    s.license_panel=None;
                    s.probe_action("ban",w,c);
                });
                cx.update(|cx|{
                    let s=view.read(cx);
                    assert!(s.selected.is_empty(),"{}",s.output);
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
                    assert_eq!(s.selected.len(),20);
                    s.selected.insert("z-missing".into(),"fixture".into());
                    s.probe_action("ban",w,c);
                });
                cx.update(|cx|{
                    let s=view.read(cx);
                    assert_eq!(s.selected.len(),1);
                    assert!(s.selected.contains_key("z-missing") && s.output.contains("失败"));
                    println!("预览仅使用单张卡，审计仅返回该卡记录，第二批失败仅保留未确认项");
                });
                act!(|s,w,c| {
                    s.selected.clear();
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
                    assert_eq!(s.desk.borrow().history.recent[0].name,"重命名甲");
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
            name: "sample".into(),
            opened_at: 0,
        });
    }
    assert_eq!(list.recent.len(), 2);
    assert_eq!(list.recent[0].url, "one");
}

#[test]
#[ignore = "在隐藏的原生窗口验证独立启动和工作台"]
fn windows() {
    use super::{Destination, Shared, open, start};
    use std::time::Duration;
    gpui_kit::application()
        .with_assets(gpui_kit::assets::Assets)
        .run(|cx| {
            gpui_kit::init(cx);
            let desk = Shared::default();
            start(desk.clone(), cx);
            cx.spawn(async move |cx| {
                for _ in 0..100 {
                    cx.background_executor()
                        .timer(Duration::from_millis(50))
                        .await;
                    if desk.borrow().windows.contains_key("start") {
                        break;
                    }
                }
                let small = desk.borrow().windows["start"];
                cx.background_executor()
                    .timer(Duration::from_millis(250))
                    .await;
                let first =
                    cx.update(|cx| small.update(cx, |_, w, _| w.bounds().size).expect("启动窗"));
                cx.update(|cx| open(desk.clone(), Destination::Local("resources".into()), cx));
                for _ in 0..100 {
                    cx.background_executor()
                        .timer(Duration::from_millis(50))
                        .await;
                    if cx.update(|cx| {
                        desk.borrow()
                            .local
                            .as_ref()
                            .and_then(|v| v.upgrade())
                            .is_some_and(|v| v.read(cx).ready())
                    }) {
                        break;
                    }
                }
                let work = desk.borrow().windows["local"];
                cx.background_executor()
                    .timer(Duration::from_millis(250))
                    .await;
                let local = desk
                    .borrow()
                    .local
                    .as_ref()
                    .and_then(|v| v.upgrade())
                    .expect("工作台实体");
                cx.update(|cx| {
                    assert!(local.read(cx).ready());
                    work.update(cx, |_, w, cx| {
                        local.update(cx, |s, cx| s.edit("lua/commands.lua".into(), w, cx))
                    })
                    .expect("打开 Lua 文件");
                });
                for _ in 0..100 {
                    cx.background_executor()
                        .timer(Duration::from_millis(50))
                        .await;
                    if cx.update(|cx| local.read(cx).editing()) {
                        break;
                    }
                }
                cx.update(|cx| assert!(local.read(cx).editing()));
                let second =
                    cx.update(|cx| work.update(cx, |_, w, _| w.bounds().size).expect("工作台"));
                cx.update(|cx| {
                    for handle in [small, work] {
                        handle
                            .update(cx, |_, w, cx| {
                                w.draw(cx).clear(cx);
                            })
                            .expect("读取本机窗口");
                    }
                });
                assert_ne!(small.window_id(), work.window_id());
                assert!(first.width < second.width && first.height < second.height);
                cx.update(|cx| {
                    assert_eq!(cx.windows().len(), 2);
                    open(desk.clone(), Destination::Local("servers".into()), cx);
                    assert_eq!(cx.windows().len(), 2);
                    println!("独立启动窗 {first:?}，工作台 {second:?}，复用后仍有两个窗口");
                    cx.quit();
                });
            })
            .detach();
        });
}

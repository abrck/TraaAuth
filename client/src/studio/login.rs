use super::*;
use crate::remote::Remote;
use gpui_kit::component::{
    ActiveTheme, IconName, Sizable,
    alert::Alert,
    button::*,
    form::{field, v_form},
    group_box::{GroupBox, GroupBoxVariants as _},
    input::{Input, InputEvent, InputState},
    label::Label,
    spinner::Spinner,
};
use serde_json::Value;

pub(crate) struct LoginForm {
    pub(super) url: String,
    pub(super) page: Option<catalog::Login>,
    pub(super) address: Entity<InputState>,
    pub(super) token: Entity<InputState>,
}

impl LoginForm {
    pub(super) fn new(w: &mut Window, cx: &mut Context<Studio>) -> Self {
        let address = cx.new(|cx| {
            InputState::new(w, cx).placeholder("https://api.example.com 或 127.0.0.1:18080")
        });
        let token = cx.new(|cx| InputState::new(w, cx).masked(true));
        cx.subscribe_in(&address, w, |s, _, event: &InputEvent, w, cx| match event {
            InputEvent::PressEnter { .. } => s.load_login(w, cx),
            InputEvent::Change => s.address_changed(w, cx),
            _ => {}
        })
        .detach();
        cx.subscribe_in(&token, w, |s, _, event: &InputEvent, w, cx| match event {
            InputEvent::PressEnter { .. } => s.connect(w, cx),
            InputEvent::Change if !s.message.is_empty() => {
                s.message.clear();
                cx.notify();
            }
            _ => {}
        })
        .detach();
        Self {
            url: String::new(),
            page: None,
            address,
            token,
        }
    }

    fn clear_token(&self, w: &mut Window, cx: &mut Context<Studio>) {
        self.token.update(cx, |input, cx| {
            input.set_value("", w, cx);
            if !input.presentation().is_masked() {
                input.set_masked(true, w, cx);
            }
        });
    }
}

pub(super) fn rekey(studio: &mut Studio, key: String, w: &Window, cx: &mut Context<Studio>) {
    let handle = w.window_handle();
    let mut desk = studio.desk.borrow_mut();
    desk.windows
        .retain(|_, (other, _)| other.window_id() != handle.window_id());
    desk.windows.insert(key, (handle, cx.weak_entity()));
}

impl Studio {
    pub(super) fn needs_login(&self) -> bool {
        self.source
            .connection()
            .is_none_or(|conn| !conn.api.signed_in())
    }

    pub(super) fn focus_address(&self, w: &mut Window, cx: &mut Context<Self>) {
        if let Some(form) = &self.login {
            form.address.update(cx, |input, cx| input.focus(w, cx));
        }
    }

    pub(super) fn focus_token(&self, w: &mut Window, cx: &mut Context<Self>) {
        if let Some(form) = &self.login {
            form.token.update(cx, |input, cx| input.focus(w, cx));
        }
    }

    fn address_changed(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.source.connection().is_some() {
            return;
        }
        let loaded = self.login.as_ref().is_some_and(|form| !form.url.is_empty());
        if loaded {
            self.drop_login_description(w, cx);
        } else if let Some(form) = &self.login {
            form.clear_token(w, cx);
        }
        if !self.message.is_empty() {
            self.message.clear();
            cx.notify();
        }
    }

    pub(super) fn cancel_login(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.message.clear();
        self.reset_login(w, cx);
    }

    fn reset_login(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.login_seq += 1;
        self.scope_busy = false;
        self.login = None;
        if let Some(url) = self.source.connection().map(|conn| conn.url.clone()) {
            // 重新验证时仍保留服务器地址，失败或取消后可以再次提交令牌。
            let mut form = LoginForm::new(w, cx);
            form.url.clone_from(&url);
            form.address
                .update(cx, |input, cx| input.set_value(url, w, cx));
            self.login = Some(form);
            self.focus_token(w, cx);
        } else {
            rekey(self, String::new(), w, cx);
            self.login = Some(LoginForm::new(w, cx));
            self.focus_address(w, cx);
        }
        cx.notify();
    }

    /// 丢弃已加载的登录描述和令牌，保留正在编辑的地址。
    fn drop_login_description(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if let Some(form) = &mut self.login {
            form.url.clear();
            form.page = None;
            form.clear_token(w, cx);
        }
        if self.source.connection().is_none() {
            rekey(self, String::new(), w, cx);
        }
        cx.notify();
    }

    fn login_url(&mut self, w: &mut Window, cx: &mut Context<Self>) -> Option<String> {
        if let Some(conn) = self.source.connection() {
            return Some(conn.url.clone());
        }
        let address = self
            .login
            .as_ref()
            .map(|form| form.address.read(cx).value().to_string())
            .unwrap_or_default();
        match Remote::origin(&address) {
            Ok(url) => Some(url),
            Err(error) => {
                self.message = error;
                if self.source.connection().is_none() {
                    self.drop_login_description(w, cx);
                }
                cx.notify();
                None
            }
        }
    }

    pub(super) fn load_login(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.scope_busy || !self.needs_login() {
            return;
        }
        if let Some(url) = self.login_url(w, cx) {
            self.fetch_login(url, None, w, cx);
        }
    }

    fn fetch_login(
        &mut self,
        url: String,
        api: Option<Remote>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if crate::activate(&self.desk, &url, Some(w.window_handle().window_id()), cx) {
            self.cancel_login(w, cx);
            return;
        }
        rekey(self, url.clone(), w, cx);
        let form = self.login.get_or_insert_with(|| LoginForm::new(w, cx));
        form.url.clone_from(&url);
        form.address
            .update(cx, |input, cx| input.set_value(url.clone(), w, cx));
        self.message.clear();
        self.login_seq += 1;
        let generation = self.login_seq;
        self.scope_busy = true;
        cx.notify();
        let target = url.clone();
        self.run_async(
            w,
            cx,
            move || Remote::login(&target).map(|page| (target, page)),
            move |s, result, w, cx| {
                if s.login_seq != generation {
                    return;
                }
                s.scope_busy = false;
                match result {
                    Ok((url, page)) => {
                        let Some(form) = &mut s.login else { return };
                        form.page = Some(page);
                        if let Some(api) = api {
                            s.sign_in(url, api, w, cx);
                        } else {
                            s.focus_token(w, cx);
                        }
                    }
                    Err(error) => {
                        s.message = error;
                        if s.source.connection().is_some() {
                            // 重新验证失败：保留服务器地址，可以再次提交令牌。
                            s.reset_login(w, cx);
                        } else {
                            // 加载登录描述失败：保留正在编辑的地址，重试或修改后再次加载。
                            s.drop_login_description(w, cx);
                            s.focus_address(w, cx);
                        }
                    }
                }
            },
        );
    }

    pub(super) fn connect(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.scope_busy || !self.needs_login() {
            return;
        }
        let Some(url) = self.login_url(w, cx) else {
            return;
        };
        let Some(form) = &self.login else { return };
        let stale = !form.url.is_empty() && form.url != url;
        let token = form.token.read(cx).value().trim().to_owned();
        form.clear_token(w, cx);
        if stale {
            // 地址已经改变：丢弃旧地址的登录描述，按新地址重新校验后再提交凭据。
            if let Some(form) = &mut self.login {
                form.url.clear();
                form.page = None;
            }
            rekey(self, String::new(), w, cx);
        }
        let loaded = self.login.as_ref().is_some_and(|form| form.page.is_some());
        let api = Remote::new(&url, &token);
        match api {
            Ok(api) if loaded => self.sign_in(url, api, w, cx),
            Ok(api) => self.fetch_login(url, Some(api), w, cx),
            Err(error) => {
                if let Some(form) = &mut self.login {
                    form.url = url;
                }
                self.message = error;
                self.focus_token(w, cx);
                cx.notify();
            }
        }
    }

    fn sign_in(&mut self, url: String, api: Remote, w: &mut Window, cx: &mut Context<Self>) {
        if self.source.connection().is_some() {
            let Some(current) = self.source.connection() else {
                return;
            };
            let session_api = current.api.clone();
            let verify = api.clone();
            self.login_seq += 1;
            let generation = self.login_seq;
            self.scope_busy = true;
            self.message.clear();
            cx.notify();
            // 新令牌先用只读请求校验，确认有效后才替换当前会话凭据，错误令牌不生效。
            self.run_async(
                w,
                cx,
                move || verify.list_apps(None).map(|_| ()),
                move |s, result, w, cx| {
                    if s.login_seq != generation {
                        return;
                    }
                    s.scope_busy = false;
                    match result {
                        Ok(()) => {
                            if let Err(error) = session_api.renew(&api) {
                                s.message = error;
                                s.focus_token(w, cx);
                                cx.notify();
                                return;
                            }
                            s.login = None;
                            s.message.clear();
                            s.reload_scope(w, cx);
                            // 401 失败的数据槽保留错误，目录未变时快照不会重载页面，这里重新请求当前页数据。
                            s.load_page_data(w, cx);
                            cx.notify();
                        }
                        Err(error) => {
                            s.message = error;
                            s.focus_token(w, cx);
                            cx.notify();
                        }
                    }
                },
            );
            return;
        }
        self.login_seq += 1;
        let generation = self.login_seq;
        self.scope_busy = true;
        self.message.clear();
        cx.notify();
        let url_for_task = url.clone();
        let api_for_task = api;
        self.run_async(
            w,
            cx,
            move || {
                let source = Workspace::Workbench(crate::workspace::Connection {
                    url: url_for_task.clone(),
                    api: api_for_task.clone(),
                });
                let snapshot = source.snapshot(None)?;
                let apps = api_for_task.list_apps(None)?;
                Ok((snapshot, apps, api_for_task))
            },
            move |s, result, w, cx| {
                if s.login_seq != generation {
                    return;
                }
                s.scope_busy = false;
                match result {
                    Ok((snapshot, apps, api)) => {
                        let conn = crate::workspace::Connection {
                            url: url.clone(),
                            api,
                        };
                        s.bind(Workspace::Workbench(conn), w, cx);
                        s.apps = apps;
                        s.login = None;
                        s.message.clear();
                        {
                            let mut desk = s.desk.borrow_mut();
                            desk.history.remember_server(&url);
                        }
                        crate::persist(&s.desk, cx);
                        rekey(s, url, w, cx);
                        if let Err(error) = s.apply_snapshot(snapshot, w, cx) {
                            s.report_error(error, w, cx);
                        }
                        cx.notify();
                    }
                    Err(error) => {
                        s.message = error;
                        s.focus_token(w, cx);
                    }
                }
            },
        );
    }

    pub(super) fn surface(studio: &Studio, narrow: bool, cx: &mut Context<Studio>) -> AnyElement {
        let entity = cx.entity();
        let busy = studio.scope_busy;
        let connected = studio.source.connection().is_some();
        let error = studio.message.clone();
        let form = studio.login.as_ref();
        let page = form.and_then(|form| form.page.as_ref());
        let context = LoginContext {
            address: form.map(|form| form.address.clone()),
            token: form.map(|form| form.token.clone()),
            form_url_empty: form.is_none_or(|form| form.url.is_empty()),
            busy,
            error,
            connected,
        };
        let saved = if connected {
            Vec::new()
        } else {
            let desk = studio.desk.borrow();
            desk.history
                .servers
                .iter()
                .map(|url| (url.clone(), desk.history.server_label(url)))
                .collect::<Vec<_>>()
        };
        let mut card = v_flex().gap_4().min_w_0();
        if let Some(page) = page {
            card = card.child(render_login_blocks(&page.blocks, &entity, &context, cx));
        } else if form.is_some() {
            card = card.child(
                Label::new("管理令牌只保留在本次运行内存中，不会写入磁盘。")
                    .text_color(cx.theme().muted_foreground),
            );
            card = card.child(credentials(&entity, "连接", &context));
        } else {
            card = card.child(Label::new("需要重新验证").text_xl());
        }
        if context.error.is_empty() && busy {
            card = card.child(
                h_flex()
                    .gap_2()
                    .items_center()
                    .child(Spinner::new().small())
                    .child(
                        Label::new(if connected {
                            "正在验证管理令牌…"
                        } else {
                            "正在连接服务器…"
                        })
                        .text_color(cx.theme().muted_foreground),
                    ),
            );
        }
        if connected && !context.error.is_empty() {
            card = card.child(Alert::error("login-error", context.error.clone()));
        }
        let main = GroupBox::new()
            .id("login-card")
            .fill()
            .child(card)
            .into_any_element();
        let mut content = v_flex()
            .id("login-content")
            .flex_1()
            .min_w_0()
            .min_h_0()
            .overflow_y_scrollbar()
            .gap_4();
        content = if narrow {
            content.px_4().py_3()
        } else {
            content.px_6().py_4()
        };
        content = content.child(
            Label::new(if connected {
                "连接服务器"
            } else {
                "快速开始"
            })
            .text_xl(),
        );
        content = content.child(
            Label::new("连接管理服务器，管理软件、卡密与在线会话。")
                .text_color(cx.theme().muted_foreground),
        );
        let body = if connected {
            main
        } else {
            let side = saved_servers(saved, &entity, busy, cx);
            if narrow {
                v_flex()
                    .gap_4()
                    .min_w_0()
                    .child(main)
                    .child(side)
                    .into_any_element()
            } else {
                h_flex()
                    .gap_6()
                    .items_start()
                    .min_w_0()
                    .child(v_flex().flex_1().min_w_0().child(main))
                    .child(v_flex().w_64().flex_shrink_0().child(side))
                    .into_any_element()
            }
        };
        content.child(body).into_any_element()
    }
}

fn saved_servers(
    saved: Vec<(String, String)>,
    entity: &Entity<Studio>,
    busy: bool,
    cx: &mut Context<Studio>,
) -> AnyElement {
    let mut side = v_flex().gap_2().min_w_0();
    side = side.child(
        Label::new("已保存的服务器")
            .text_color(cx.theme().muted_foreground)
            .text_sm(),
    );
    if saved.is_empty() {
        return side
            .child(
                Label::new("还没有服务器，填写管理地址和管理令牌添加一个。")
                    .text_color(cx.theme().muted_foreground),
            )
            .into_any_element();
    }
    let mut list = v_flex().gap_1().min_w_0();
    for (url, label) in saved {
        let weak = entity.downgrade();
        let target = url.clone();
        list = list.child(
            Button::new(SharedString::from(format!("saved-server-{url}")))
                .small()
                .ghost()
                .w_full()
                .icon(IconName::Network)
                .accessibility_label(label.clone())
                .tooltip(label.clone())
                .disabled(busy)
                .on_click(move |_, w, cx| {
                    if let Some(view) = weak.upgrade() {
                        let target = target.clone();
                        view.update(cx, |s, cx| choose_server(s, target, w, cx));
                    }
                })
                .child(
                    h_flex().flex_1().min_w_0().items_center().child(
                        div()
                            .min_w_0()
                            .whitespace_nowrap()
                            .text_ellipsis()
                            .child(label),
                    ),
                ),
        );
    }
    side.child(list).into_any_element()
}

struct LoginContext {
    address: Option<Entity<InputState>>,
    token: Option<Entity<InputState>>,
    form_url_empty: bool,
    busy: bool,
    error: String,
    connected: bool,
}

fn render_login_blocks(
    blocks: &[Value],
    entity: &Entity<Studio>,
    context: &LoginContext,
    cx: &mut Context<Studio>,
) -> AnyElement {
    let mut list = v_flex().gap_4().min_w_0();
    for block in blocks {
        list = list.child(render_login_block(block, entity, context, cx));
    }
    list.into_any_element()
}

fn render_login_block(
    block: &Value,
    entity: &Entity<Studio>,
    context: &LoginContext,
    cx: &mut Context<Studio>,
) -> AnyElement {
    match block["kind"].as_str().unwrap_or_default() {
        "section" => {
            let mut group = gpui_kit::component::group_box::GroupBox::new();
            if let Some(title) = block["title"].as_str() {
                group = group.title(title.to_owned());
            }
            if let Some(description) = block["description"].as_str() {
                group = group.child(
                    Label::new(description.to_owned()).text_color(cx.theme().muted_foreground),
                );
            }
            if let Some(children) = block["blocks"].as_array() {
                group = group.child(render_login_blocks(children, entity, context, cx));
            }
            group.into_any_element()
        }
        "row" => {
            let mut row = h_flex().gap_3().items_start().flex_wrap();
            for child in block["blocks"].as_array().into_iter().flatten() {
                row = row.child(render_login_block(child, entity, context, cx));
            }
            row.into_any_element()
        }
        "text" => Label::new(block["text"].as_str().unwrap_or_default().to_owned())
            .when(block["muted"].as_bool() == Some(true), |label| {
                label.text_color(cx.theme().muted_foreground)
            })
            .whitespace_normal()
            .into_any_element(),
        "notice" => {
            let text = block["text"].as_str().unwrap_or_default().to_owned();
            let id = SharedString::from("login-notice");
            match block["tone"].as_str() {
                Some("success") => Alert::success(id, text),
                Some("warning") => Alert::warning(id, text),
                Some("danger") => Alert::error(id, text),
                _ => Alert::info(id, text),
            }
            .into_any_element()
        }
        "credentials" => {
            let label = block["label"].as_str().unwrap_or("连接");
            credentials(entity, label, context)
        }
        _ => v_flex().into_any_element(),
    }
}

fn credentials(entity: &Entity<Studio>, label: &str, context: &LoginContext) -> AnyElement {
    let (Some(address), Some(token)) = (context.address.as_ref(), context.token.as_ref()) else {
        return v_flex().into_any_element();
    };
    let busy = context.busy;
    let connected = context.connected;
    let error = context.error.as_str();
    let address_error = !error.is_empty() && context.form_url_empty;
    let token_error = !error.is_empty() && !context.form_url_empty;
    let footer = if busy {
        let weak = entity.downgrade();
        Button::new("cancel-login")
            .w_full()
            .label("取消")
            .on_click(move |_, w, cx| {
                if let Some(view) = weak.upgrade() {
                    view.update(cx, |s, cx| s.cancel_login(w, cx));
                }
            })
    } else {
        let weak = entity.downgrade();
        Button::new("login")
            .w_full()
            .primary()
            .label(label.to_owned())
            .on_click(move |_, w, cx| {
                if let Some(view) = weak.upgrade() {
                    view.update(cx, |s, cx| s.connect(w, cx));
                }
            })
    };
    v_form()
        .child(
            field()
                .label("管理地址")
                .when(address_error, |f| f.error(error.to_owned()))
                .child(
                    Input::new(address)
                        .aria_label("管理地址")
                        .cleanable(!connected)
                        .disabled(busy || connected),
                ),
        )
        .child(
            field()
                .label("管理令牌")
                .when(token_error, |f| f.error(error.to_owned()))
                .child(
                    Input::new(token)
                        .aria_label("管理令牌")
                        .mask_toggle()
                        .disabled(busy),
                ),
        )
        .footer(footer)
        .into_any_element()
}

pub(super) fn choose_server(
    studio: &mut Studio,
    url: String,
    w: &mut Window,
    cx: &mut Context<Studio>,
) {
    if studio.scope_busy || studio.source.connection().is_some() {
        return;
    }
    studio.cancel_login(w, cx);
    studio.set_login_address(url.clone(), w, cx);
    if !url.is_empty() {
        studio.load_login(w, cx);
    } else {
        studio.focus_address(w, cx);
    }
}

pub(super) fn start_other_server(
    studio: &mut Studio,
    address: String,
    w: &mut Window,
    cx: &mut Context<Studio>,
) {
    studio.confirm_leave(
        move |s, w, cx| {
            reset_to_login(s, w, cx);
            if !address.is_empty() {
                s.set_login_address(address, w, cx);
                s.load_login(w, cx);
            }
        },
        w,
        cx,
    );
}

pub(super) fn reset_to_login(studio: &mut Studio, w: &mut Window, cx: &mut Context<Studio>) {
    if let Some(conn) = studio.source.connection() {
        conn.api.revoke();
    }
    studio.bind(Workspace::Disconnected, w, cx);
    studio.login = None;
    studio.commands = Rc::default();
    studio.center_label = "管理软件".into();
    rekey(studio, String::new(), w, cx);
    studio.login = Some(LoginForm::new(w, cx));
    studio.focus_address(w, cx);
    w.set_window_title("TraaAuth");
    cx.notify();
}

pub(super) fn unauthorized(studio: &mut Studio, w: &mut Window, cx: &mut Context<Studio>) {
    let Some(url) = studio.source.connection().map(|conn| conn.url.clone()) else {
        return;
    };
    if studio.login.is_none() {
        studio.login = Some(LoginForm::new(w, cx));
    }
    if let Some(form) = &mut studio.login {
        form.url.clone_from(&url);
        form.page = None;
    }
    studio.fetch_login(url, None, w, cx);
}

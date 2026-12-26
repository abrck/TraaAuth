use super::*;
use gpui_kit::component::form::{field, v_form};

pub(super) struct LoginForm {
    pub(super) url: String,
    pub(super) page: Option<catalog::Login>,
    pub(super) token: Entity<InputState>,
    _submit: Subscription,
}

impl LoginForm {
    pub(super) fn new(w: &mut Window, cx: &mut Context<Studio>) -> Self {
        let token = cx.new(|cx| InputState::new(w, cx).masked(true));
        let submit = cx.subscribe_in(&token, w, |s, _, e: &InputEvent, w, cx| match e {
            InputEvent::PressEnter { .. } => s.connect(w, cx),
            InputEvent::Change if !s.message.is_empty() => {
                s.message.clear();
                cx.notify();
            }
            _ => (),
        });
        Self {
            url: String::new(),
            page: None,
            token,
            _submit: submit,
        }
    }

    fn clear_token(&self, w: &mut Window, cx: &mut Context<Studio>) {
        // set_value 同时清空撤销历史，切换地址后不能恢复旧令牌。
        self.token.update(cx, |v, cx| {
            v.set_value("", w, cx);
            if !v.presentation().is_masked() {
                v.set_masked(true, w, cx);
            }
        });
    }
}

impl Studio {
    pub(super) fn needs_login(&self) -> bool {
        self.source.connection().is_none_or(|c| !c.api.signed_in())
    }

    pub(super) fn address_changed(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.source.connection().is_some() {
            return;
        }
        if let Some(form) = &self.login {
            if !form.url.is_empty() {
                self.cancel_login(w, cx);
                return;
            }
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
        if self.login_task.take().is_some() {
            self.busy = None;
        }
        self.login = None;
        if self.source.connection().is_none() {
            let handle = w.window_handle();
            {
                let mut desk = self.desk.borrow_mut();
                desk.windows
                    .retain(|_, (h, _)| h.window_id() != handle.window_id());
                desk.windows
                    .entry(WindowKey::Main(String::new()))
                    .or_insert_with(|| (handle, cx.weak_entity()));
            }
            self.login = Some(LoginForm::new(w, cx));
            self.inputs["address"].update(cx, |v, cx| v.focus(w, cx));
        }
        cx.notify();
    }

    pub(super) fn focus_token(&self, w: &mut Window, cx: &mut Context<Self>) {
        if let Some(form) = &self.login {
            form.token.update(cx, |v, cx| v.focus(w, cx));
        }
    }

    fn login_url(&mut self, w: &mut Window, cx: &mut Context<Self>) -> Option<String> {
        if let Some(conn) = self.source.connection() {
            return Some(conn.url.clone());
        }
        match Remote::origin(&self.get("address", cx)) {
            Ok(url) => Some(url),
            Err(error) => {
                self.message = error;
                self.reset_login(w, cx);
                None
            }
        }
    }

    pub(super) fn load_login(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.busy() || !self.needs_login() {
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
        let key = WindowKey::Main(url.clone());
        let existing = self.desk.borrow().windows.get(&key).map(|item| item.0);
        if existing.is_some_and(|other| other.window_id() != w.window_handle().window_id())
            && activate(&self.desk, &key, cx)
        {
            self.cancel_login(w, cx);
            return;
        }
        {
            let mut desk = self.desk.borrow_mut();
            desk.windows
                .retain(|_, (handle, _)| handle.window_id() != w.window_handle().window_id());
            desk.windows
                .insert(key, (w.window_handle(), cx.weak_entity()));
        }
        let form = self.login.get_or_insert_with(|| LoginForm::new(w, cx));
        form.url.clone_from(&url);
        self.set("address", url.clone(), w, cx);
        let target = url.clone();
        // 登录描述请求不带凭据。只有用户提交过的同一地址才能继续认证。
        self.run_named(
            "正在连接服务器",
            w,
            cx,
            move || Remote::login(&target),
            move |s, page, w, cx| {
                if s.get("address", cx) != url {
                    return;
                }
                let Some(form) = &mut s.login else { return };
                form.page = Some(page);
                if let Some(api) = api {
                    s.load_apps(Connection { url, api }, w, cx);
                } else {
                    s.focus_token(w, cx);
                }
            },
        );
    }

    pub(super) fn connection_error(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if let Some(form) = &self.login {
            if form.page.is_some() {
                self.focus_token(w, cx);
            } else {
                self.reset_login(w, cx);
            }
            return;
        }
        if let Some(conn) = self.source.connection()
            && !conn.api.signed_in()
        {
            let url = conn.url.clone();
            self.commands.update(cx, |_, cx| cx.notify());
            if !matches!(self.source, Workspace::Workbench(_)) {
                activate(&self.desk, &WindowKey::Main(url), cx);
            }
        }
    }

    pub(crate) fn connect(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.busy() || !self.needs_login() {
            return;
        }
        let Some(url) = self.login_url(w, cx) else {
            return;
        };
        let Some(form) = &mut self.login else { return };
        if !form.url.is_empty() && form.url != url {
            self.cancel_login(w, cx);
            return;
        }
        let api = Remote::new(&url, form.token.read(cx).value().trim());
        form.clear_token(w, cx);
        match api {
            Ok(api) if form.page.is_some() => self.load_apps(Connection { url, api }, w, cx),
            Ok(api) => self.fetch_login(url, Some(api), w, cx),
            Err(error) => {
                form.url = url;
                self.message = error;
                self.focus_token(w, cx);
                cx.notify();
            }
        }
    }

    pub(crate) fn credentials(&self, title: String, cx: &mut Context<Self>) -> AnyElement {
        let Some(form) = &self.login else {
            return v_flex().into_any_element();
        };
        let busy = self.busy();
        let reauth = self.source.connection().is_some();
        let error = !self.message.is_empty();
        let footer = if busy {
            Button::new("cancel-login")
                .w_full()
                .label("取消连接")
                .on_click(cx.listener(|s, _, w, cx| s.cancel_login(w, cx)))
        } else {
            Button::new("login")
                .w_full()
                .primary()
                .label(title)
                .on_click(cx.listener(|s, _, w, cx| s.connect(w, cx)))
        };
        v_form()
            .small()
            .child(
                field()
                    .label("管理地址")
                    .when(error && form.url.is_empty(), |f| {
                        f.error(self.message.clone())
                    })
                    .child(
                        Input::new(&self.inputs["address"])
                            .small()
                            .aria_label("管理地址")
                            .cleanable(!reauth)
                            .disabled(busy || reauth),
                    ),
            )
            .child(
                field()
                    .label("管理令牌")
                    .when(error && !form.url.is_empty(), |f| {
                        f.error(self.message.clone())
                    })
                    .child(
                        Input::new(&form.token)
                            .small()
                            .aria_label("管理令牌")
                            .mask_toggle()
                            .disabled(busy),
                    ),
            )
            .footer(footer.small())
            .into_any_element()
    }

    pub(super) fn main_page(&mut self, id: &str, w: &mut Window, cx: &mut Context<Self>) {
        if let Workspace::Workbench(_) = &self.source {
            self.navigate(
                if id == "home" {
                    self.catalog.home.clone()
                } else {
                    id.to_owned()
                },
                w,
                cx,
            );
        } else if let Some(conn) = self.source.connection() {
            let key = WindowKey::Main(conn.url.clone());
            let target = self.desk.borrow().windows.get(&key).cloned();
            let Some((handle, weak)) = target else { return };
            let Some(view) = weak.upgrade() else { return };
            if let Err(e) = handle.update(cx, |_, w, cx| {
                w.activate_window();
                view.update(cx, |s, cx| {
                    if !s.needs_login() {
                        s.main_page(id, w, cx)
                    }
                });
            }) {
                self.message = format!("打开主工作台失败，{e}");
                cx.notify();
            }
        }
    }

    pub(super) fn children_closed(&mut self, cx: &mut Context<Self>) -> bool {
        let Workspace::Workbench(conn) = &self.source else {
            return true;
        };
        if self.desk.borrow().windows.keys().any(
            |k| matches!(k,WindowKey::Maintenance(u) | WindowKey::Software(u,_) if *u==conn.url),
        ) {
            self.message = "请先保存草稿并关闭此服务器的软件和维护窗口".into();
            cx.notify();
            return false;
        }
        true
    }

    pub(super) fn server_picker(&self, cx: &mut Context<Self>) -> AnyElement {
        let desk = self.desk.clone();
        let weak = cx.weak_entity();
        let button = Button::new("server-picker").ghost().small();
        let button = if self.needs_login() {
            button.label("选择服务器")
        } else {
            button.icon(IconName::Network)
        };
        button
            .accessibility_label("选择服务器")
            .tooltip("选择服务器")
            .disabled(self.busy())
            .dropdown_menu(move |mut menu, _, _| {
                let state = desk.borrow();
                for url in &state.history.servers {
                    let label = state.history.server_label(url);
                    let target = url.clone();
                    let weak = weak.clone();
                    menu = menu.item(PopupMenuItem::new(label).on_click(move |_, w, cx| {
                        if let Some(view) = weak.upgrade() {
                            view.update(cx, |s, cx| s.choose_server(target.clone(), w, cx));
                        }
                    }));
                }
                let weak = weak.clone();
                menu.item(
                    PopupMenuItem::new("连接其他服务器").on_click(move |_, w, cx| {
                        if let Some(view) = weak.upgrade() {
                            view.update(cx, |s, cx| s.choose_server(String::new(), w, cx));
                        }
                    }),
                )
            })
            .into_any_element()
    }

    pub(crate) fn choose_server(
        &mut self,
        address: String,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.busy() {
            return;
        }
        if let Some(conn) = self.source.connection() {
            if conn.url != address || !matches!(self.source, Workspace::Workbench(_)) {
                open(self.desk.clone(), Destination::Connect(address), cx);
            } else if self.needs_login() && self.login.is_none() {
                self.load_login(w, cx);
            }
        } else {
            self.cancel_login(w, cx);
            self.set("address", address.clone(), w, cx);
            if !address.is_empty() {
                self.load_login(w, cx);
            }
        }
    }

    pub(super) fn sign_in_surface(&self, compact: bool, cx: &mut Context<Self>) -> AnyElement {
        let mut content = EmptyContent::new().items_stretch().text_left();
        if matches!(self.source, Workspace::Disconnected) {
            content =
                content.child(EmptyHeader::new().title(EmptyTitle::new().child("连接服务器")));
        }
        if let Some(page) = self.login.as_ref().and_then(|form| form.page.as_ref()) {
            for block in &page.blocks {
                content = content.child(self.block("login", block, compact, cx));
            }
        } else if self.login.is_some() {
            content = content.child(self.credentials("连接".into(), cx));
        } else {
            content = content.child(Label::new("需要重新验证"));
            if matches!(self.source, Workspace::Workbench(_)) {
                content = content
                    .child(
                        Button::new("reauth")
                            .primary()
                            .loading(self.busy())
                            .disabled(self.busy())
                            .label("重新验证")
                            .on_click(cx.listener(|s, _, w, cx| s.load_login(w, cx))),
                    )
                    .when(!self.busy(), |v| {
                        v.child(
                            Button::new("disconnect-expired")
                                .ghost()
                                .label("断开连接")
                                .on_click(cx.listener(|s, _, w, cx| s.disconnect(w, cx))),
                        )
                    });
            } else {
                content = content.child(
                    Button::new("return-login")
                        .label("返回工作台重新验证")
                        .on_click(cx.listener(|s, _, w, cx| s.main_page("home", w, cx))),
                );
            }
        }
        if !self.message.is_empty() && self.login.is_none() && self.source.connection().is_some() {
            content = content.child(Label::new(self.message.clone()).selectable(true));
        }
        v_flex()
            .id("login-content")
            .flex_1()
            .min_h_0()
            .overflow_y_scrollbar()
            .child(Empty::new().flex_none().min_h_full().content(content))
            .into_any_element()
    }
}

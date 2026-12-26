use super::*;

pub(crate) fn image_format(path: &str) -> Option<ImageFormat> {
    let ext = path
        .rsplit('.')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    match ext.as_str() {
        "png" => Some(ImageFormat::Png),
        "jpg" | "jpeg" => Some(ImageFormat::Jpeg),
        "gif" => Some(ImageFormat::Gif),
        "webp" => Some(ImageFormat::Webp),
        "bmp" => Some(ImageFormat::Bmp),
        "ico" => Some(ImageFormat::Ico),
        _ => None,
    }
}
pub(super) struct SavedText {
    pub(super) original: String,
    normalized: Option<String>,
}

impl SavedText {
    fn new(original: String) -> Self {
        let normalized = original
            .contains("\r\n")
            .then(|| original.replace("\r\n", "\n"));
        Self {
            original,
            normalized,
        }
    }

    fn editor_text(&self) -> &str {
        self.normalized.as_deref().unwrap_or(&self.original)
    }
}

pub(super) struct Draft {
    pub(super) text: Entity<EditorState>,
    pub(super) saved: SavedText,
    _subscription: Subscription,
}
impl Draft {
    pub(super) fn dirty(&self, cx: &App) -> bool {
        let value = self.text.read(cx).value();
        value.as_ref() != self.saved.editor_text()
    }
}
#[derive(Default)]
pub(crate) struct Documents {
    pub(super) access: Option<workspace::MaintenanceAccess>,
    pub(crate) files: ResourceTree,
    pub(crate) images: HashMap<String, std::sync::Arc<Image>>,
    pub(super) dir: String,
    pub(super) drafts: HashMap<String, Draft>,
    pub(super) resource_action: Option<(String, bool)>,
    pub(super) creating: Option<bool>,
}

impl Documents {
    pub(super) fn writable(&self, path: &str) -> bool {
        self.access
            .as_ref()
            .is_none_or(|access| access.writable(path))
    }

    pub(super) fn movable(&self, path: &str) -> bool {
        self.access
            .as_ref()
            .is_none_or(|access| access.movable(path))
    }

    pub(super) fn has_drafts(&self, cx: &App) -> bool {
        self.drafts.values().any(|draft| draft.dirty(cx))
    }

    pub(super) fn close(&mut self, tab: &str) {
        self.drafts.remove(tab);
        self.images.remove(tab);
    }
}

impl Studio {
    pub(crate) fn edit(&mut self, path: String, w: &mut Window, cx: &mut Context<Self>) {
        self.edit_at(path, None, w, cx)
    }
    pub(crate) fn edit_at(
        &mut self,
        path: String,
        line: Option<u32>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if path.ends_with('/') {
            self.documents.dir = path;
            cx.notify();
            return;
        }
        self.documents.dir = workspace::parent_dir(&path).to_owned();
        let key = format!("/{path}");
        if self.documents.drafts.contains_key(&key) || self.documents.images.contains_key(&key) {
            if let Some(d) = self.documents.drafts.get(&key) {
                d.text.update(cx, |ed, cx| {
                    if let Some(n) = line {
                        ed.set_cursor_position(input::Position::new(n.saturating_sub(1), 0), w, cx)
                    }
                    ed.focus(w, cx);
                });
            }
            self.select(key, cx);
            return;
        }
        let ws = self.source.clone();
        let file = path.clone();
        if let Some(format) = image_format(&path) {
            self.run_named(
                "正在打开图片",
                w,
                cx,
                move || ws.read_binary(&file),
                move |s, bytes, _, cx| {
                    s.documents.images.insert(
                        key.clone(),
                        std::sync::Arc::new(Image::from_bytes(format, bytes)),
                    );
                    s.select(key, cx)
                },
            );
            return;
        }
        self.run_named(
            "正在打开文件",
            w,
            cx,
            move || ws.read(&file),
            move |s, original, w, cx| {
                let saved = SavedText::new(original);
                let lang = match path.rsplit('.').next() {
                    Some("rs") => "rust",
                    Some("md") => "markdown",
                    Some("toml") => "toml",
                    Some("json") => "json",
                    Some("lua") => "lua",
                    _ => "text",
                };
                let text = cx.new(|cx| {
                    EditorState::new(w, cx)
                        .language(lang)
                        .line_number(true)
                        .folding(true)
                        .auto_close(true)
                        .smart_indent(true)
                        .default_value(saved.editor_text().to_owned())
                });
                text.update(cx, |t, cx| {
                    if let Some(n) = line {
                        t.set_cursor_position(input::Position::new(n.saturating_sub(1), 0), w, cx)
                    }
                    t.focus(w, cx);
                });
                let subscription = cx.observe(&text, |_, _, cx| cx.notify());
                s.documents.drafts.insert(
                    key.clone(),
                    Draft {
                        text,
                        saved,
                        _subscription: subscription,
                    },
                );
                s.select(key, cx)
            },
        )
    }
    pub(super) fn create(&mut self, folder: bool, w: &Window, cx: &mut Context<Self>) {
        let name = self.get("file", cx);
        let dir = self.documents.dir.clone();
        let ws = self.source.clone();
        self.run_named(
            if folder {
                "正在创建目录"
            } else {
                "正在创建文件"
            },
            w,
            cx,
            move || ws.create(&dir, &name, folder),
            move |s, _, w, cx| {
                s.documents.creating = None;
                s.set("file", String::new(), w, cx);
                s.reload(w, cx)
            },
        )
    }
    pub(super) fn save(&mut self, w: &Window, cx: &mut Context<Self>) {
        let Some(draft) = self.documents.drafts.get(&self.active) else {
            return;
        };
        if !self.documents.writable(&self.active[1..]) {
            self.message = "此文件只读".into();
            cx.notify();
            return;
        }
        let original = draft.saved.original.clone();
        let text = draft.text.read(cx).value().to_string();
        let ws = self.source.clone();
        let path = self.active.clone();
        let file = path[1..].to_owned();
        self.run_named(
            "正在保存文件",
            w,
            cx,
            move || ws.save(&file, &original, &text),
            move |s, saved, w, cx| {
                if let Some(app) = saved.app {
                    s.apply_summary(app, w, cx);
                }
                if let Some(draft) = s.documents.drafts.get_mut(&path) {
                    draft.saved = SavedText::new(saved.text);
                }
                if let Some(message) = saved.effect {
                    s.message = message.into();
                } else if path.ends_with(".json") || path.ends_with(".lua") {
                    if path.ends_with(".lua") && !s.app.is_null() {
                        s.invalidate_management("");
                    }

                    s.reload(w, cx)
                } else {
                    s.message = "已保存".into();
                }
            },
        )
    }
    pub(super) fn close(&mut self, discard: bool, w: &mut Window, cx: &mut Context<Self>) {
        if !discard
            && self
                .documents
                .drafts
                .get(&self.active)
                .is_some_and(|d| d.dirty(cx))
        {
            self.message = "草稿尚未保存".into();
            cx.notify();
            return;
        }
        self.documents.close(&self.active);
        self.tabs.retain(|t| t != &self.active);
        self.comparison = None;
        self.focused = false;
        self.message.clear();
        self.select(
            self.tabs
                .last()
                .cloned()
                .unwrap_or_else(|| self.catalog.home.clone()),
            cx,
        );
        self.load_visible(w, cx);
    }
}
#[cfg(test)]
mod tests {
    use super::SavedText;

    #[test]
    fn saved_text_preserves_original_line_endings() {
        let saved = SavedText::new("a\r\nb\nc\r".into());
        assert_eq!(saved.editor_text(), "a\nb\nc\r");
        assert_eq!(saved.original, "a\r\nb\nc\r");
        let saved = SavedText::new("b\n".into());
        assert_eq!(saved.editor_text(), "b\n");
        assert!(saved.normalized.is_none());
    }
}

use super::*;

#[derive(Default)]
pub(crate) struct ResourceTree {
    paths: Vec<String>,
    children: HashMap<String, Vec<usize>>,
}

impl ResourceTree {
    pub(super) fn new(paths: Vec<String>) -> Self {
        let mut children = HashMap::<String, Vec<usize>>::new();
        for (index, path) in paths.iter().enumerate() {
            let parent = workspace::parent_dir(path);
            if let Some(items) = children.get_mut(parent) {
                items.push(index);
            } else {
                children.insert(parent.to_owned(), vec![index]);
            }
        }
        Self { paths, children }
    }

    pub(crate) fn contains(&self, path: &str) -> bool {
        self.paths
            .binary_search_by(|p| p.as_str().cmp(path))
            .is_ok()
    }

    pub(super) fn paths(&self) -> &[String] {
        &self.paths
    }

    fn children(&self, parent: &str) -> impl Iterator<Item = &str> {
        self.children
            .get(parent)
            .into_iter()
            .flatten()
            .map(|&i| self.paths[i].as_str())
    }
}

impl Studio {
    pub(super) fn tree(&self, parent: &str, cx: &mut Context<Self>) -> Vec<SidebarMenuItem> {
        self.documents
            .files
            .children(parent)
            .map(|path| {
                let name = path[parent.len()..].trim_end_matches('/');
                let folder = path.ends_with('/');
                let item = path.to_string();
                let target = item.clone();
                let weak = cx.weak_entity();
                let movable = self.documents.movable(path);
                let maintenance = matches!(self.source, Workspace::Maintenance(_));
                let mut row = SidebarMenuItem::new(name.to_owned())
                    .id(SharedString::from(item.clone()))
                    .context_menu(move |mut menu, w, cx| {
                        for (rename, label) in [(true, "重命名"), (false, "删除")] {
                            let weak = weak.clone();
                            let target = target.clone();
                            menu = menu.item(
                                gpui_kit::component::menu::PopupMenuItem::new(label)
                                    .disabled(!movable)
                                    .on_click(move |_, w, cx| {
                                        if let Some(view) = weak.upgrade() {
                                            view.update(cx, |s, cx| {
                                                s.confirm = None;
                                                s.set(
                                                    "rename",
                                                    target
                                                        .trim_end_matches('/')
                                                        .rsplit('/')
                                                        .next()
                                                        .unwrap_or_default()
                                                        .to_string(),
                                                    w,
                                                    cx,
                                                );
                                                s.documents.resource_action =
                                                    Some((target.clone(), rename));
                                                cx.notify()
                                            })
                                        }
                                    }),
                            );
                        }
                        transfers::resource_menu(menu, &weak, &target, maintenance, w, cx)
                    })
                    .icon(if folder {
                        IconName::Folder
                    } else {
                        IconName::FileText
                    })
                    .active(if folder {
                        self.documents.dir == path
                    } else {
                        self.active.strip_prefix('/') == Some(path)
                    })
                    .on_click(cx.listener(move |s, _, w, cx| s.edit(item.clone(), w, cx)));
                if !maintenance {
                    row = transfers::drop_target(row, path, cx.weak_entity());
                }
                if folder {
                    row = row
                        .default_open(
                            self.active.trim_start_matches('/').starts_with(path)
                                || matches!(path, "backend/" | "commands/"),
                        )
                        .click_to_toggle(true)
                        .children(self.tree(path, cx));
                }
                row
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::ResourceTree;

    #[test]
    fn resource_tree_keeps_all_children_in_snapshot_order() {
        let files = [
            "docs/",
            "docs/使用说明.txt",
            "src/",
            "src/pages/",
            "src/pages/App.json",
            "src/pages/Main.lua",
            "src/说明.md",
        ]
        .map(str::to_string);
        let tree = ResourceTree::new(files.into());
        assert!(tree.contains("src/pages/Main.lua"));
        assert!(!tree.contains("src/pages/Main"));
        let all = |parent: &str| tree.children(parent).collect::<Vec<_>>();
        assert_eq!(all("docs/"), ["docs/使用说明.txt"]);
        assert_eq!(all("src/"), ["src/pages/", "src/说明.md"]);
        assert_eq!(all(""), ["docs/", "src/"]);
        assert_eq!(
            all("src/pages/"),
            ["src/pages/App.json", "src/pages/Main.lua"]
        );
    }
}

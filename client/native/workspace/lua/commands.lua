local function command(menu, id, title, keys)
    return { menu = menu, id = id, title = title, keys = keys or "" }
end

return {
    command("文件", "launcher", "快速开始", "ctrl-shift-o"),
    command("文件", "save", "保存", "ctrl-s"),
    command("文件", "edit_page", "编辑此页"),
    command("文件", "close", "关闭标签", "ctrl-w"),
    command("文件", "preferences", "偏好设置", "ctrl-,"),
    command("文件", "refresh", "刷新", "ctrl-r"),
    command("编辑", "undo", "撤销"),
    command("编辑", "redo", "重做"),
    command("编辑", "cut", "剪切"),
    command("编辑", "copy", "复制"),
    command("编辑", "paste", "粘贴"),
    command("编辑", "find", "查找"),
    command("视图", "explorer", "资源管理器", "ctrl-shift-e"),
    command("视图", "sidebar", "切换侧栏", "ctrl-b"),
    command("视图", "split_right", "左右分栏", "ctrl-shift-l"),
    command("视图", "split_down", "上下分栏", "ctrl-shift-j"),
    command("视图", "focus", "切换专注模式", "ctrl-shift-f11"),
    command("视图", "other_pane", "切换到另一栏", "ctrl-f6"),
    command("帮助", "manual", "使用手册", "f1"),
}

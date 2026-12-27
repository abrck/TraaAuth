local function command(menu, id, title, keys)
    return { menu = menu, id = id, title = title, keys = keys or "" }
end

return {
    command("文件", "refresh", "刷新", "ctrl-r"),
    command("文件", "preferences", "偏好设置", "ctrl-,"),
    command("文件", "disconnect", "断开连接"),
    command("帮助", "manual", "使用手册", "f1"),
}

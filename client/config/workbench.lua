-- 状态栏文字中的 %d 代表当前打开的标签数。字段的先后顺序就是显示顺序。
return {
    status = "已打开 %d",
    indicators = { "position", "encoding", "lineEnding", "language" },
}

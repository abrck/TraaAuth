# 自定义页面目录

在此目录下创建 `.tsx`、`.jsx` 或 `.html` 文件，桌面端会自动在当前软件的侧栏加载并在受限沙箱中热运行。

支持的顶部元数据注解：

```tsx
// @title 代理看板
// @icon sparkles
// @description 自定义业务统计视图
// @replace overview
```

- 省略 `@replace`：在侧栏「自定义页面」分组新增独立页面。
- 设置 `@replace overview|licenses|sessions|devices`：优先展示本自定义页面替代对应内置页（随时可一键切回内置原页）。
- 沙箱中通过 `window.traa.invoke(action, input)` / `window.traa.run(input)` 安全调用当前软件的 Lua 业务，无法接触管理令牌或跨软件数据。

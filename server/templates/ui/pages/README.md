# 软件页面目录

此目录下的每个 `.tsx`、`.jsx` 或 `.html` 文件都会直接作为当前软件的侧栏页面运行，保存即热刷新生效；删除文件则自动从侧栏移除。

## 顶部页面元数据（可选）

```tsx
// @title 我的页面
// @icon sparkles
// @order 70
// @perm licenses
```

- `@title`：侧栏显示名称（默认使用文件名）
- `@icon`：Lucide 图标名（如 `layout-dashboard`、`key-round`、`users`、`cpu`、`file-text`、`settings`、`sparkles`）
- `@order`：侧栏排序权重（数字越小越靠前，默认 `100`；内置模板区间：`10~40` 核心业务、`100` 自定义页面、`200~230` 资源/数据/操作记录/运行诊断、`900` 软件设置）
- `@perm`：可选权限过滤（`licenses` / `sessions` / `settings` / `resources` / `licenses_or_sessions`）

## 内置模块与能力

- `react`：React 19 与 Hooks
- `@traa/ui`：官方 shadcn/ui 组件与 `useTraa()` 宿主桥接
- `lucide-react`：图标库
- `recharts`：图表组件
- 相对路径导入：支持从 `../components/*`、`../lib/*` 或 `.css` / `.json` 导入项目内共享模块
- 所有页面均运行在严格隔离的 `sandbox="allow-scripts allow-forms"` 沙箱中，仅通过 `useTraa()` / `window.traa` 访问当前软件作用域。

# Client Rules (`client/`)

前端子树专属约束；全项目原则见 [../AGENTS.md](../AGENTS.md)。`window.traaHost` 隔离、Zustand 细粒度选择器与 `Sheet` 限制由 `python3 scripts/check_repo.py` 机械检查。

- **官方组件与克制界面**：基础控件统一使用 `src/renderer/src/components/ui/` 中的官方 `shadcn/ui`（`radix-rhea` + `neutral`），保持间距融合统一，去除多余说明性文案。
- **交互层次**：表单与详情用居中 `Dialog` 或行内展开；启停/删除等状态动作统一归右键菜单与行尾三点菜单，软件设置归入软件项右键弹窗；控件位置严格匹配作用范围（单页操作放画布内、整页筛选放顶层）。
- **双端与安全**：宿主差异收拢于 `src/renderer/src/host/`（`HostAdapter`）；Electron 保持 `contextIsolation` + `sandbox` + `safeStorage`，WebUI 走同源 `HttpOnly` Cookie，业务页隔离在 `sandbox="allow-scripts allow-forms"` iframe 内通过 `useTraa()` 通信。
- **类型边界**：信任同进程 TypeScript 静态类型，仅在外部 I/O（HTTP / IPC / 文件 / 用户输入）做运行时校验。
- **验证**：`cd client && npm run typecheck && npm test && npm run build`（含 WebUI 补跑 `npm run build:web`）。

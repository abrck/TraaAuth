---
name: code-simplifier
description: >-
  Simplify overly complex code, split oversized files by cohesive responsibility,
  and eliminate dead code, speculative defenses, and redundant wrappers without
  sacrificing readability. Use when cleaning up modules, refactoring files, or
  reviewing diffs for unnecessary complexity.
---

# Code Simplifier（代码简化与去冗余）

> 提炼自 `anthropics/claude-plugins-official`（`code-simplifier` 与 `pr-review-toolkit`）。

## 核心原则

1. **清晰显式 > 炫技紧凑**：绝不为了“行数更少”写晦涩的一行流或过度抽象；优先让普通开源贡献者一眼看懂主流程。
2. **只做有净收益的拆解**：
   - 超过 400~500 行的巨型文件按**业务内聚职责**拆分（如状态、API、弹窗表单、列表视图）。
   - 禁止机械拆碎成大量 20 行透传文件（那只是把复杂度转移到跳转成本上）。
3. **反过度防御**：删除只针对极低概率假设的防御分支、无用状态机、重复校验（仅在系统信任边界校验一次）以及复述代码字面意思的废话注释。

## 简化检查清单

- **控制流**：用早返回（guard clauses）展平深层嵌套；禁止嵌套三元表达式，改用清晰 `if/else` 或映射表。
- **死代码与冗余**：清理未引用的导出、废弃兼容分支、重复工具函数、冗余第三方依赖。
- **状态归属（React / Zustand / Lua）**：凡能从服务端数据或现有状态直接推导的值，禁止再建独立 `useState` / store 字段同步维护。
- **错误处理**：保留清晰可定位的错误原因，删掉吞错误或无意义重抛的 `try/catch` / `pcall` 包装。
- **类型与命名**：显式标注公共接口入参/返回值类型；统一全仓术语，避免同一概念多种命名。

## 执行与验证

1. 默认聚焦当前重构切片涉及的文件，不做无关文件的全仓格式化。
2. 纯清理任务不得悄悄改变外部契约；若属破坏性重构，须严格对照已确认的 `refactor-plan`。
3. 每次简化完成后，运行最小覆盖验证：
   - 前端：`cd client && npm run typecheck && npm test`
   - 服务端/Lua：`make lua-lint`（修改服务端核心时补充对应 `server/tests/live.sh` 套件）
   - 仅当检查全部通过且 `git diff` 自审无冗余改动后，才算完成。

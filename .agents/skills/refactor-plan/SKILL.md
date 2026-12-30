---
name: refactor-plan
description: >-
  Break large or breaking architectural refactors into small, ordered,
  independently verifiable slices. Use after an architecture direction is chosen
  and before making multi-file or breaking changes.
---

# Refactor Plan（破坏性重构分步规划）

> 提炼自 `obra/superpowers`（`writing-plans`、`executing-plans` 与验证闭环）。

## 核心原则

1. **禁止“一锅端重写”**：哪怕允许破坏性升级，也必须拆成可逐个编译、测试、提交的垂直切片（每片聚焦单一架构目标），确保仓库随时可回滚、可验证。
2. **先砍后建、先核后边**：
   - 先建立/收敛新的统一核心与清晰契约，再迁移调用方，最后成片删除旧实现与过渡代码（绝不长期保留新旧两套并存）。
   - 同步更新契约文档与 `AGENTS.md`，避免旧文档误导后续开发。
3. **验证先于收尾**：没有真实构建或测试通过证据，不允许标记切片完成。

## 规划模板（每个切片必须写清）

```markdown
### Slice N：<简短目标>
- **架构变化**：删什么 / 合并什么 / 新边界是什么
- **涉及范围**：精确到目录或关键文件
- **破坏性影响**：协议 / 数据结构 / 扩展 API / 构建命令变化
- **验收标准**：必须通过的具体命令与真实运行核对项
- **回滚点**：独立 commit 边界
```

## 执行节奏

1. 产出完整分阶段计划，向用户确认切片顺序与破坏性范围。
2. 每次只执行 1 个切片（或互不重叠的并行切片）。
3. 切片完成后立刻跑对应验证 + `code-simplifier` 自审，再进入下一片。
4. 全部切片完成后做一次全仓清理与端到端回归，再收口交付。

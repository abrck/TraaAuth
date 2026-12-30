---
name: architecture-audit
description: >-
  Audit modules, boundaries, and abstractions to expose over-engineering, shallow
  pass-through layers, and duplicated responsibilities. Use before any structural
  refactor, architecture redesign, or major simplification task.
---

# Architecture Audit（架构审计与去过度设计）

> 提炼自 `mattpocock/skills`（Deep Modules / Deletion Test）与 `obra/superpowers`（Brainstorming）。

## 核心原则

1. **深模块优先（Deep Modules）**：好模块用极简接口隐藏复杂内部逻辑；如果一个模块/抽象层的接口几乎和实现一样复杂，或只是透传调用，它就是**浅模块（Shallow Module）**，应合并或删除。
2. **删除测试（Deletion Test）**：审视任意一层抽象、配置、缓存、构建脚本或目录时，先问：*“如果直接删掉它，或者把它合并进单一核心，系统复杂度是下降还是上升？”*
3. **TraaAuth 不可妥协的边界**：
   - **保留核心差异化（完全可编辑）**：每款软件拥有独立、完整、**100% 可编辑且保存即热生效**的前端页面（`ui/`）与后端业务 Lua（`backend/`、`config/`），绝不把业务逻辑锁死进不可编辑的内置黑盒。减肥的方向是**给运行时沉淀极简强力的基础设施原语、大幅精简模板样板代码与平台胶水层**，让用户点开每款软件的项目时真正看得懂、改得动。
   - **保留双端与技术栈**：Electron + WebUI 双端共用单一宿主适配层；Tarantool + LuaJIT 服务端与 C11 SDK 协议边界保持清晰。

## 执行步骤

1. **只读扫描（禁止在此阶段改代码）**：
   - 统计目标子系统的文件数、行数、最大单文件与跨模块依赖方向。
   - 标出所有超过 500 行的“上帝文件”、并行维护的双套路径、以及仅做透传的薄包装层。
2. **逐项做删除与合并评估**：
   - 区分「**平台内置能力**（一处维护、全量升级）」与「**用户扩展面**（最小钩子/覆盖契约）」。
   - 识别为假设性未来需求设计的冗余抽象、配置项与状态同步补丁。
3. **输出 2~3 个备选架构方案**：
   - 明确标出每个方案的：删减规模、破坏性边界、对用户二次开发体验的影响、维护成本与推荐理由。
   - 涉及破坏性架构变更时，必须先获得用户确认，再进入 `refactor-plan`。

## 交付物格式

- **复杂度热点清单**（附具体文件路径、行数、核心病灶）
- **保留 vs 删除/重构边界表**
- **目标架构图（Mermaid）与推荐方案**

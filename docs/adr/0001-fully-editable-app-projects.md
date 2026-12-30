# ADR-0001：坚持每款软件完全可编辑，并以清晰原语控制复杂度

- **状态**：已采纳
- **日期**：2026-12

## 背景

在线软件授权系统的业务形态差异极大：不同软件在发卡规则、账密/单码混合策略、解绑扣时、云变量、自定义管理看板乃至终端 RPC 交互上各有定制诉求。传统方案通常走两条路：

1. **写死后台 + 堆砌配置开关**：配置项很快膨胀到难以维护，依然无法覆盖个性化业务流程。
2. **重型插件市场 / 编译部署流程**：开发者写一个小改动的成本极高，需要配置构建链、打包插件、重启服务端。

TraaAuth 选择了第三条路：让**每款软件在创建时拥有一套完整独立的项目**（`config.lua`、`backend/*.lua`、`ui/pages/*.tsx|html`、`resources/`），并支持在工作区资源管理器内直接编辑、保存即热刷新生效。

## 决策

1. **每款软件独立拥有完整项目副本**
   - 创建软件时，服务端将 `server/templates/` 复制到 `server/resources/<软件 ID>/`。
   - 模板变更只影响此后新创建的软件，绝不自动覆盖或迁移已有软件的定制代码。
2. **合并冗余配置与页面协议，收敛核心原语**
   - 将原拆分的 `config/settings.lua` 与 `config/policy.lua` 合并为项目根目录单一 [`config.lua`](../../server/templates/config.lua)，只暴露 `defaults`、`settings(value, previous)`、`before_manage(ctx)` 三个清晰钩子。
   - 废弃历史上的 JSON 布局协议、`@replace` 页面覆盖机制与强制 `run` 预览契约；`ui/pages/` 下的每个 `.tsx` / `.jsx` / `.html` 文件即是一个可直接编辑运行的页面，靠 `@title`/`@icon`/`@order`/`@perm` 注释声明元数据。
3. **沙箱双保险控制可编辑带来的风险**
   - **后端 Lua 沙箱**（`server/src/core/runtime.lua` + `sandbox.lua`）：所有业务运行在独立 Tarantool 事务与指令/内存预算内，保存前先在候选文件表试装，失败返回 `422` 并保留上一个可用实例。
   - **前端页面沙箱**（`client/src/sandbox/`）：业务页面运行在 `sandbox="allow-scripts allow-forms"` iframe 中，仅通过 `useTraa()` / `window.traa` 受控 RPC 访问当前软件作用域，切走即销毁，无法接触凭据或跨软件数据。

## 影响与权衡

- **收益**：软件作者可以在 5 分钟内新增自定义统计动作、改写发卡规则或新增 React 业务页面并实时生效；新贡献者只需理解 `config.lua`、`backend/main.lua`、`ui/pages/` 三个核心入口即可上手。
- **代价**：已有软件不会自动获得后续模板的新功能，需要作者按需参考新模板手动合入；同时服务端核心必须严格维护 `ctx` 原语与 `useTraa()` 桥接契约的稳定性。

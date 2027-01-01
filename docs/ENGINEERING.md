# 工程取舍

改代码时先看[源码入口和验证范围](DEVELOPING.md)。这里记录会影响用户数据或运行结果的工程取舍；核心架构决策另见 [`docs/adr/`](adr/0001-fully-editable-app-projects.md)，全局工程红线见 [AGENTS.md](../AGENTS.md)。

[全项目架构](ARCHITECTURE.md)说明每类源码的归属和回退方法。

## 为什么每款软件保留一份项目

管理员可以在运行中修改页面、配置和 Lua 规则。升级时把当前模板复制到所有软件，会覆盖这些定制。

[创建项目](../server/src/engine/workspace.lua)时复制模板。之后按软件 ID 加载自己的项目。保存前核对原文和依赖，校验失败时保留上次可用实例。验证时先创建 A，再改模板、创建 B，确认 A 不受影响。详见 [ADR-0001](adr/0001-fully-editable-app-projects.md)。

[项目隔离测试](../server/tests/projects.lua) · [升级前检查](RELEASE.md#升级前检查)

## 窗口、数据和连接各归谁

| 问题 | 做法 | 验证入口 |
| --- | --- | --- |
| 两台服务器有同名软件 | 同一窗口一次连接一台服务器，切换服务器替换当前连接；按服务器与软件 ID 隔离工作区。草稿、选择和页面过滤跟随业务标识 | [全局状态](../client/src/renderer/src/store/useAppStore.ts) |
| 桌面端与 WebUI 宿主差异 | 统一收拢到 `HostAdapter`，业务层禁止散落探测 `window.traaHost`；详见 [ADR-0003](adr/0003-unified-host-adapter-for-electron-and-web.md) | [宿主适配](../client/src/renderer/src/host/types.ts) |
| 服务器响应晚于窗口切换 | 通过 `HostAdapter` 与 RESTful 客户端严格校验 `traaauth/2` 响应，软件作用域由路径 `:id` 显式隔离 | [协议客户端](../client/src/renderer/src/lib/api/http.ts) |
| 表格翻页后行号改变 | 勾选与详情按卡密/记录业务标识关联，不按行索引绑定 | [卡密管理](../server/templates/ui/pages/licenses.tsx) |
| 页面沙箱安全与热更新 | 业务页面运行在严格隔离的 `sandbox="allow-scripts allow-forms"` iframe 中，仅通过 `useTraa()` / `window.traa` 访问当前软件作用域，切走即销毁 | [页面沙箱宿主](../client/src/renderer/src/pages/software/SoftwarePageView.tsx) · [沙箱运行时](../client/src/sandbox/runtime.tsx) |
| 业务异常含敏感信息 | 公开响应、软件诊断和服务器日志分别控制可见内容 | [错误记录](../server/src/storage/audit.lua) · [诊断测试](../server/tests/diagnostics.lua) |

## 为什么授权判断只在 Lua 业务里

每款软件可以有不同的卡密、账密和解绑策略。若桌面、终端和核心各做一次判定，更改策略就需要同步发布多个程序。

[核心](../server/src/engine/runtime.lua)负责事务、沙箱限额、作用域和资源生命周期。[业务入口](../server/templates/backend/main.lua)注册管理与终端操作并声明 `permissions`，SDK 负责连接、确认与心跳续验。详见 [ADR-0002](adr/0002-restful-management-api-and-declarative-permissions.md) 与 [ADR-0004](adr/0004-unified-identity-and-entitlement-model.md)。

接口变更时，同步核对[协议](../server/API.md)与 [C11 SDK](../sdk/c/README.md)。

## 为什么按卡索引活动

单卡视图沿用全局游标时，即使只有一条命中，也要经过无关卡的所有存储页。模板在同一事务里写入关联键，键的值只指向原记录，查询按卡分页再批量读取原记录。

[业务联调](../server/tests/management.lua)在临时库里建立 100 个在线会话。按第 100 张卡读会话，从两次管理调用降为一次。另一个临时软件创建 10,000 张未激活卡，验证概览实时聚合与精确搜索。

## 实时通信参考

历史回环测试使用 Tarantool 3.9 临时空库与多客户端并发长连接，用于验证服务端加密帧批处理与事务吞吐能力；测试未注入网络延迟，不作为公网时延或并发上限承诺。

## 设计参考

下列链接固定到参考版本。具体实现以仓库锁定的依赖和当前源码为准。

- [Zedis 的视图边界][views]和[诊断设计][diagnostics]用于区分连接、展示和日志职责。
- [PostHog 的模块边界][scope]和 [Sentry 的查询实践][queries]用于核对接口范围及按批读取的成本。
- [Argus 的测量方法][performance]用于核对同条件对照测量。

[views]: https://github.com/vicanso/zedis/blob/3813c77e17331c1c78fad9383a07e0f017c653a6/docs/adr/0010-views-do-not-speak-redis-and-the-browser-still-does.md
[diagnostics]: https://github.com/vicanso/zedis/blob/3813c77e17331c1c78fad9383a07e0f017c653a6/docs/adr/0019-a-troubleshooting-report-reads-the-server-once-and-keeps-no-values.md
[scope]: https://github.com/PostHog/posthog/blob/91bf421c3992a75773e7b2a5194978f76b57fa22/products/architecture.md
[queries]: https://github.com/getsentry/sentry/blob/76497ba7c7069e393e3a049c6d468f7e8aafd46f/.agents/skills/django-queries/SKILL.md
[performance]: https://github.com/Ray-lea/Argus/blob/ba6eb76d79d1e57e1ac72b8105a07c55b1237c76/docs/development/performance.md

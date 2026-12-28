# 工程取舍

改代码时先看[源码入口和验证范围](DEVELOPING.md)。这里说明几项会影响用户数据或运行结果的决定。工程要求见[根目录规范](../AGENTS.md)。

[全项目架构](ARCHITECTURE.md)说明每类源码的归属和回退方法。

## 为什么每款软件保留一份项目

管理员可以在运行中修改页面和 Lua 规则。升级时把当前模板复制到所有软件，会覆盖这些定制。

[创建项目](../server/src/core/projects.lua)时复制模板。之后按软件 ID 加载自己的项目。保存前核对原文和依赖，校验失败时保留上次可用实例。验证时先创建 A，再改模板、创建 B，确认 A 不受影响。

[项目隔离测试](../server/tests/projects.lua) · [升级与修复](NATIVE.md#升级与修复)

## 窗口、数据和连接各归谁

| 问题 | 做法 | 验证入口 |
| --- | --- | --- |
| 两台服务器有同名软件 | 同一窗口一次连接一台服务器，切换服务器替换当前连接；按服务器与软件 ID 隔离工作区。草稿、选择和回调跟随业务标识 | [窗口联调](../client/src/live.rs) |
| 服务器响应晚于窗口切换 | 宿主在后台处理网络和文件，校验响应后只更新对应工作区 | [管理连接](../client/src/remote.rs) |
| 表格翻页后行号改变 | 选择按行标识保留。行操作只绑定当前行标识 | [表格](../client/src/studio/table.rs) |
| 界面频繁刷新 | 加载时整理分组菜单与导航，建立资源索引。数据请求按签名去重，渲染读取现成数据 | [资源工作区](../client/src/studio/explorer.rs) · [页面与命令](../client/src/catalog.rs) |
| 业务异常含敏感信息 | 公开响应、软件诊断和服务器日志分别控制可见内容 | [错误记录](../server/src/core/events.lua) · [诊断测试](../server/tests/diagnostics.lua) |

## 为什么授权判断只在 Lua 业务里

每款软件可以有不同的卡密和解绑策略。若桌面、终端和核心各做一次判定，更改策略就需要同步发布多个程序。

[核心](../server/src/core/runtime.lua)负责事务、作用域和资源生命周期。[业务入口](../server/templates/backend/main.lua)注册管理与终端操作，SDK 负责连接、确认和回调。

接口变更时，同步核对[协议](../server/API.md)、[C11](../sdk/c/README.md) 和 [Lua](LUA-SDK.md) 两套接入端。

## 为什么按卡索引活动

单卡视图沿用全局游标时，即使只有一条命中，也要经过无关卡的所有存储页。新模板在同一事务里写入关联键，键的值只指向原记录。每次续期多更新一个限时键，审计轮转时同步清理旧关联。查询按卡分页，再批量读取原记录。全局审计查询跳过索引区。

[业务联调](../server/tests/management.lua)在临时库里建立 100 个在线会话。按第 100 张卡读会话和审计，每类从两次管理调用降为一次。另一个临时软件创建 10,000 张未激活卡，概览管理调用从 100 次降为 25 次。每次仍读取最多 20 条一页的存储批次，概览按页累加。这些数字衡量请求次数，不代表端到端耗时。

## 实时通信测量

历史回环测试使用 Tarantool 3.9 临时空库。32 个 Lua SDK 客户端各保持一条 TraaAuth/3 连接，每秒发 30 个帧请求，持续 8 秒。每个客户端每秒同时触发一次射击事件，由服务端下发调用，管理端按调用 ID 查回执。

最后一轮共 7,680 个帧请求全部成功。两种武器各触发 128 次，256 个回执与目标会话和调用 ID 一致。单连接峰值有 3 个请求在途，结束时为 0，32 个会话正常退出。

| 同一轮观测 | P50 上界 | P95 上界 |
| --- | ---: | ---: |
| 计划发帧到实际发送 | 4.2 ms | 9.8 ms |
| 发出帧到收到响应 | 10.7 ms | 49.4 ms |
| 发出射击请求到执行终端回调 | 37.5 ms | 81.4 ms |
| 发出射击请求到管理端查到回执 | 151.4 ms | 190.2 ms |

30 FPS 每帧约 33.3 ms。该轮响应 P95 上界为 49.4 ms，前两轮分别为 79.9 ms 和 153.1 ms。**不要让每一帧同步等待授权响应。**

另一次测量中，射击到服务端开始处理回执、开始处理到管理端查到结果的 P95 上界分别为 120.3 ms 和 139.8 ms。端到端为 182.2 ms。分段分位数不能直接相加。

测试未注入网络延迟。管理端查到结果的时间包含 HTTP 请求、查询间隔和调度开销。这些历史数据不足以推算公网时延、稳定并发上限或长期可靠性。

## 设计参考

下列链接固定到参考版本。具体实现以仓库锁定的依赖和当前源码为准。

- [GPUI Kit 组件约定][kit]与[窗口测试][a11y]用于核对组件组合、焦点和可访问性。
- [Zedis 的视图边界][views]和[诊断设计][diagnostics]用于区分连接、展示和日志职责。
- [PostHog 的模块边界][scope]和 [Sentry 的查询实践][queries]用于核对接口范围及按批读取的成本。
- [Zed 的工作区实现][workspace]和 [Argus 的测量方法][performance]用于核对窗口生命周期和同条件对照。

[kit]: https://github.com/longbridge/gpui-kit/blob/cdd12bfc3f744a39e615bf3cc522c8b8fdf63254/skills/gpui-kit/references/coding-guides.md
[a11y]: https://github.com/longbridge/gpui-kit/blob/cdd12bfc3f744a39e615bf3cc522c8b8fdf63254/docs/ACCESSIBILITY-UI-TESTING.md
[views]: https://github.com/vicanso/zedis/blob/3813c77e17331c1c78fad9383a07e0f017c653a6/docs/adr/0010-views-do-not-speak-redis-and-the-browser-still-does.md
[diagnostics]: https://github.com/vicanso/zedis/blob/3813c77e17331c1c78fad9383a07e0f017c653a6/docs/adr/0019-a-troubleshooting-report-reads-the-server-once-and-keeps-no-values.md
[scope]: https://github.com/PostHog/posthog/blob/91bf421c3992a75773e7b2a5194978f76b57fa22/products/architecture.md
[queries]: https://github.com/getsentry/sentry/blob/76497ba7c7069e393e3a049c6d468f7e8aafd46f/.agents/skills/django-queries/SKILL.md
[workspace]: https://github.com/zed-industries/zed/blob/424843ec7fd80495be12ed3d7daaa4f4dbc4dacf/crates/workspace/src/workspace.rs
[performance]: https://github.com/Ray-lea/Argus/blob/ba6eb76d79d1e57e1ac72b8105a07c55b1237c76/docs/development/performance.md

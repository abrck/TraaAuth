# ADR-0005：纯在线防破解体系、可靠 Webhook 投递、原生二级索引与安全审计

> 注：本记录保留历史决策背景。后续精简已移除 Webhook 投递队列、`backend/vault.lua`、Lua SDK（`sdk/lua/`）与 Recharts 预置，模板公开防破解原语收敛为 `backend/shield.lua`，详情以当前源码与文档为准。

- **状态**：已采纳
- **日期**：2026-12

## 背景

随着 TraaAuth 确立「纯在线实时网络验证 + 每款软件完全可编辑」的架构基线，生产实践与代码审视暴露出四类核心短板：

1. **授权校验易被客户端单点绕过，且传统严格指纹误伤合法用户**：仅靠 `traa_authorized()` 返回布尔值容易被逆向工程师直接 Patch 跳转分支；固定单字符串硬件 ID 在用户更换硬盘或重装部件后容易触发误封；客户端缺少环境风控、运行期完整性挑战与服务端拆分执行支撑。
2. **Webhook 投递缺少持久化队列与 SSRF 防护**：原有异步 fiber 发后即忘，对端瞬时故障或服务重启即丢事件，且未对回环、私网、链路本地与 DNS Rebinding 目标做拦截。
3. **业务检索依赖手工伪索引**：卡密按归属用户查询使用 `u_lic:<owner>:<id>` 伪索引键，既污染普通 KV 前缀空间，也缺少统一的原子二级索引原语支持 `owner` 与 `card_type` 等维度的高效分页。
4. **运维日志与安全审计混排、前端首屏包体积过大**：关键认证与权限变更容易被普通运行日志冲刷；管理端单一主 bundle 超过 3–5 MiB，拖慢 WebUI 首屏加载。

## 决策

### 1. 纯在线防破解纵深防御（不引入任何离线授权）

严格保持纯在线定位，绝不增加离线签名租约或本地时钟防篡改逻辑，将所有安全策略沉淀为每款软件可自由定制的模板与 SDK 原语：

- **加权模糊硬件指纹（[`backend/shield.lua`](../../server/templates/backend/shield.lua)）**：
  - 支持终端上报结构化 `device_factors`（`board=30`、`cpu=20`、`disk=25`、`machine_guid=25`、`tpm=30`），服务端统一 SHA-256 归一化存储于卡密 `device_profiles`。
  - 要求至少 2 个公共维度参与计分；加权相似度达到 `fuzzy_device_threshold`（默认 `0.7`，可配 `0.5–1.0`）即复用既有绑定设备并合并画像，未传 `device_factors` 时自动回退到精确 `device` 字符串匹配。
- **环境风控与心跳远程完整性证明**：
  - `config.lua` 新增 `block_vm`、`block_debugger`、`require_attestation`、`attestation_action`（`disconnect` / `degrade`）、`attest_secret`、`attest_digests`（最多 8 项）、`attest_probes`（最多 32 项 `{ offset, length, digest }`）与 `vault_secret`。
  - 开启 `require_attestation` 时，心跳推送附带随机挑战；配置 `attest_probes` 时随机抽检区间并下发 `offset`/`length`，终端通过 `confirm.attest_proof` 回传 HMAC-SHA256 证明（支持 `HMAC(secret, nonce)`、`HMAC(secret, nonce:digest)` 或区间抽检 `HMAC(secret, nonce:offset:length:digest)` 常量时间比对）。
  - 失败处置支持两种策略：`disconnect` 通过宿主 `ctx.live.delete(key, true)` 在 403 事务回滚后立即清理在线槽位并踢下线；`degrade` 返回 200 保持在线但静默标脏会话（`tainted = true`），提高逆向定位校验点的成本。
- **可编辑动态密钥库与拆分执行（原 `backend/vault.lua`，已随精简移除）**：
  - 提供 `public.fetch_secret`（按 `scope` 与可选 `ent:` 权益动态派生会话密钥，永不落盘）与 `public.compute`（将关键参数派生/计算留在服务端）；对已标脏会话静默返回 200 与不可用伪密钥或降级计算结果。
  - 宿主运行时提供 `ctx.hmac_sha256(key, text)` 与 `ctx.live.delete(key, on_reject?)` 原语。
- **C11 与 Lua SDK 协同加固**：
  - C11 新增防破解原语（原 `shield.h`，现并入 [`crypto.h`](../../sdk/c/include/traaauth/crypto.h) 与 [`client.h`](../../sdk/c/include/traaauth/client.h)）：`traa_cleanse`、`traa_unmask_key`、`traa_hash_region`、`traa_hmac_sha256_hex`，以及 [`fingerprint.h`](../../sdk/c/include/traaauth/fingerprint.h)（跨平台采集含 `tpm` 的硬件因子与 VM/调试器/Hook 信号，本地 SHA-256 哈希后通过 `traa_login_with_profile` 登录），提供 `on_attest` / `on_attest_range` 回调及 `traa_preauth_call`/`traa_authenticate`/`traa_login_password`/`traa_login_token`/`traa_login_anonymous` 封装（示例见 `examples/account.c`）。
  - Lua SDK 新增 `sdk.hmac_sha256_hex`、`options.on_attest(nonce, tag, attest)`、`client.login(key, device, extra)` 及 `client.preauth`/`authenticate`/`register`/`claim_license`/`renew_license`/`self_unbind`/`change_password`/`cloud_config`/`login_password`/`login_token`/`login_anonymous` 封装（示例见 `sdk/lua/account.lua`）。

### 2. Webhook 持久化重试队列与出站 SSRF 防护（原 `core/webhooks.lua`，已移除）

- 新增 Tarantool `webhook_deliveries` 持久化空间（含 `by_hook`、`by_app`、`by_retry` 索引），单软件最多保留 200 条记录。
- 后台 worker 按 `5s → 30s → 120s → 600s` 退避最多重试 5 次；新增 `GET /api/apps/:id/webhooks/:wid/deliveries` 与 `POST /api/apps/:id/webhooks/:wid/deliveries/:did/replay`，并在模板「软件设置 → Webhook」中提供投递记录抽屉与一键重放。
- 创建、更新与出站投递前执行 URL 校验与 DNS 解析复检，禁用 HTTP 自动重定向（`follow_location = false`），默认阻断回环、私网、IPv6 ULA/链路本地与云元数据地址（私网联调可通过环境变量 `TRAAUTH_WEBHOOK_ALLOW_PRIVATE=1` 显式放行）。

### 3. Tarantool 原生二级索引与独立安全审计

- **原生二级索引（[`core/data.lua`](../../server/src/core/data.lua)）**：新增 `application_index` 空间（主键 `(app_id, index_name, index_key, doc_key)` + 反查索引 `by_doc`），暴露 `ctx.data.index_put`、`index_delete`、`index_clear_doc` 与 `index_query`（支持精确与前缀游标分页）。默认模板全面迁移至 `owner`、`card_type` 与 `bound_license` 原生索引，彻底移除旧 `u_lic:` 伪索引与设备列表 2000 卡线性扫描。
- **Lua 沙箱全局补丁隔离（[`core/sandbox.lua`](../../server/src/core/sandbox.lua)）**：停止在模块加载期全局覆写宿主 `string.*` 与 `table.concat`，改为仅在 `limited_with` 受限业务调用期临时替换并在退出/中止时无条件恢复原生函数，消除对服务端核心代码的全局副作用。
- **独立安全审计（[`core/events.lua`](../../server/src/core/events.lua)）**：新增 `security_audit` 空间（上限 10,000 条，含 `by_category` 与 `by_actor` 索引）与 `GET /api/system/audit`（支持 `category`/`actor`/`from`/`to`/`limit` 筛选），分类记录 `auth`、`admin`、`api_key`、`app`、`webhook`、`system` 等敏感事件，并在管理端「设置 → 日志」提供「运行日志 / 安全审计」双视图、时间范围预设与 CSV/JSON 导出。
- **前端按需拆包**：对重型页面与弹窗采用 `React.lazy` 懒加载，配置 Vite `manualChunks` 拆分 CodeMirror、Recharts、Sucrase 与 Lucide，将首屏入口体积压缩至约 125–220 kB。

## 影响与权衡

- **收益**：在不违背纯在线原则与每款软件 100% 可编辑契约的前提下，构建了从终端采集/拆片到服务端动态密钥与静默降级的完整防破解闭环；Webhook 具备抗重启与抗 SSRF 的生产级可靠性；业务查询摆脱手工伪索引，安全审计独立可追溯。
- **代价与约束**：
  - 开启心跳完整性校验或更改 `attest_*` 配置会触发在线会话重连；动态密钥与拆分执行模板默认提供参考实现，具体敏感算法与权益边界仍由各软件作者在 `backend/vault.lua` 中按业务定制。
  - 已有老软件项目保持文件独立不受影响，如需升级至原生索引或防破解模块，需按新版模板更新其项目脚本并重建 `owner` / `card_type` 索引。

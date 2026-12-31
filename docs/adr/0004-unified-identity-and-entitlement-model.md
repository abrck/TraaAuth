# ADR-0004：统一身份与授权模型、正交策略配置及 AuthN/AuthZ 分离

> 注：本记录保留历史决策背景。后续演进已：① 将 `self_unbind` 并入 `unbind`，续期严格按 `card_type_id` 校验，在线通道仅保留 `verify` 心跳与 `closed` 终态控制帧；② 引入显式 `seat_mode`（`node_locked` / `floating` / `unlimited`）与团队共享成员（`members` / `max_users`）；③ **移除软件级全局互斥 `auth_mode` 与 `@requires` 页面条件隐藏**，改为每款软件默认同时支持卡密直登与账号密码登录，将「仅限账号使用（`require_user`）」下沉到卡种与单张卡密层，彻底消除切换模式导致的死锁与强踢会话问题。当前实现以 [server/API.md](../../server/API.md) 与源码为准。

- **状态**：已采纳（2026-12-31 演进修订：移除软件级 `auth_mode`，下沉为卡种/授权级 `require_user` 与显式 `seat_mode`）
- **日期**：2026-12

## 背景

在早期模板实现中，为了同时覆盖单码（卡密）、账密充值与免费试用场景，配置与数据模型逐渐演化出多处分裂：

1. **配置开关相互耦合且语义重叠**：`auth_mode`（`license` / `account` / `hybrid`）、`free_mode`、`verify_device`、`allow_register`、`register_require_key` 五个开关交叉影响，例如开启 `free_mode` 会隐式覆盖认证与设备校验，`account` 与 `hybrid` 之间又有大量分支重复。
2. **双套授权实体导致逻辑分叉**：`license:<id>` 与 `user:<uname>` 各自维护有效期、冻结/封禁状态、绑定设备、并发会话上限、`tier`/`entitlements` 和解绑次数，管理端不得不并行维护 `freeze`/`thaw`/`unbind` 与 `user_freeze`/`user_thaw`/`user_unbind` 两套动作，且单用户无法同时持有多个不同规格或不同到期时间的授权。
3. **AuthN 与 AuthZ 耦合阻断自助操作**：终端在账号过期、名下尚无有效授权或绑定设备数已满时无法通过 `login` 建立会话，导致用户既无法查看自己名下的授权列表，也无法在登录前自助认领新卡、为指定授权续期或解绑旧设备。
4. **充值叠加缺乏规格约束**：旧版 `public.redeem` 直接将任意卡密时长叠加到账号上，存在用低价/低规格卡为高规格或多席位授权续期的「白嫖」漏洞；同时交易回滚机制会连同失败计数一起撤销，业务层缺少 4xx 拒绝后仍可持久化的防爆破原语。

## 决策

1. **确立单一授权真源：`User`（纯身份）`1 ── 0..N` `License`（唯一授权载体）**
   - `user:<uname>` 收敛为纯身份记录（用户名、PBKDF2 密码哈希与盐值、封禁状态 `banned`、`token_version`、最近登录信息与备注），不再承载有效期、设备列表、并发数或权益字段。
   - `license:<id>` 成为全系统唯一的授权与设备绑定载体，规格与功能权益（`entitlements`）统一以所属卡种（`card_type_id`）为单一来源，通过可选字段 `owner` 与 Tarantool 原生二级索引 `owner` 关联至用户（卡密直登时 `owner` 为 `nil`）。
   - 管理侧新增 `user_detail` 与卡密 `owner` 归属调整能力，移除冗余的 `user_freeze`、`user_thaw`、`user_unbind` 动作；Webhook 新增 `license.claimed` 与 `license.renewed` 事件，移除 `user.redeemed`。

2. **收敛认证与注册配置（[`config.lua`](../../server/templates/config.lua)）**
   - `auth_mode = "key" | "password" | "mixed"`：清晰区分卡密登录、账号密码与混合模式；纯卡密模式下管理端自动隐藏「用户管理」页面（`@requires password`）。移除独立匿名模式与 `seat_mode`，设备与同时在线上限统一由卡种 `max_devices` 控制（`0` 表示不限设备且跳过设备绑定，`1..200` 表示绑定设备上限与同时在线设备上限）。
   - `register_policy = "open" | "disabled" | "require_key"`：统一描述账号密码或混合模式下的自助注册策略（开放注册 / 禁止自助注册 / 必须携带未激活无主卡密认领注册），取代 `allow_register` 与 `register_require_key`。

3. **严格分离 AuthN（身份认证）与 AuthZ（授权租约）**
   - 新增 `public.authenticate`：仅验证用户名密码（含未注册用户常量时间 PBKDF2 虚拟校验防枚举），不建立长连接会话租约，也不要求用户当前持有可用授权；通过后签发 5 分钟（`300s`）短效 `auth_token`（以 SHA-256 哈希存于 `ctx.live` 并绑定 `user.token_version`，改密或重置密码立即失效）并返回名下全部授权状态摘要。
   - 自助动作 `claim_license`、`renew_license`、`self_unbind` / `unbind`（后续精简已并入 `unbind`）与 `change_password` 均同时支持凭短效 `auth_token`（预登录态）或有效账号会话调用，解决「设备满/授权到期导致无法登录自助处理」的死锁。
   - `public.login` 专注 AuthZ 判定与实时租约签发：仅当卡密有效或用户选中（或自动择优）有效归属授权时，才建立 `traaauth/3` 长连接并占用并发名额；已归属账号的卡密禁止再走 `key` 直登，防止绕过账号封禁与审计归属。

4. **防白嫖严格同规格续期与防爆破限流**
   - 废弃语义模糊的 `public.redeem`，拆分为两个显式动作：
     - `claim_license`：将未激活且无主的卡密绑定至当前账号作为一条独立授权。
     - `renew_license`：消耗一张未激活且无主的卡密为指定归属授权顺延时长（或升级为永久），源卡密标记 `renewed_into`（状态变为 `renewed`）。**严格校验规格一致**：双方 `card_type_id` 必须完全一致（当前实现已收敛为仅校验 `card_type_id`），不一致返回 `409` 引导改用 `claim_license`。
   - 宿主运行时 [`core/runtime.lua`](../../server/src/core/runtime.lua) 为 `ctx.live.set(key, value, ttl, on_reject?)` 增加可选 `on_reject` 参数（单次请求最多 4 条）：当业务以 `4xx` 拒绝并回滚事务时，仍按需提交标记的临时状态。模板据此实现按用户名防爆破（300 秒内连续失败 8 次锁定 300 秒，返回 `429`）以及按来源 IP 注册限流（3600 秒内最多 10 次，返回 `429`）。

5. **明确纯在线网络验证定位**
   - TraaAuth 定位为**纯在线实时网络验证系统**：所有授权均依托 `traaauth/3` 双向加密长连接与短窗口实时续验租约生效，支持秒级封禁、停用卡种联动拦截、并发席位精确回收与服务端主动关闭会话。
   - 本项目**刻意不做离线签名租约 / 离线证书验证**，避免引入终端本地时钟篡改、吊销不可控延迟以及离线公钥轮换与客户端重打包等复杂度；需要断网继续运行的场景不属于本系统目标边界。

## 影响与权衡

- **收益**：
  - 授权生命周期、统计聚合、设备绑定与会话清理全部收束到 `license:<id>` 一处，模板代码与管理界面大幅简化，天然支持单账号多授权与精细化权限分级。
  - 正交配置消除了组合爆炸，AuthN/AuthZ 分离使终端登录 UI 可以清晰呈现「先认证查授权 → 选卡/认领/续期/解绑 → 建立在线会话」的闭环体验。
  - 严格同规格续期堵住了跨等级/跨席位续期漏洞，`on_reject` 临时写入原语在不破坏事务原子性的前提下补齐了账号防爆破能力。
- **代价与迁移**：
  - 属于模板与接口层的破坏性升级：已有软件项目保留自身文件不受影响，如需升级至新版模板，须同步迁移 `config.lua` 字段（`auth_mode` / `register_policy`）、数据模型（将原挂载在 `user:` 上的授权迁移为带 `owner` 的 `license:` 记录）以及终端调用侧（将旧 `redeem` 切换为 `authenticate` + `claim_license` / `renew_license`）。

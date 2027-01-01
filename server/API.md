# 软件项目与接口参考

[项目文件](#软件项目) · [Lua 业务](#自定义业务) · [RESTful 管理接口](#管理接口) · [卡密与概览](#软件与卡密) · [终端协议](#终端接口)

| 调用方 | 服务端入口 | 业务入口 |
| --- | --- | --- |
| 桌面端与同源 WebUI | RESTful 管理路由：[auth](src/routes/auth.lua) / [system](src/routes/system.lua) / [apps](src/routes/apps.lua) / [files](src/routes/files.lua) | 服务端系统能力与软件 `manage` 动作 |
| [C11 SDK](../sdk/c/README.md) 终端 | `GET /api/realtime`，升级为 `traaauth/3` | 软件 `public` 操作 |
| 服务端自身 | [运行环境](src/engine/runtime.lua) | `internal.push` 下发心跳与终态，`internal.close` 清理断线会话 |

## 软件项目

创建软件时，服务端把模板复制到 `server/resources/<软件 ID>/`。之后只加载这款软件自己的文件，改动模板只影响新软件。删除软件会清除业务数据和会话，保留磁盘项目目录。详见[软件可编辑手册](../docs/EDITING-GUIDE.md)。

| 项目相对路径 | 默认职责 |
| --- | --- |
| `config.lua` | [默认选项、选项校验（`settings`）与管理前置策略（`before_manage`）](templates/config.lua) |
| `backend/main.lua` | [注册操作与声明式权限](templates/backend/main.lua)，返回 `manage`、`permissions`、`public`、`internal` |
| `ui/pages/` | 可编辑业务页面目录（`.tsx` / `.jsx`），支持同项目 `ui/components/`、`ui/lib/` 相对导入与 `@title/@icon/@order/@perm` 元数据 |
| `resources/` | 图片、文档和业务使用的静态资源 |

模块名从当前软件项目根目录解析，点号表示目录分隔符：`require("backend.auth")` 加载 `backend/auth.lua`，`require("config")` 加载 `config.lua`。移动模块前先建立目标文件再更新引用，缺少依赖时拒绝变更。

## 自定义业务

`backend/main.lua` 必须返回操作表，按需注册 `manage`、`permissions`、`public` 和 `internal`；提供 `public.login` 时必须同时提供 `internal.push` 和 `internal.close`。保存 `.lua` 文件时会在沙箱内试装校验模块与 `config.lua`，失败返回 422 且不替换当前运行实例。只有可信管理员可以提交脚本，Lua 与数据库共享进程。

### 声明式动作权限（`permissions`）

管理端调用 `POST /api/apps/:id/invoke/:action` 时，服务端按项目 `backend/main.lua` 导出的 `permissions` 表校验权限（默认拒绝未声明动作）：

- **超级管理员（`owner`）**：拥有全部管理动作权限。
- **普通成员**：按 `permissions[action]` 判定：
  - `"public"`：所有有权访问该软件的成员均可调用（如只读 `dashboard`）
  - `"owner"` 或未声明（`nil`）：普通成员无权调用
  - 单项能力字符串：`"licenses"`、`"sessions"`、`"settings"`、`"resources"`、`"software_manage"`
  - `"licenses_or_sessions"`：拥有 `licenses` 或 `sessions` 任一能力即可
  - 能力数组（如 `{ "licenses", "settings" }`）：满足其中任一能力即可

### 沙箱预算与事务保证

业务操作返回可编码为 JSON 的表，结果最多 64 KiB，且必须是有限的 UTF-8 JSON（不接受 NaN/Infinity）。输入须为 JSON 对象且为有限 JSON：public/internal 调用最多 16 KiB，管理 `invoke` 最多 256 KiB（按序列化后 JSON 字节计），超出或非有限数值返回 400。

受限调用内 `string.find`、`string.match`、`string.gmatch`、`string.gsub` 的模式最多 256 字节，无界重复（`*`、`+`、`-`，字符集与转义除外）最多 6 个，可选分支 `?` 最多 8 个，超出按错误中止；`plain=true` 的字面 `find` 不受限。

每次调用在独立 Tarantool 事务（`box.atomic`）中执行。抛出异常或调用 `ctx.reject(4xx, message)` 会回滚本次持久和临时数据变更。返回给外部的失败原因会剔除内部源码绝对路径与行号，诊断与日志保留原文。单次调用最多新增 16 MiB Lua 堆；public/internal 调用、项目试装和配置校验最多执行 20 万条指令；管理 `invoke` 最多执行 600 万条指令并将单次请求的 fiber slice 上限固定为 4 秒。超出预算时中止并回滚（管理调用返回 422，public/internal 返回 500「软件处理失败」）。

| 能力 | 用法 |
| --- | --- |
| `ctx.input`、`ctx.settings` | 当前请求的 JSON 对象参数、当前软件的选项 |
| `ctx.id`、`ctx.name`、`ctx.now`、`ctx.operator` | 软件 ID、软件名称、服务器 Unix 时间（秒）、管理操作人 `{ id, username, role }`（仅 `manage`） |
| `ctx.notify(session_id, wait?)` | 事务提交后唤醒指定在线会话 |
| `ctx.read_resource(path)` | 用项目相对路径读取已索引文本，最多 512 KiB |
| `ctx.json_size(value)`、`ctx.json_object()` | 计算 JSON 字节数、创建按对象编码的空表 |
| `ctx.random()`、`ctx.sha256(text)`、`ctx.hmac_sha256(key, text)`、`ctx.hash_password(pw, salt)`、`ctx.verify_password(pw, salt, hash)` | 32 字节随机数十六进制、SHA-256 摘要、HMAC-SHA256 十六进制、PBKDF2-HMAC-SHA256（10 万轮）密码哈希与常量时间校验 |
| `ctx.data` | 持久记录：`get(key)`、`set(key, value)`、`delete(key)`；原生二级索引：`index_put(name, index_key, doc_key)`、`index_delete(name, index_key, doc_key)`、`index_clear_doc(doc_key)`、`index_query(name, prefix, after?, exact?)` |
| `ctx.var(key)`、`ctx.vars()` | 直接读取当前软件已启用的环境变量（含 `internal`/`auth`/`public` 全部权限；停用的变量不可读） |
| `ctx.live` | 临时记录：写入用 `set(key, value, ttl, on_reject?)`（秒），删除用 `delete(key, on_reject?)`，过期立即不可读，停用软件时清空；可选 `on_reject=true`（单次请求至多 4 条）用于在 `4xx` 拒绝事务回滚后仍保留计数或清理会话槽位 |
| `get_many(keys)`、`page(prefix, after)` | 两种存储均支持：批读至多 20 键（忽略不存在或过期），按非空前缀分页每页至多 20 条 |
| `ctx.live.count(prefix)`、`ctx.live.counts(first, last)`、`ctx.live.delete_prefix(prefix)` | 统计未过期记录或按前缀批量清理当前软件临时数据 |

## 管理接口

所有管理接口运行在管理监听器（默认 `127.0.0.1:8080`），响应统一采用 `traaauth/2` 信封：

- 成功：HTTP `200`，JSON 为 `{ "protocol": "traaauth/2", "data": ... }`
- 失败：HTTP `4xx` / `5xx`，JSON 为 `{ "error": "<中文原因>" }`

认证方式支持以下两种（二选一）：

- `Authorization: Bearer <session_token>`
- 同源浏览器自动携带的 `HttpOnly; SameSite=Strict` 会话 Cookie `traa_session`

软件级写操作与业务动作支持乐观锁：可通过查询参数 `?revision=<n>`、请求头 `X-TraaAuth-Revision: <n>` 或请求体字段 `revision` 传递当前软件修订号；版本不符返回 `409`。

### 身份认证（[`routes/auth.lua`](src/routes/auth.lua)）

管理员密码以 PBKDF2-HMAC-SHA256 加盐哈希存于 `admin_users`，会话存于 `admin_sessions`（有效期 7 天，剩余不足一半自动续期）。

| 方法与路径 | 认证 | 说明 |
| --- | --- | --- |
| `GET /api/login` | 无需 | 返回 `{ brand, needs_setup }`（禁止缓存；公开监听器不提供） |
| `POST /api/auth/setup` | 无需（非本机需 `setup_token`） | `{ username, password, setup_token? }`，仅空库允许，创建首个超级管理员并下发 `traa_session` Cookie；非本机回环请求或显式配置 `TRAAUTH_SETUP_TOKEN` 时须提供服务端启动日志中的一次性初始化令牌防抢注 |
| `POST /api/auth/login` | 无需 | `{ username, password }`，返回 `{ token, expires_at, user }` 并设置 Cookie；单对端 60 秒内失败超 10 次返回 429 |
| `POST /api/auth/logout` | 会话 | 注销当前会话并清除 Cookie |
| `GET /api/auth/me` | 会话 | 返回 `{ user, needs_setup: false }`；未登录返回 401 |

### 系统与成员（[`routes/system.lua`](src/routes/system.lua)）

除标注外，下列接口均要求超级管理员（`owner`）会话：

| 方法与路径 | 权限 | 请求与响应 |
| --- | --- | --- |
| `GET /api/system/settings` | 已登录成员 | 返回 `{ brand }` |
| `PUT /api/system/settings` | `owner` | `{ brand }`，更新全局登录品牌名（上限 96 字符） |
| `GET /api/system/logs` | `owner` | 可选 `?after=<n>&started=<ts>`，读取持久化运行日志（最近 2000 条，含 `operator`） |
| `GET /api/system/audit` | `owner` | 可选 `?category=<cat>&actor=<user>&from=<ms>&to=<ms>&limit=<1-1000>&after=<n>`，读取持久化安全审计日志（最近 10000 条，分类含 `auth`/`admin`/`app`/`system`，管理端支持按时间范围筛选与 CSV/JSON 导出） |
| `GET /api/system/signing-key` | 已登录成员 | 返回 `{ public_key }`（Ed25519 签名公钥，供终端固定校验） |
| `POST /api/system/admins/password` | 已登录成员 | `{ current_password, new_password }`，修改当前账号密码 |
| `GET /api/system/admins` | `owner` | 返回成员列表 `{ items }` |
| `POST /api/system/admins` | `owner` | `{ username, password, role?, permissions? }`，创建成员 |
| `PUT /api/system/admins/:username` | `owner` | `{ enabled?, role?, password?, permissions? }`，更新成员或重置密码 |
| `DELETE /api/system/admins/:username` | `owner` | 删除成员并吊销其全部会话 |

### 软件、动作调用与诊断（[`routes/apps.lua`](src/routes/apps.lua)）

| 方法与路径 | 权限 | 请求与响应 |
| --- | --- | --- |
| `GET /api/apps` | 已登录 | 返回当前账号可见的 `{ apps }` |
| `POST /api/apps` | `software_manage` | `{ name, settings? }`，复制模板并创建新软件（名称 1–64 字符） |
| `GET /api/apps/:id` | 有权访问 | 返回软件摘要 |
| `PUT /api/apps/:id` | `settings` | `{ name?, settings?, enabled?, revision? }`，更新设置或启停软件 |
| `DELETE /api/apps/:id` | `software_manage` | 可选 `?revision=` 或请求体 `{ revision }`，删除软件并清理会话 |
| `POST /api/apps/:id/invoke/:action` | 声明式 `permissions` | 请求体为 JSON 对象（最大 256 KiB），可选 `X-TraaAuth-Revision` / `?revision=`，调用当前软件 `manage[action]` |
| `GET /api/apps/:id/diagnostics` | `resources` | 可选 `?revision=`，返回软件运行诊断 `{ items }`（倒序，最多 50 组，重启清空） |
| `DELETE /api/apps/:id/diagnostics` | `resources` | 清空当前软件运行诊断 |

### 软件项目文件与热加载（[`routes/files.lua`](src/routes/files.lua)）

软件项目协议路径均以 `/resources/<软件 ID>/` 开头，目录以 `/` 结尾。每个软件的工作区 `version`、单文件标记 `stamps` 与软件摘要 `revision` 各自独立。

| 方法与路径 | 权限 | 请求与响应 |
| --- | --- | --- |
| `GET /api/apps/:id/files` | 有权访问软件 | 可选 `?version=...&index_only=1`；返回 `{ software, version, entries, stamps, project_error }`（不含原文） |
| `GET /api/apps/:id/files/content` | `resources`（无该权限允许只读 `ui/`） | `?path=...&binary=1`；文本返回 `text`，`binary=1` 返回 Base64 `source` |
| `PUT /api/apps/:id/files/content` | `resources` | `{ path, expected, source }`；核对原文冲突返回 409，Lua 试装失败返回 422；保存 `backend/main.lua` 附带更新后的 `app` |
| `POST /api/apps/:id/files` | `resources` | `{ parent, name, folder }`，新建文件或目录 |
| `POST /api/apps/:id/files/move` | `resources` | `{ path, parent, name }`，移动或重命名（同时校验 Lua 依赖） |
| `DELETE /api/apps/:id/files` | `resources` | `?path=...` 或 `{ path }`；受保护路径禁止删除，破坏 Lua 依赖返回 422 |
| `POST /api/apps/:id/files/upload` | `resources` | `{ path, size, offset, source, transfer?, expected? }`，Base64 分片上传（每块解码后最多 256 KiB） |

**资源约束**：普通文件最大 8 MiB，界面源码最大 512 KiB，运行时加载的单个业务 Lua 模块最大 64 KiB。文件名最多 200 字节 UTF-8，不得以 `.` 或 `id_` 开头，不得以空格或 `.` 结尾，不得含控制字符或 `/ \ : * ? " < > |`，不得以 `.pem`、`.key`、`.p12`、`.pfx` 结尾。每款软件保留一个未完成分片上传，3 分钟无新分块自动过期；写盘均采用同目录临时文件原子替换。

### 默认模板的管理动作

以下动作由默认模板 [`templates/backend/main.lua`](templates/backend/main.lua) 注册，通过 `POST /api/apps/:id/invoke/:action` 调用：

| 动作 | 声明权限 | 输入与结果 |
| --- | --- | --- |
| `dashboard` | `public` | 可选 `{ days?(1-365), from?, to?, offset?(-720..840) }`；返回卡密总量、状态分布、在线会话/卡数、7 天内到期数、周期与环比计数及每日趋势序列（`series`） |
| `licenses` / `issue` / `issue_many` / `edit_license` / `assign_member` / `remove_member` / `freeze` / `thaw` / `ban` / `unban` / `revoke` | `licenses` | 卡密查询（支持按状态、席位模式 `seat_mode`、卡种、归属账号及卡密/共享成员/备注搜索）、发卡（支持自定义前缀 `prefix`、随机长度 `length`、自助解绑次数 `unbinds`、团队成员上限 `max_users`、单卡 `require_user`、归属账号与备注）、批量编辑/续期/设为永久（`adjust = "permanent"`）、共享成员管理及状态流转 |
| `card_types` / `save_card_type` / `toggle_card_type` / `delete_card_type` | `licenses` | 卡种管理（最多 100 个，列表返回实时已发卡数 `license_count`），专注定义授权套餐核心规格：时长、席位模式（`seat_mode`）、设备/并发席位上限（`max_devices`）、仅限账号开关（`require_user`）与功能权益（单一来源）；停用卡种联动拦截归属卡密登录与续验，删除卡种保留已有卡密 |
| `users` / `user_detail` / `create_user` / `edit_user` / `user_ban` / `user_unban` / `delete_user` | `licenses` | 纯身份终端用户管理（PBKDF2 密码、封禁/解封与名下自有/共享授权摘要明细）；`create_user` 可选 `issue` 原子发卡并直绑 `owner`，`delete_user` 可选 `revoke_licenses` 决定级联吊销或解除自有授权归属，并自动清理该用户作为共享成员的引用 |
| `sessions` / `disconnect` | `sessions` | 在线与近期会话列表（支持按卡密 ID 过滤）、断开指定会话（`{ id }`）或一键断开整卡在线会话（`{ license }`） |
| `devices` / `unbind` | `sessions` | 绑定设备列表（原生二级索引 `bound_license`）、解绑指定设备 |
| `vars_list` / `vars_set` / `vars_toggle` / `vars_delete` | `settings` | 软件环境变量管理（最多 100 项）；每项含 `scope`（`internal`/`auth`/`public`）与 `enabled` 启停开关，软件 Lua 源码可通过 `ctx.var(key)` 读取全部已启用变量 |
| `policy_defaults` | `settings` | 只读，返回当前项目 `config.lua` 的 `{ verify_interval, session_timeout }` 默认值 |
| `integration` | `settings` | `{ address, management_port? }`，校验格式并返回 `{ c11 }` 接入代码 |

## 软件与卡密

下列规则来自[默认模板](templates/)。已有软件以自身项目的 `config.lua` 与 `backend/` 为准。

### 登录选项

| 选项 | 默认值和影响 |
| --- | --- |
| `description` | 最多 500 字符 |
| `register_policy` | 默认 `"open"`；可选 `"open"`（开放自助注册）、`"disabled"`（禁止自助注册，仅管理员创建）或 `"require_key"`（注册必须提供未激活无主卡密并自动认领） |
| `verify_interval` / `session_timeout` | 默认 10 秒 / 30 秒；有效期 5–86400 秒，验证间隔为正整数且小于有效期 |
| `unbind_policy` / `unbind_hours` / `unbind_cooldown_hours` | 默认 `clear` / 1 小时 / 0；策略可选 `clear`、`reset`、`add`、`subtract`；冷却期 0–8760 小时 |
| `fuzzy_device_threshold` | 默认 `0.7`（范围 `0.5–1.0`）；终端上报 `device_factors` 时按加权相似度（`board=35`/`machine_guid=30`/`disk=25`/`tpm=35`/`cpu=10`，至少 2 个公共维度且命中至少 1 个锚点因子）达到阈值即复用原设备绑定 |
| `block_vm` / `block_debugger` | 默认关闭；按终端上报 `env_signals` 拦截虚拟机或按 `attestation_action` 处置调试器/Hook 注入 |
| `require_attestation` / `attestation_action` / `attest_secret` / `attest_digests` / `attest_probes` | 默认关闭 / `"disconnect"` / 空 / `[]` / `[]`；开启心跳完整性证明时必填 `attest_secret`（≤128B），可选至多 8 项摘要白名单或至多 32 项 `{ offset, length, digest }` 随机区间抽检，失败按 `"disconnect"`（403 踢下线）或 `"degrade"`（静默标脏会话）处置 |

变更验证间隔、会话有效期、完整性校验策略（`require_attestation` / `attestation_action` / `attest_secret` / `attest_digests` / `attest_probes`）或停用软件都会结束现有会话。重启清空在线和近期会话。

每款软件天然同时支持卡密直登（`method = "key"`）与账号密码登录（`method = "password"`），不存在全局互斥的模式切换；登录约束精确下沉至卡种与单张卡密的 `require_user`（默认 `false`）：普通无主卡密可直接凭卡密登录，也可在未激活前被账号认领；开启 `require_user = true` 或已分配主账号/共享成员的卡密禁止 `key` 直登，必须使用账号密码或 `auth_token` 登录。

所有新发卡密必须归属已启用的卡种（新软件默认预置 `day` / `week` / `month` / `permanent` 四种标准卡种）。**卡种**专注定义授权套餐核心规格：时长、席位模式（`seat_mode`）、设备/并发上限（`max_devices`）、是否仅限账号（`require_user`）与功能权益（单一来源，修改实时生效）；**卡密发卡/编辑侧**独立控制卡密格式与分发属性：前缀（`prefix`）、随机总长度（`length`，默认 16）、自助解绑次数（`unbinds`，默认 1）、团队成员上限（`max_users`，默认 1 个人独享、`0` 不限、`2–500` 团队共享）、归属账号（`owner`）与备注（`note`）。`seat_mode` 显式区分三种策略：`node_locked`（默认，设备锁定，受 `max_devices` 1–200 限制且强制绑定硬件指纹）、`floating`（浮动并发席位，不永久锁硬件，按在线会话租约限制 `max_devices` 1–200 并发席位，满额返回 409，退出或心跳超时自动释放归还）、`unlimited`（不限设备与席位）。

### 发卡、分页与批量上限

默认模板的 `devices` 和 `sessions` 支持可选 `input.license`（64 位十六进制卡密 ID）并在响应中回显 `license`。`devices` 游标格式为 `license:<卡密 ID>:<offset>`；无过滤时通过原生二级索引 `bound_license` 直接遍历已绑定设备的卡密，跳过未绑定卡密。`sessions` 按卡索引分页，每批最多合并四个存储页。

随机卡长 8–64 位（前缀后至少留 6 位随机字符）；指定卡密 1–128 字节（不含空白、逗号与控制字符）。单次发卡最多 100 张；批量操作（`ban`、`revoke`、`freeze`、`unbind` 及导致会话失效的 `edit_license`）若命中超过 20,000 个在线会话，整笔返回 409 且不产生写入。

## 终端接口

软件 ID 与 Ed25519 签名公钥可在「软件设置」页（`GET /api/system/signing-key`）查看，随终端程序发布；迁机务必保留原签名身份。

C11 SDK 通过公开监听器 `GET /api/realtime` 升级为 `traaauth/3`，验证服务端签名与临时公钥有效期后，用 HPKE 封装登录请求；后续双向加密帧使用独立密钥与递增序号。未认证登录握手默认按来源 IP 突发 256 / 每秒 20、全局突发 1000 / 每秒 100 限速（通过 `TRAAUTH_LOGIN_LIMIT`、`TRAAUTH_LOGIN_GLOBAL_LIMIT` 调整）；超限、重放或过期信封直接关闭连接。

| 公开操作 | 输入 | 成功结果 |
| --- | --- | --- |
| `authenticate` | 预登录：`{ username, password, device? }` | AuthN 专用，不建立在线会话；返回 `{ auth_token, expires_in: 300, user, licenses }`；单用户名 300 秒内失败 8 次锁定 300 秒返回 429 |
| `login` | 可选显式 `method`（`"key"` / `"password"`），均可附带 `device_factors?` 与 `env_signals?`：卡密 `{ key, device? }`；账密 `{ auth_token, license_id?, device? }` 或 `{ username, password, license_id?, device? }` | 建立实时会话租约，返回 `valid_for`、`method`、`seat_mode`、可选 `expires` / `license_id` / `card_type_id` / `entitlements`（账密另含 `username`、`owner`、`role`（`"owner"` 或 `"member"`））；开启 `require_user` 或已分配主账号/共享成员的卡密禁止 `key` 直登，浮动席位并发满额返回 409，停用卡种或环境拦截返回 403 |
| `register` | 预登录：`{ username, password, key?, device? }`（受 `register_policy` 约束，单 IP 3600 秒限 10 次返回 429） | `{ registered: true, id, username, license? }`；提供有效无主未激活 `key` 时同步认领 |
| `claim_license` | `{ key, auth_token? }`（预登录凭 `auth_token` 或已登录账号会话） | 将未激活且无主的卡密绑定至当前账号作为独立授权，返回 `{ license }` |
| `renew_license` | `{ license_id, key, auth_token? }`（预登录凭 `auth_token` 或已登录账号会话） | 消耗未激活无主卡密为指定归属授权续期（源卡置为 `renewed`），**严格校验同规格**（`card_type_id` 一致；不符合返回 409），返回 `{ license }` |
| `assign_member` | `{ license_id, username, auth_token? }`（仅授权主所有者 `owner` 可调用） | 将已注册用户加入该授权的团队共享成员列表（受 `max_users` 限制，满额返回 409），返回 `{ license }` |
| `remove_member` | `{ license_id, username, auth_token? }`（仅授权主所有者 `owner` 可调用） | 将指定成员移出共享列表并精准终止该成员在此授权上的在线会话（不影响其他成员），返回 `{ license }` |
| `change_password` | `{ current_password, new_password, auth_token? }`（预登录凭 `auth_token` 或已登录账号会话） | `{ changed: true }`；同步递增 `token_version` 使既有 `auth_token` 失效并踢出该账号全部在线会话 |
| `unbind` | 预登录 `{ auth_token, license_id, device }`，或已登录 `{ device? }`（省略则解绑当前会话设备） | `{ unbound: true, remaining }`；受解绑次数与冷却期约束，单卡在线会话超 500 返回 409 |
| `vars` | `{ key? }`（预登录或已登录会话均可） | 读取已启用环境变量：未登录仅返 `public` 权限变量，已登录返 `public` + `auth` 权限变量，`internal` 仅服务端 Lua 脚本通过 `ctx.var()` 可读 |
| `confirm` | `{ challenge, attest_proof? }` | `{ valid_for }`；开启 `require_attestation` 时校验 `attest_proof`，失败按策略踢下线（403）或静默标脏 |
| `logout` | `{}` | `{ logged_out: true }` |

登录响应 `id` 为 0，后续请求用正整数 `id` 匹配。无效会话返回 401，授权拒绝返回 403，并发名额已满返回 409。服务端主动终止会话时，会先在同一加密通道发送无 `id` 的 `{ type = "closed", status = 401|403|404, error = "<原因>" }` 再关闭 TCP。默认首次续验在登录后 5–10 秒发起，之后每 10 秒一次，30 秒未确认释放名额。

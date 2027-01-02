# 更新日志

版本采用[语义化版本](https://semver.org/lang/zh-CN/)。已发布的安装脚本、桌面端和 SDK 见[发布页](https://github.com/abrck/TraaAuth/releases)。

## [未发布]

## [0.4.2] - 2027-01-02

### 部署修复、全仓稳定性修复与文档重构

- **Docker Compose 与发布构建修复**：
  - 移除根目录 `docker-compose.yml` 中的 `build:` 段并拆分为独立 `docker-compose.build.yml` 覆盖文件，修复快速启动在空目录运行 `docker compose up -d` 误触发本地源码构建的问题。
  - 修复 `.dockerignore` 补齐 `!server/src/**` 与 `vite.shared.ts`，解决容器与 `install.sh` 部署验证缺失服务端模块和前端共享构建配置的问题。
- **服务端核心与默认模板修复**：
  - 修复 `engine/workspace.lua` 移动/删除文件缺少冲突检查、默认模板 `card_types.lua` / `vars.lua` 中 `enabled = false` 三元运算失效以及 `config.lua` `unbind_*` 空值回退异常；理顺 `apps_store.lua` 与 `workspace.lua` 职责边界，清理冗余代码并通过全量 `stylua` / `luacheck` 校验。
- **C11 SDK 安全与健壮性修复**：
  - `json.h` 退出前擦除栈敏感缓冲、`fingerprint.h` 补齐 SMBIOS 边界检查与 Android 属性缓冲擦除、`platform.h` 补齐 `random_bytes(NULL, len)` 防护、`client.h` 强化 `traa_create` URL 校验、为 `traa_preauth_call` 增加 16 KiB 响应上限并在 `traa_logout` 复位线程错误状态，移除冗余 `traa_auth_opts.device` 字段。
- **桌面端 / WebUI 交互统一与文档精简**：
  - 统一成员、云变量、用户列表行尾三点操作菜单与右键菜单，收拢软件设置弹窗边界，移除残留 `Sheet` 导出与 `sourceCache` N+1 回退。
  - 重构为英文默认 `README.md` + `README.zh-CN.md` 与精简四篇核心文档（`deploy` / `api` / `editing` / `developing`），新增 `scripts/check_repo.py` 机械校验门禁。

## [0.4.1] - 2027-01-01

### 全仓复用重构、热路径减负与缺陷修复

- **服务端核心与 WebUI 预压缩**：
  - 统一 `infra/env.lua`、`infra/schema.lua`（`ensure_spaces` 先全检后建表）与 `infra/throttle.lua`（`throttle.pool`），管理端路由全面切换为声明式 `http.handle(opts, fn)` 守卫，并通过 `libz` 启动一次性预压缩同源静态 WebUI 文本资源（JS/CSS 传输体积减少 70.1%，支持 `-gz` ETag 与 `304 Not Modified`）。
  - `app_kv`、`runtime`、`diagnostics`、`protocol` 与 `gateway` 热路径消除每请求闭包与二次帧拼接拷贝，实测 16C 加密 RPC 与 16T 完整登录+登出吞吐分别进一步提升 5.1% 与 6.6%、P50 延迟下降 13%–16%。
  - 彻底清除旧单线程 `session_bus.wait` / `apps.next_event`、`app_kv.open`、无帧头 `seal` 兼容包装与手写 Cookie 回退解析等全部过渡代码，并修复管理端登录限速重置计数漂移与 `TRAAUTH_TRUSTED_PROXY` IP 识别不一致问题。
- **默认软件模板（仅影响新创建软件）**：
  - 抽离后端 `entitlement` / `validate` / `ratelimit` 共享逻辑与前端 `useCursorList` / `FormFields` 复用原语，消除单卡/会话路径重复读库与全表卡种加载。
  - 修复发卡弹窗后台刷新卡种列表重置用户输入、以及批量编辑卡密部分失败后界面未刷新已成功项的问题。
- **C11 SDK**：
  - 为 JSON 构造与帧发送引入栈内联缓冲（按需回退堆分配），复写 `traa_get_vars(NULL)` 零构造与 HMAC/HKDF 共享上下文，抽离 Apple/BSD `sysctl` 指纹采集公共逻辑。
- **前端双端**：
  - 抽离 `vite.shared.ts` 与 `src/shared/` 跨边界路径、快捷键和主题令牌；全渲染层 100% 切换为 Zustand 细粒度选择器（`useShallow` / 单字段订阅）；修复资源管理器用含前缀路径索引相对键导致批量 UI 快照缓存未命中的问题。

## [0.4.0] - 2027-01-01

### 架构重组与全链路性能优化

- **服务端热路径与原生库重构（25× 吞吐跃升）**：
  - 业务沙箱运行时默认启用 LuaJIT 原生 JIT + 环境白名单 + Tarantool C 级 `fiber.set_slice`，移除热路径 `debug.sethook` 与全局标准库覆写；保存前候选试装仍严格运行指令与内存预算钩子，并支持通过 `TRAAUTH_STRICT_SANDBOX=1` 按需开启运行时严格模式。
  - 临时存储 `application_live` 迁移至 Tarantool 原生 Memtx `any` 字段（零 JSON 编解码）；持久存储 `application_data` 保持字符串格式兼容现有备份并改用 C 级 `json.new()` 校验；引入单纤程惰性事务（只读请求零事务开销）与非事务态原生 COIO 异步 `digest.pbkdf2`（并发 PBKDF2-100K 不再阻塞 TX 线程）。
  - 加密信道复用每连接方向 `EVP_CIPHER_CTX` 与零重编码 `seal_raw`；`apps_store` 与静态 WebUI（含 ETag/304）驻留内存缓存；实测 64 并发加密 RPC 吞吐从 341 QPS 提升至 **8,818 QPS**（+25.8×），16 线程完整加密登录+登出（`fsync`）从 84 QPS 提升至 **1,057 QPS**（+12.5×）。
- **实时长连接事件总线推送架构**：
  - `realtime/session_bus.lua` 引入 8,192 槽环形事件总线，每个 `app_thread` 仅启动 1 条 `wake_pump` 协程订阅 TX 唤醒，所有长连接在本地 `app` 线程休眠，解除每连接对 TX 协程与 `net_msg_max` 槽位的长期占用；200 并发长连接整卡踢下线 P50 收敛延迟从 827 ms 降至 **33.7 ms**（-24.6×），稳态 CPU 下降 59%。
- **服务端六层目录治理**：
  - 将原扁平 `server/src/core/`、`server/src/routes/` 与顶层 `apps.lua` 重组为 `infra/`、`storage/`、`engine/`、`realtime/`、`admin/`、`api/` 六层清晰架构；合并 4 处重复空间校验至 `infra/schema.lua`；工作区文件读写全面切至 Tarantool 非阻塞 `fio`；新增 `?include_ui=1` 批量 UI 源码快照接口。
- **默认软件模板重构与热路径修复**：
  - 拆分 `ratelimit.lua`、`fingerprint.lua`、`heartbeat.lua`、`dashboard.lua`，移除旧 `catalog.lua`、`calls.lua`、`shield.lua`、`integration.lua`。
  - 活跃会话键统一加 `sess:` 命名空间前缀；`auth.lua` 仅在卡密字段实际变化时写盘；`issuance.lua` 循环外提卡种与公共属性校验（5,000 卡批量发卡提升至 **10,099 张/秒**，+8.6×）；`users.lua` 先过滤后投影并将 PBKDF2 移至写前以走 COIO 异步（用户列表 P50 从 130 ms 降至 **3.4 ms**，概览 30 天趋势从 135 ms 降至 **2.8 ms**）。
- **C11 SDK 性能优化与命名规范化**：
  - HTTP 101 升级由逐字节 `recv` 改为分块预读单次接收并修复 `fd` 锁外读取；握手 32B 公钥与 64B 签名解码改为栈上零堆分配。
  - 拆分独立 `include/traaauth/json.h`，全部内部符号与宏统一规范为 `traa_detail_` / `TRAA_DETAIL_`，示例构建目标统一为 `example-*`；修复 `TraaAuth-SDK.zip` 打包清单补齐 `include/traaauth/vendor/*.h`。公开 `traa_*` / `TRAA_*` API 与 `traaauth/3` 线协议 100% 向后兼容。
- **前端批量加载、沙箱瘦身与目录治理**：
  - 软件页与资源管理器切换为单请求 `include_ui=1` 批量拉取 UI 源码（19–24 次 HTTP 降至 1 次）；移除沙箱内 `@fontsource-variable/inter` 内嵌字体，`sandbox-runtime.css` 从 536 KB 降至 **119 KB**（gzip 18.7 KB），`sandbox-runtime.js` gzip 缩小 62%。
  - SDK 接入代码改为前端本地即时生成；核心视图切换为 Zustand `useShallow` 细粒度选择器；版本号由 Vite `define` 从 `package.json` 注入；迁移系统页至 `pages/system/{MembersPage,LogsPage}.tsx` 并统一 `WorkspacePageId`、`savedCredentialKeys` 与 `traaauth-client` 命名。

## [0.3.1] - 2026-12-31

### 安全防护精简与桌面端安装包瘦身

- **移除无效伪防破解机制**：彻底移除客户端自报的 `block_vm`、`block_debugger`、`env_signals`（消除 Windows 11 WSL2/Hyper-V/VBS 宿主机误杀）以及共享密钥对称 `require_attestation`/`attest_*` 和空转 `degrade`/`tainted` 机制；同步精简 C11 SDK（移除 `on_attest*`、`traa_unmask_key`、`traa_hmac_sha256_hex` 与 VM/调试检测）并更新 `examples/shield.c` 为服务端受保护参数拉取与内存擦除范式。
- **落地服务端单 IP 认证防爆破冷却**：在 `backend/shield.lua` 保留抗漂移硬件指纹（不可变 `baseline` + 最多 1 次漂移），新增可配置 `max_auth_failures`（默认 `15`，`0` 为关闭）与 `auth_lock_seconds`（默认 `300` 秒），统一保护卡密登录、跨账号撞库、卡密认领与续期枚举，软件设置精简收拢至「认证与策略」。
- **桌面端安装包极致瘦身**：将纯前端构建期依赖移至 `devDependencies` 并排除无用 `node_modules`（`app.asar` 缩至 ~4.8 MB），仅保留 `zh-CN`/`en-US` 语言包（裁剪 ~40 MB），启用全局 `maximum` 压缩（macOS `ULFO` DMG、Linux `xz` DEB），Windows 安装包与便携版分别缩小约 10–13 MB。

## [0.3.0] - 2026-12-31

### 企业级授权模型、声明式钩子与部署发布升级

- **移除全局互斥 `auth_mode`（无损双通道共存）**：每款软件天然同时支持卡密直登与账号密码登录，软件级仅保留 `register_policy`（`open`/`require_key`/`disabled`）；「仅限账号使用（`require_user`）」下沉至卡种与单卡层，彻底消除切换模式导致的死锁与踢会话问题。
- **卡种与卡密职责重构**：卡种专注定义纯授权套餐规格（时长、显式 `seat_mode` `node_locked`/`floating`/`unlimited`、设备/并发上限、`require_user`、功能权益单一来源与原生二级索引实时统计的 `license_count`）；卡密发卡与编辑侧独立控制前缀（`prefix`）、随机长度（`length`）、自助解绑次数（`unbinds`）、团队共享成员配额（`max_users`）、归属账号与备注；卡种与卡密时长支持自由切换 `小时 / 天 / 周 / 月 / 年`（卡种支持 `永久`）。
- **声明式 Lua 动作钩子（`backend/hooks.lua`）**：支持在 `public` / `manage` 作用域挂载 `before` / `after` 钩子（含通配 `*` 与有序数组），按洋葱顺序与主操作共享同一事务与 422 试装保护，保存即热生效，无需修改核心业务文件。
- **界面交互全面重构**：软件设置重写为宿主原生一体化弹窗（右键侧栏软件项进入，新老软件一致生效）；全站启停操作统一收拢至右键菜单与三点操作菜单；侧边滑出抽屉统一改为居中弹窗，卡密详情改为行内展开并默认显示完整卡密；概览页新增趋势折线图并将全局时间范围切换提升至顶层。
- **发布工程化、安全初始化与交互式部署**：
  - 升级三阶段 `server/Dockerfile`（内置同源静态 WebUI + 默认模板），`.github/workflows/release.yml` 新增 `ghcr.io/abrck/traaauth` 多架构（`amd64`/`arm64`）镜像发布、GitHub Artifact Attestation 溯源签名，以及 Windows 安装版/便携版、Linux AppImage/DEB、macOS DMG、`docker-compose.yml` 与 `.env.example` 全套发布物。
  - 服务端新增 `TRAAUTH_ADMIN_PASS_FILE`（避免明文密码进 `docker inspect`）、空库非本机初始化一次性 `Setup Token` 防抢注机制，以及 `TRAAUTH_RESET_USER`/`TRAAUTH_RESET_PASS_FILE` 本机安全重置密码入口。
  - 重写交互式 `server/install.sh`（自定义管理/授权/HTTPS 端口 + 冲突检测、支持反代/域名 HTTPS/IP HTTPS 三种暴露方式、安装期交互设置超级管理员账号密码或生成 20 位高熵随机密码、优先拉取 GHCR 预构建镜像）与 `traaauth` 运维 CLI（新增 `info`、`reset-password`、`port`、`update`、`uninstall`）。

### 精简去重（破坏性变更）

- **移除冗余子系统**：删除 Webhook 投递队列（`core/webhooks.lua`、`webhook_deliveries` 空间与管理接口/模板页面）、开放 API Key 管理（`core/apikeys.lua`、`/api/system/api-keys` 与设置页）、底层业务数据管理接口（`/api/apps/:id/data*` 与数据浏览器）、设备/IP 黑名单子系统（仅保留卡密与用户封禁）、批量文本/CSV 卡密导入器、版本强更字段（`min_version`/`update_url`/`update_notes`，改由云变量承载）、在线会话双向 RPC 队列（含 C11 SDK `traa_on` 下行回调与批量应答）、软件级 `audit`/`activity` 日志页与沙箱 HTML 双桥。
- **在线会话与绑定设备合并**：模板删除 `backend/{stats,importer,vault,blacklist,queue,activity}.lua`，`catalog.lua` 提供实时聚合；`backend/sessions.lua` 合并活动记录与最近会话；公开动作收敛为 10 个（`authenticate`、`login`、`register`、`claim_license`、`renew_license`、`change_password`、`unbind`、`confirm`、`logout`、`vars`）。
- **SDK 与依赖精简**：移除 `sdk/lua/` 独立 Lua SDK 与 `docs/LUA-SDK.md`，终端统一使用单头文件 C11 SDK（`sdk/c/include/traaauth.h`）；服务端将原 OpenSSL/HPKE/帧协议合并至 `server/src/core/wire.lua`；客户端移除 `cmdk`、`recharts`、`react-is` 依赖与全局命令面板。

### 纯在线防破解与原生索引升级

- **纯在线防破解体系**：
  - 新增可编辑模板模块 `backend/shield.lua`，提供加权模糊硬件指纹匹配（`fuzzy_device_threshold`）、VM/调试器/Hook 环境风控信号（`block_vm` / `block_debugger`）、心跳远程完整性校验（`require_attestation` + `attest_secret` / `attest_digests`，支持 `disconnect` 踢下线与 `degrade` 静默标脏）。
  - 宿主运行时新增 `ctx.hmac_sha256` 与 `ctx.live.delete(key, on_reject?)`；管理模板「软件设置」与「设备」同步集成安全策略表单与会话标脏（`tainted`）状态展示。
  - C11 SDK 在 `traaauth/crypto.h` 提供内存擦除、密钥掩码拆片、内存段 SHA-256、HMAC-SHA256，在 `traaauth/fingerprint.h` 提供跨平台硬件指纹采集（`traa_login` 自动采集或通过 `.profile` 传入），并新增 `cfg.on_attest`/`cfg.on_attest_range` 回调及 `examples/shield.c`。
- **Tarantool 原生二级索引与安全审计**：新增 `application_index` 空间及 `ctx.data.index_*` 原语，模板全面迁移至 `owner` / `card_type` 索引并彻底移除 `u_lic:` 伪索引；新增独立 `security_audit` 持久化空间（10,000 条）、`GET /api/system/audit` 接口及管理端「设置 → 日志」安全审计视图；前端按路由与重型依赖分包，显著降低 WebUI 与桌面端首屏包体积。

### 统一身份与授权模型重构（破坏性变更）

- **单一授权真源与正交策略配置**：废弃分裂的 `auth_mode`（`license`/`account`/`hybrid`）、`free_mode`、`verify_device`、`allow_register`、`register_require_key` 与双套授权实体，统一为 `User`（纯身份）`1 ── 0..N` `License`（唯一授权、设备与会话载体）；`config.lua` 收敛为单选项 `auth_mode`（`key`/`password`/`mixed`）与 `register_policy`（`open`/`disabled`/`require_key`），设备与同时在线席位上传统一由卡种 `max_devices`（`0` 为不限设备）控制。
- **AuthN / AuthZ 分离与反白嫖同规格续期**：新增 `public.authenticate` 签发 5 分钟短效 `auth_token` 供预登录自助操作，`public.login` 专注实时会话租约签发；废弃 `public.redeem`，拆分为 `claim_license`（独立认领）与严格校验规格一致的 `renew_license`（源卡标记 `renewed`），新增 `unbind` 支持预登录解绑；管理侧新增 `user_detail` 与卡密 `owner` 归属字段并移除 `user_freeze`/`user_thaw`/`user_unbind`。
- **防爆破与注册限流原语**：宿主运行时 `ctx.live.set(key, val, ttl, on_reject?)` 支持 `4xx` 拒绝回滚后保留临时计数状态，模板默认启用按用户名防爆破锁定（300 秒内 8 次失败锁 300 秒）与按 IP 注册限流（3600 秒限 10 次）。

### v2 架构升级与破坏性变更

- **RESTful 管理 API 迁移（破坏性变更）**：移除单一路由 `POST /api/manage` 与隐式作用域头 `X-Traaauth-Software`，按资源领域拆分为 `server/src/routes/{auth,system,apps,files}.lua`（`/api/auth/*`、`/api/system/*`、`/api/apps/*`、`/api/apps/:id/invoke/:action`、`/api/apps/:id/files/*`），软件作用域由 URL 路径 `:id` 显式表达，乐观锁通过 `revision` 参数或 `X-TraaAuth-Revision` 请求头传递。桌面端、WebUI 与外部自动化调用脚本需同步切换至 v2 路由（公开终端协议 `traaauth/3` 保持兼容）。
- **声明式动作权限（破坏性变更）**：服务端核心移除管理动作硬编码权限表，改为读取每款软件 `backend/main.lua` 导出的 `permissions` 表（默认拒绝未声明动作，支持 `"public"`、`"owner"`、单项能力、`"licenses_or_sessions"` 与能力数组）。已有软件升级前须在 `backend/main.lua` 中导出 `permissions`。
- **单文件软件配置（破坏性变更）**：新软件模板将原 `config/settings.lua` 与 `config/policy.lua` 合并为项目根目录单一 `config.lua`（导出 `defaults`、`settings`、`before_manage`）。已有软件升级前须同步合并为 `config.lua`。
- **服务端核心模块收拢**：移除多层透传模块 `core/management.lua`、`core/workspace.lua`、`core/tree.lua`、`core/files.lua`、`core/uploads.lua`、`core/workbench.lua`，重组为职责清晰的文件原语 `core/fs.lua` 与项目热加载管理 `core/projects.lua`。
- **前端统一宿主适配器与模块化拆解**：引入 `HostAdapter`（`client/src/renderer/src/host/{types,desktopHost,webHost}.ts`）消除业务层散落的桌面/Web 分支；将单体 `api.ts`、`softwarePages.ts`、`ResourceWorkspacePage.tsx` 与主进程拆分为 `lib/api/*`、`lib/sandbox/*`、`pages/software/resources/*`、`main/{index,storage,httpProxy}.ts`。
- **开源工程标准化**：根目录新增一键启动 `docker-compose.yml`、安全漏洞披露政策 `SECURITY.md`、GitHub Issue/PR 模板、软件作者[可编辑开发手册](docs/editing.md)与架构决策记录；精简 `AGENTS.md` 并扩展 `Makefile` 常用目标（`build-web`、`compose-up`、`compose-down`）。

### 精细化功能升级与冗余移除

- **移除废弃契约与冗余界面**：移除 `backend/main.lua` 强制 `run` 预览契约、`server/workbench/` 目录（品牌名称迁移至 Tarantool `system_settings` 并支持在「设置 → 通用」在线编辑）、`database_schema` 原始表结构视图、`overview`/`dashboard_items`/`catalog`/`import_preview`/`import_cards`/`reset_first` 历史遗留动作以及桌面端失效的「编辑」菜单和独立「查询回执」入口。
- **性能与可观测性修复**：模板 `licenses` 精确搜索走 O(1) 哈希直查；服务端运行日志持久化至 Tarantool `system_events`（2000 条，含操作人）；桌面端修改密码同步更新 `safeStorage` 加密凭据。
- **交互与授权策略补齐**：自助解绑新增 `unbind_cooldown_hours` 换绑冷却；「卡密管理」新增批量编辑/续期与选中/全量 TXT/CSV 导出。
- **账号密码与核销登录**：宿主沙箱新增 PBKDF2-HMAC-SHA256 密码工具，`traaauth/3` 实时通道支持 `register`/`claim_license`/`renew_license`/`vars` 预登录加密握手；新增 `backend/users.lua` 与「用户管理」模板页（`ui/pages/users.tsx`），卡密支持续期核销状态（`renewed`）与时间顺延叠加。
- **卡种管理与分层权益**：新增 `backend/card_types.lua` 与「卡密管理 → 卡种管理」标签页，支持自定义卡种（名称、备注、启停状态与默认发卡规格），停用卡种同步禁止新发卡并联动拦截归属卡密登录与续验，删除卡种不级联删除已有卡密；卡密支持归属卡种筛选及 `entitlements`、`metadata` 并在登录响应中自动返回。
- **云变量（公告与配置）**：新增 `backend/vars.lua`、公开接口 `vars` 与模板页面「云变量」（`ui/pages/vars.tsx`），支持启用/停用启动公告及公开/受保护两类远程云变量。

### 桌面端、WebUI 与页面沙箱

- 桌面管理端重构为 Electron + React 19 + TypeScript + Tailwind CSS v4 + 官方 `shadcn/ui` + CodeMirror 6，同一套源码通过 `npm run build:web` 同时输出服务端托管同源静态 WebUI。
- 移除旧版模板页面协议、`CustomPageView` 与 `@replace` 替换机制；每款软件创建时复制整套可编辑 `ui/pages/*.tsx`、`ui/components/`、`ui/lib/`、`backend/*.lua`、`config.lua`。业务页面运行在严格隔离的 `sandbox="allow-scripts allow-forms"` iframe 中，预置 React 19、`@traa/ui` 与 `lucide-react`，支持项目内多文件相对导入，保存即热刷新。
- 首次打开桌面端进入无卡片登录页，登录后自动进入大窗工作台，退出登录后回到多账户选择页并暂停自动进入；支持多服务器多账户，通过 `safeStorage` 按服务器与账户加密保存密码。WebUI 同源直连服务端并使用 `HttpOnly` Cookie 会话，空库自动引导初始化首个超级管理员。
- 统一工作台：左侧软件树平铺展示项目全部可编辑页面与宿主工具，画布顶部可点击软件名/页面名快速切换；资源管理器采用行内新建、`F2` 行内改名、拖拽移动、键盘导航、多标签与实时预览；源码编辑器基于 CodeMirror 6。
- 页面与侧栏共享同一份软件 UI 源码缓存，切换页面只按入口递归编译可达模块；编辑器切换文件保留各文件撤销历史、光标与选区；资源管理器保存源码不再清空已打开标签与未保存草稿；沙箱页面的软件设置修改、启停与删除请求改为权限校验加宿主确认弹窗。
- 批量操作中途失败时提示已提交批次与数量并刷新列表，不再把部分成功当整体失败。

### 管理认证与权限

- 管理认证改为服务端成员权限体系：`admin_users` PBKDF2-HMAC-SHA256 加盐密码与 `admin_sessions` 会话（`/api/auth/setup`、`/api/auth/login`、`/api/auth/logout`、`/api/auth/me`），支持超级管理员与普通成员，普通成员具备软件白名单与 5 项细粒度能力权限（`licenses`、`sessions`、`settings`、`resources`、`software_manage`）。
- 移除旧的 `TRAAUTH_TOKEN` 管理令牌体系、未认证 UNIX 套接字（`/run/traaauth/manager.sock`）、`workbench`/`maintenance` 管理作用域、`overrides/ui` 定制模板目录与「服务器资源维护」页面。

### 服务端与 SDK

- 修复卡密管理使用与条件、登录握手与限流、软件项目热加载和资源并发保护；保留 `ctx.data` 原文冲突检查、`ctx.live` 限时状态与 Lua 沙箱指令/内存限额。
- 默认模板：为每个业务页面补充 `@order` 排序权重，移除页面内冗余刷新按钮，统一由画布顶栏纯图标按钮刷新当前页面。
- 服务端管理 `invoke` 权限改为默认拒绝，补齐卡密编辑动作，仅显式放行只读概览；卡密搜索与列表分页会继续向后扫描，不再只看前 20 条；解绑单个设备只断开该设备会话，重置策略或主动解绑全部设备仍清理整张卡密会话；清空可选的验证间隔、会话有效期与解绑时长会回落到默认值；畸形资源上传返回 400；删除软件时回收唤醒等待表。
- 默认模板：解绑策略为「重置为未激活」时管理员解绑单个设备也会清理该卡密全部在线会话。
- C11 SDK 保持 `traaauth/3` 公开授权协议，配套适配移除 `server/workbench/resources` 与维护模式。

### 工程清理与发布

- 清理未使用的客户端组件片段与内部导出、宿主未使用的 `openExternal`/`onWindowState` IPC、已失效的服务器记录 `pinned`/`note` 字段与重复登录流程；移除过期的忽略规则，并保持 `@traa/ui` 对外暴露面完整。
- 清理未使用的客户端依赖（`@codemirror/autocomplete`、`@lezer/highlight`、`codemirror`）、未使用组件（`kbd`）与旧资源（`traaauth-compact.svg`、`traaauth-dark.svg`），移除旧 URL 级别凭据兜底与 `lastServerUrl` 兼容逻辑。
- 简化服务端部署与备份脚本：移除套接字目录、维护模式与 `overrides/ui` 逻辑，同步安装/备份白名单中的 `client/components.json`、`vite.sandbox.config.ts`、`vite.web.config.ts`，CI 增加 `npm run build:web`。
- 同步更新架构、开发、部署、API 与 SDK 文档及失效链接。

## [0.2.0] - 2026-12-27

### 升级前必读

- 桌面端统一使用原生窗口。已移除 Web、Tauri、Svelte、PWA 和移动端入口。
- 终端统一使用 TraaAuth/3。服务端、代理、软件业务和 C11、Lua 终端需要[配套升级](docs/deploy.md#backup-restore--upgrade)。
- 管理接口使用 `traaauth/2`。读取资源必须回显 `path`，按软件查询列表必须回显 `software` 并仅返回当前软件。主工作台、软件和维护窗口统一请求 `runtime_config`。每个页面必须声明非空 `group`，每页概览响应必须包含 `today`、`start_day`、`end_day` 和 `offset`。
- 本版不支持原有数据库格式或目录布局。请先保留完整停服备份，在独立目录使用空库或同版备份验证，客户端与服务端配套切换。
- 每条连接占用一个会话名额。`max_sessions` 控制并发，`max_devices` 控制设备绑定。关闭设备校验仍受并发上限约束。

### 桌面端

- Windows 直接分发 `TraaAuth.exe`，内置许可。登录页、手册和工作台均在服务端维护。偏好保存在当前用户的应用数据目录。先更新服务器，再启动新客户端。
- 连接、刷新和文件导入改用 `runtime_config`。页面与 Lua 原文只在主动编辑、查看或导出时单独读取。
- 在同一窗口填写管理地址和管理令牌，连接后直接进入工作台。标题栏可以选择已记录的服务器。管理代理需要放行 `GET /api/login`。每台服务器有独立的最近项目和凭据。每款软件在独立窗口打开，保留各自的标签、草稿和选择。
- 支持卡密趋势、跨页批量操作、导入预览、会话回执和设备管理。
- 复制 C11 和 Lua 接入参数时保留自定义 HTTPS 端口和本机授权端口。
- 原生工程从 `client/` 构建，服务器的 `/client/` 维护范围只允许保存清单内的源码。页面和命令保存在 `server/workbench/`，更新宿主需要重新构建发行包。

### 服务端与 SDK

- 服务入口、运行时和存储集中到 `server/src/`。新软件模板按 `ui/`、`backend/`、`config/` 组织。模块名以项目根目录为准，`backend/main.lua` 必须返回含 `run` 函数的表。
- 会话和审计按卡密 ID 查询并分页。概览每次最多汇总 400 张卡。`applications` 只保存 `id, name, enabled, revision, settings`。
- Linux 安装器改为检查系统依赖，移除 Ubuntu 24.04 和 x86_64 限制。自动安装、SSH 转发和 HTTPS 代理支持自定义端口。
- 维护命令支持状态检查、备份、恢复和公网授权站点。
- 创建软件时复制工作台、Lua 业务和配置。已有项目保留定制文件。保存、导入、移动或删除页面时，先检查入口和页面引用。
- C11 和 Lua SDK 在同一条加密连接上完成登录、续验、业务调用、通知和回执。
- C11 和 Lua SDK 分别位于 `sdk/c/` 和 `sdk/lua/`。Lua 接入使用 `require("sdk.lua.traaauth")`。

### 开发与发布

- Rust 工具链固定为 1.100，桌面端日期处理改用 jiff。服务端通过 `tt rocks` 安装 HTTP 依赖。
- 安装和备份保留桌面打包脚本、启动脚本及离线手册，可从审核后的构建输入制作发行包。
- CI 检查格式、测试、依赖和工作流。发布脚本校验版本、锁文件、更新日志及待发布提交与 `origin/main` 的关系。

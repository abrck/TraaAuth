# 软件项目与接口参考

[项目文件](#软件项目) · [Lua 业务](#自定义业务) · [管理接口](#管理接口) · [卡密与概览](#软件与卡密) · [终端协议](#终端接口) · [调用与回执](#服务端调用客户端函数)

| 调用方 | 服务端入口 | 业务入口 |
| --- | --- | --- |
| 桌面工作台 | [`POST /api/manage`](src/core/http.lua) | [软件管理](src/core/management.lua)和 `manage` 操作 |
| [C11](../sdk/c/README.md) 或 [Lua](../docs/LUA-SDK.md) 终端 | `GET /api/realtime`，升级为 `traaauth/3` | `public` 操作 |
| 服务端自身 | [运行环境](src/core/runtime.lua) | `internal.push` 下发，`internal.close` 清理断线会话 |

## 软件项目

创建时，服务端把模板复制到 `server/resources/<软件 ID>/`。之后只加载这款软件自己的文件。改动模板只影响新软件。删除软件会清除业务数据和会话，保留磁盘项目目录。

| 项目相对路径 | 默认职责 |
| --- | --- |
| `ui/App.json` | [工作台入口和页面](../docs/NATIVE.md#编辑界面) |
| `backend/main.lua` | [注册操作](templates/backend/main.lua)，引用同目录下的登录、设备、会话和卡密模块 |
| `config/settings.lua` | [验证间隔和会话有效期](templates/config/settings.lua)。软件选项中显式指定的值优先 |
| `config/policy.lua` | [选项校验、会话重置和管理操作限制](templates/config/policy.lua) |
| `resources/` | 图片、文档和业务使用的资源 |

模块名从当前软件项目根目录解析，点号表示目录分隔符。`require("backend.auth")` 只加载 `backend/auth.lua`，`require("config.settings")` 只加载 `config/settings.lua`。移动模块前先建立目标文件，再更新引用。缺少依赖时拒绝变更。

## 自定义业务

`backend/main.lua` 必须返回操作表，`run(ctx)` 是必需的文本预览函数。保存时用空输入试运行。按需注册 `manage`、`public` 和 `internal`，提供 `public.login` 时必须同时提供 `internal.push` 和 `internal.close`。只有可信管理员可以提交脚本，Lua 与数据库共享进程。

业务操作返回可编码为 JSON 的表，结果最多 64 KiB，且必须是有限的 UTF-8 JSON（不接受 NaN/Infinity）。输入须为 JSON 对象且为有限 JSON：public/internal 调用最多 16 KiB，管理 `invoke` 最多 256 KiB（按序列化后的 JSON 字节计），超出返回 400；管理 `invoke` 的 input 含非有限数值或不是对象时返回 400。受限调用内 `string.find`、`string.match`、`string.gmatch`、`string.gsub` 的模式最多 256 字节，无界重复（`*`、`+`、`-`，字符集与转义除外）最多 6 个，可选分支 `?` 最多 8 个，超出时按错误中止；`plain=true` 的字面 `find` 不受限。该限制只缓解原生模式回溯，≤6 个无界重复的模式在大文本上仍可能慢回溯。每次调用独立执行事务。抛出异常或调用 `ctx.reject(4xx, message)` 会回滚本次持久和临时数据变更。返回给管理端和软件的失败原因会去掉内部源码绝对路径与行号，诊断与日志保留原文。单次调用最多新增 16 MiB Lua 堆；沙箱对 `string.rep`、`table.concat`、`string.gsub` 等大分配计入同一堆预算，超出预算时中止并回滚（带反向引用的模式配合大量 `%1` 展开等超预算调用会直接按内存上限拒绝）。public/internal 调用、`run`、项目试装和配置校验最多执行 20 万条指令；管理 `invoke` 动作最多执行 600 万条指令，并把每次管理请求的 fiber slice 上限固定为 4 秒（不沿用可累积的延长值）。超出上限时按异常处理并回滚（管理调用返回 422，public/internal 调用返回 500「软件处理失败」），单次响应仍最多 64 KiB。

| 能力 | 用法 |
| --- | --- |
| `ctx.input`、`ctx.settings` | 当前请求的参数、当前软件的选项 |
| `ctx.name`、`ctx.now` | 软件名称、服务器 Unix 时间（秒） |
| `ctx.read_resource(path)` | 用项目相对路径读已索引文本，最多 512 KiB |
| `ctx.json_size(value)`、`ctx.json_object()` | 计算 JSON 字节数、创建按对象编码的空表 |
| `ctx.random()`、`ctx.sha256(text)` | 32 字节随机数的十六进制文本、SHA-256 摘要 |
| `ctx.data` | 持久记录。`get(key)`、`set(key, value)`、`delete(key)` |
| `ctx.live` | 临时记录。写入用 `set(key, value, ttl)`，有效期单位为秒。过期立即不可读，停用软件时清空 |
| `get_many(keys)`、`page(prefix, after)` | 两种存储都支持。批读至多 20 个键，忽略不存在或过期的记录。按非空前缀分页，每页至多 20 条 |
| `ctx.live.count(prefix)`、`ctx.live.counts(first, last)` | 统计未过期记录。范围查询使用等长前缀，包含两端 |
| `ctx.live.delete_prefix(prefix)` | 清除本软件内该前缀的临时记录 |

### 查看和编辑自定义数据

桌面「业务数据」只显示当前软件的 `ctx.data`。键为 1–256 字节 UTF-8 文本。`license:`、`audit:` 前缀和 `audit_serial` 由内置业务使用。

值为完整、有限的 UTF-8 JSON，最多 64 KiB（不接受 NaN/Infinity 或非法 UTF-8；自定义业务经 `ctx.data`/`ctx.live` 写入时同样校验）。对象键名不可重复，根值不接受 `null`。`false`、`0` 和空字符串均有效。绝对值超过 `9007199254740991` 的数字请用字符串。更新和删除都按字节比较上次读到的原文。

## 管理接口

在受信管理网络的管理监听器上，`GET /api/login` 只返回 `traaauth/2` 信封和 `data.brand`、`data.blocks`。此请求无需令牌，禁止缓存。服务端只读取 `workbench/ui/Login.json`，不解析目标地址、操作、路径或脚本。文件缺失或无效返回 503。公开授权监听器不提供此路由。

登录定义上限 16 KiB，名称不超过 96 字节，最多四层、32 个组件。允许 `section`（`title`、`description`、`blocks`）、`row`（`blocks`）、`text`（`text`、`muted`、`selectable`）或 `notice`（`text`、`tone`），必须且只能有一个 `credentials`（`label` 指定按钮名称）。宿主在同一表单绑定管理地址和管理令牌，校验登录描述后才向用户确认的同一地址提交凭据。登录描述无法访问输入值或改写目标。

发送 `POST /api/manage`，使用 `Content-Type: application/json` 和 `Authorization: Bearer <管理令牌>`。非空 JSON 对象须包含 `op`，整个请求体最多 512 KiB，包含旧原文、新内容和转义开销。

成功时 HTTP 200，响应含 `protocol: "traaauth/2"` 和 `data`。失败时读取 HTTP 状态码和 `error`。管理令牌按恒时风格比较；同一对端 60 秒内认证失败超过 10 次后返回 429「管理令牌尝试过于频繁，请稍后再试」，成功认证后计数清零；UNIX 套接字不受此限流影响。管理响应中的协议标识与终端长连接版本分别使用。

| `X-Traaauth-Software` | 作用域 |
| --- | --- |
| 省略 | 服务器。用于列出或创建软件、查看日志和数据库结构 |
| 软件 ID | 当前软件。需要 `id` 的操作须与请求头一致。资源路径限于该软件 |
| `workbench` | 主工作台。只接受 `/workbench/` 内的资源操作，不传软件 ID |
| `maintenance` | [服务器资源](README.md#服务器资源)，需要开启维护模式 |

服务端只按请求头选择范围。操作指定软件 `id` 时，必须同时提供相同的 `X-Traaauth-Software`。只传 `id` 或两者不符时返回 403。主工作台和维护请求不接受软件 `id`。管理令牌拥有整台服务器的管理权限，软件范围不能用来给不同管理员分配权限。

### 服务器和软件

[HTTP 入口](src/core/http.lua)验证管理令牌并解析请求。[管理入口](src/core/management.lua)检查操作范围、软件 ID 和修订号。

| `op` | 请求字段 | 结果 |
| --- | --- | --- |
| `server_logs` | 可选 `after`、`started` | 当前进程的事件摘要，仅服务器范围 |
| `database_schema` | 无 | 空间、字段和索引，仅服务器范围 |
| `list` | 无 | 全局返回 `apps`，软件范围内还需回显 `software` 且 `apps` 恰好包含该软件一项 |
| `signing_key` | 无 | `public_key`，供终端固定签名公钥 |
| `create` | `name`，可选 `settings` | 新软件摘要。名称为 1–64 个字符 |
| `actions` | `id` | 已注册的 `public` 和 `manage` 操作名 |
| `run` | `id, input` | 文本预览 `output` 和 `revision` |

下表各操作还需传 `id` 和当前软件摘要中的 `revision`。版本不符返回 409。重新读取摘要并核对改动后再提交。

| `op` | 其他字段 | 结果 |
| --- | --- | --- |
| `edit` | `name, settings` | 新的软件摘要 |
| `enable` | 布尔值 `enabled` | 更新启用状态后的摘要 |
| `delete` | 无 | 删除的软件 ID |
| `invoke` | `action, input` | 对应 `manage` 操作的结果，`input` 用对象，序列化后最多 256 KiB |
| `diagnostics_list` | 可选 `input` | 软件范围内的诊断 `items`，按时间倒序。可定位时附 `path`、`line` 和 `stamp` |

### 业务数据操作

下列操作都需要软件作用域、`id`、`revision` 和对象 `input`。自定义管理策略时，在 `before_manage(ctx)` 中核对这些操作。

| `op` | `input` 字段 | 行为 |
| --- | --- | --- |
| `data_list` | `prefix`，可选 `after` | 返回 `rows` 和下一页游标，每页至多 20 条 |
| `data_read` | `key` | 返回 JSON 原文 `source` |
| `data_create` | `key, source` | 已有同名键返回 409 |
| `data_save` | `key, expected, source` | 仅当原文与 `expected` 一致时写入 |
| `data_delete` | `key, expected` | 仅当原文一致时删除 |

### 资源操作

软件范围的协议路径以 `/resources/<软件 ID>/` 开头，目录以 `/` 结尾。工作区的 `version`、单个文件的标记和软件的 `revision` 各自独立。

| `op` | 请求字段 | 行为 |
| --- | --- | --- |
| `runtime_config` | 可选 `version, incremental, watch, include_commands, index_only` | 主工作台和软件返回页面清单与运行配置，维护范围返回资源清单与权限 |
| `read_resource` | `path`，可选 `binary` | 返回原请求的 `path`。文本用 `text`，指定 `binary: true` 时用 Base64 编码的 `source` |
| `create_source` | `parent, name, folder` | 创建文件或目录 |
| `save_source` | `path, expected, source` | 核对原文后保存。不一致返回 409 |
| `move_source` | `path, parent, name` | 移动或改名，校验目录和子项 |
| `delete_source` | `path` | 删除前检查依赖。Lua 试加载失败返回 422 |
| `import_resource` | `path, size, offset, source` | 主工作台或软件项目分块上传，覆盖已有文件时附原标记 `expected` |

### 运行配置

主工作台使用 `workbench` 范围，软件工作区使用软件 ID。`runtime_config` 返回范围、`version`、目录 `entries`、命令 `commands` 和 `config`。`config` 包含首页 `home`、有序导航 `navigation`（每项含 `id`、`label`、`group`、`icon`、`description`、`path`）、按页面 ID 分组的组件绑定 `bindings` 和差量标志 `delta`。页面格式与[页面规范](../docs/NATIVE.md#页面规范)一致：`ui/App.json` 的 `pages` 中每项是页面文件路径，或者完整的页面对象。页面只接受通用组件；旧版专用组件在校验、保存、导入和加载时返回错误，桌面端提示按最新模板升级。运行配置不包含文件原文。

包含 `explorer` 的页面只允许 `blocks` 恰为 `[{"kind":"explorer"}]`，与其它块并列、多个或嵌套在 `section`/`row`/`split` 内保存返回 422。

常规刷新时，版本相同可省略目录和配置。软件请求指定 `incremental: true` 和上一版本号时，可以在 `config.delta: true` 下只返回新版本中改变的页面，未变化的页面按页面 ID 沿用；入口变化或缺少差量基线时返回完整配置。`index_only: true` 用于导入预检，即使版本相同也立即返回目录和文件标记，不附带运行配置和命令。需要编辑或导出某一文件时单独调用 `read_resource`。

工作台使用 `brand` 同步当前服务器的品牌名，维护快照的 `page` 读取 `ui/Maintenance.json`。主工作台命令由服务端执行 `workbench/commands/main.lua` 生成，每项含 `menu, id, title, keys`。页面命令还可以声明 `batch` 让桌面端分批提交长文本，字段与校验见[命令](../docs/NATIVE.md#数据请求和命令)。入口与命令不可删除。主工作台、软件项目和界面模板共用页面校验。保存和导入必须通过入口及引用检查，移走或删除引用中的文件、目录会返回 422。未引用的普通文件不解析为页面。快捷键重复或命令执行失败时保留原文。磁盘上的错误可通过 `page_error`、`command_error` 定位，返回给管理端的错误原因不带内部源码路径与行号，诊断与日志保留原文。

软件工作区可用 `watch: true` 等待该软件的变更，`include_commands: true` 同时刷新服务器命令。磁盘重扫无法试装时，`project_error` 说明原因，本次热加载不替换运行实例。重启后需恢复有效文件。

`maintenance` 范围返回 `entries`、`stamps`、`writable`、`writableFiles`、`protected`、`coreEffect` 和命令。保存模板返回 `new`，服务核心返回 `restart` 或 `rebuild`，原生源码返回 `client_build`。维护操作不接受分块导入。

普通文件最多 8 MiB，原生界面源码最多 512 KiB，运行时加载的单个业务 Lua 模块最多 64 KiB。资源名最多 200 字节的 UTF-8 文本，不能以 `.` 或 `id_` 开头，不能以空格或点结尾，不能包含控制字符或 `/ \ : * ? " < > |`，也不能以 `.pem`、`.key`、`.p12`、`.pfx` 结尾；扫描、读取、创建和上传使用同一规则，外部写入的不合规名称不发布。分块的 `source` 是 Base64，解码后每块最多 256 KiB。主工作台和每款软件各保留一个未完成的上传，3 分钟没有接受新分块后过期（每次接受分块重新计时）。

后续分块带回上次的 `transfer` 和 `offset`。空文件也要提交一次。以最终响应返回的 `path` 确认落盘。保存和导入先在同一目录写入以 `.` 开头的临时文件，再原子替换目标；崩溃遗留的临时文件不会进入资源树。保存 `backend/main.lua` 后用返回的 `app` 更新软件修订号。

### 默认模板的管理动作

管理动作名由 `backend/main.lua` 注册，桌面端只按页面描述调用。默认模板包含以下与桌面交互相关的动作：

| 动作 | 输入与结果 |
| --- | --- |
| `dashboard` | `days`（1–366，默认 30）和 `offset`（分钟，−840–840，默认 0）；两者也接受数字字符串，便于绑定页面下拉筛选。按 `license:` 分页读取本软件全部卡密并在一次调用内汇总，返回 `total`、`activated_count`、`sessions`、`status` 分段计数和按日升序的 `items[{day, created, activated}]`；`day` 是按 `offset` 分钟偏移的本地日历日 `YYYY-MM-DD` 字符串，跨日分桶同样按该偏移计算。管理调用最多 600 万条指令、16 MiB 堆，单次请求的 fiber slice 上限为 4 秒；实测约 10,000 张卡时单次约 0.58–0.70 秒可用，超大卡量下可能触顶并返回 422。扫描结果按 `days:offset` 在 `ctx.live` 保留 5 秒供 `dashboard_items` 复用 |
| `dashboard_items` | 输入同 `dashboard`，只返回按日升序的 `{items}`。5 秒内存在同范围 `dashboard` 的缓存明细时直接复用，否则自行扫描；概览页的趋势表使用本动作，避免紧接着的指标请求重复扫描全部卡密 |
| `policy_defaults` | 无参数，只读，仅 `manage` 作用域可用。返回当前项目 `config/settings.lua` 的 `{verify_interval, session_timeout}` 默认值，供软件设置页在字段留空时显示当前默认；不读写 `app.settings`，不包含其它配置 |
| `integration` | `address`，可选 `management_port`。返回 `{url, c11, lua}`：校验后的授权地址、C11 环境变量和 Lua 初始化代码。只校验地址格式（HTTPS 域名或本机 `http://127.0.0.1:端口`，后者不得与管理端口相同），不发起 TLS 或网络连接 |
| `import_text_preview`、`import_text` | `text`（或 `file` 内容），单次最大 24 KiB；去重后最多 1000 条。解析 TXT、CSV、制表符文本或 JSON，返回 `{count, skipped, plan}`；`plan` 是不透明令牌 `<决策串 0/1>:<64 位小写十六进制摘要>`，摘要绑定该批规范化唯一项与影响生成的默认参数，`import_text` 单次内部多批时各批令牌以 `\|` 连接，客户端必须原样回传。除 `import_text` 中“预检为可导入、导入时该卡密 ID 已存在”按跳过处理外，决策串变化或摘要/长度不符返回 409「可导入的卡密已变化，请重新预估」并回滚整次；`import_cards` 保持严格。内容超过 24 KiB 或唯一卡密超过 1000 条返回 413。写入时仍按每批 100 条处理。桌面端通过页面命令的 `batch` 声明自动分批提交（总量最多 2 MiB，每批 ≤1000 条且 ≤24 KiB），逐批预估并汇总后确认；带 `items` 的 JSON 对象逐批保留顶层默认参数，CSV/TSV 表头每批重复。JSON 顶层对象只接受 `items、days、hours、max_devices、max_sessions、unbinds、note、include_expired、infer`，行字段只接受 `key、id、note、hours、days、max_devices、max_sessions、unbinds、activated、expires、permanent、fixed`，未知键返回 400；列数多于表头返回 400，`activated`/`expires` 只接受十进制非负整数。导入文本、卡密与备注必须是合法 UTF-8。CSV/TSV 中卡密与备注若以 `'` 开头且紧跟 `=`、`+`、`-`、`@`、制表符、回车或 `'`，会去掉一个 `'`，与桌面 CSV 导出对称 |

## 软件与卡密

下列规则来自[默认模板](templates/)。已有软件以自己的业务和配置为准。

### 登录选项

| 选项 | 默认值和影响 |
| --- | --- |
| `description` | 最多 500 个字符 |
| `verify_device` | 默认开启。编辑时省略则保留原值。设备标识来自终端，无法证明硬件身份 |
| `free_mode` | 默认关闭。开启后登录不要求卡密，跳过激活和设备绑定，仍需联网 |
| `verify_interval` / `session_timeout` | 默认 10 秒 / 30 秒。有效期为 5–86400 秒，验证间隔为正整数且小于有效期 |
| `unbind_policy` / `unbind_hours` | 默认 `clear` / 1 小时。策略可选 `clear`、`reset`、`add`、`subtract` |
| `auto_update` | 默认关闭。开启时需提供 `version` 和 HTTPS 的 `update_url` |

改变免费模式、设备校验、验证间隔、会话有效期或停用软件都会结束现有会话。重启清空在线和近期会话。

每个连接占一个并发名额。`max_sessions` 和 `max_devices` 默认均为 1，分别限制会话数和绑定设备数；`max_sessions` 允许 1–9999，`max_devices` 允许 1–200（每张卡的设备记录含在卡密数据 64 KiB 上限内）。关闭设备校验后，并发上限仍然有效。新卡默认允许自助解绑一次。

### 发卡与概览

默认模板的 `devices` 和 `activity` 接受可选的 `input.license`（64 位十六进制卡密 ID），结果回显 `license`。`devices` 按卡密键读取绑定设备，游标为 `license:<卡密 ID>:<offset>`：`offset` 是该卡已返回的设备数（0–6 位，无前导零），下一页从该卡第 `offset + 1` 个设备继续，然后继续后续卡。全局查询和单卡筛选共用这一游标格式；单卡筛选时游标中的卡密 ID 必须与 `input.license` 相同。旧式 `license:<卡密 ID>` 游标、非法格式或 ID 不符都返回 400「分页位置无效」。单页不超过 64 KiB，单卡筛选同样可以继续分页。无 `license` 过滤的 `devices` 单次最多扫描 2000 张卡密，若还有后续卡密，即使本页没有任何设备也返回非空 `after` 游标，客户端须继续翻页；单卡筛选不设卡密扫描上限，只按设备分页预算返回。`activity` 的近期会话与审计分别按卡密 ID 读取索引，每次最多合并四个存储页，按响应大小提前停止，游标继续使用 `recent:<会话 ID>` 或 `audit:<槽号>`。翻页时保持同一筛选条件。按卡密筛选时，响应和每条记录的 `license` 都必须与请求一致。字段缺失或不匹配时，桌面端拒绝整页结果。

新软件将近期会话的索引与原记录设为同时到期，审计索引和原记录同属 `audit:` 保留前缀，环形表覆盖第 501 条时同时撤掉第 1 条的关联。不要把新版 `activity.lua` 单独复制到已有软件，旧记录没有相应索引。

随机卡长 8–64 位，前缀后至少留 6 位随机字符。指定卡密为 1–128 字节，不含空白、逗号和控制字符。页面可以一次申请多张，服务端每批最多接受 100 张；桌面端批量操作按页面声明的每批数量依次提交。[续期、解绑与导入的影响](../docs/NATIVE.md#管理卡密和设备)见桌面手册。

批量管理动作 `ban`、`revoke`、`freeze`、`unbind` 以及涉及失效的 `edit_license`（`adjust` 非 `keep` 或提供 `max_devices`/`max_sessions`/`unbinds`）在变更前汇总所选卡密当前的在线会话数；超过 20000 时整笔返回 409「所选卡密的在线会话数过多，请分批操作或先结束会话」，不写入、不封禁、不记审计。管理员后台解绑不受终端自助解绑的 500 会话限制，但同样受该 20000 批量上限约束。

管理动作 `overview` 默认统计含今天在内的近 7 天。自定义查询同时指定 `start_day` 和 `end_day`，用自 1970-01-01 起的整天数表示。首尾均计入，最多 366 天，结束日不得晚于今天。`offset` 是相对 UTC 的分钟数，范围 −840 到 840，默认 0。

新模板每次最多统计 400 张卡，每个存储页最多 20 张。每页必须返回 `today`、`start_day`、`end_day` 和 `offset`。有 `after` 时，带上该游标和首页日期范围、偏移量继续取数，逐项累加各页结果。

- `created` 和 `activated` 按日期升序统计现存卡密的创建和首次激活。
- `status`、`activated_count` 和 `sessions` 表示当前状态。修改日期范围不改变这些指标。

## 终端接口

软件 ID 来自可信管理端的「管理软件」列表或软件工作区「终端接入」页；Ed25519 签名公钥在「终端接入」页（`signing_key`）显示。把两者随终端发布；迁机时保留原签名身份。上线前核对两端时钟、TLS 证书和主机名。

SDK 通过 `GET /api/realtime` 升级连接，检查签名和临时公钥的有效期，再用 HPKE 封装版本 3 的登录请求。后续双向加密帧各用独立密钥和序号。代理仍可见 IP、时间和报文大小。未认证的登录握手按来源 IP 与全局各设令牌桶：默认每来源突发 256 次、每秒补充 20 次，全局突发 1000 次、每秒补充 100 次（`TRAAUTH_LOGIN_LIMIT`、`TRAAUTH_LOGIN_GLOBAL_LIMIT` 按 `<突发次数>/<每秒补充次数>` 调整）；超出、重放或过期信封都直接关闭连接，不返回响应帧。

| 操作 | 输入 | 成功结果 |
| --- | --- | --- |
| `login` | `key`，绑定时还需 `device` | `valid_for`（秒），限时卡另含 `expires` |
| `confirm` | `challenge` | `valid_for`（秒） |
| `reply` | 回执数组 `items` | `accepted` |
| `unbind` | 空对象 | `unbound, remaining`。终端自助解绑前统计该卡在线会话（含本次），超过 500 个时返回 409「当前在线会话过多，请由管理员后台解绑」，不扣自助解绑次数、不结束任何会话 |
| `logout` | 空对象 | `logged_out` |

登录响应的 `id` 为 0，后续请求用正整数 `id` 匹配响应。会话绑定当前连接，终端不得提交 `session`。业务输入最多 16 KiB。无效会话返回 401，授权拒绝通常返回 403，并发名额已满返回 409。服务端主动终止会话时，先在同一加密通道发送无 `id` 的 `{ type = "closed", status = 401|403|404, error = "<原因>" }` 再关闭 TCP：401 表示会话无效、超时或用户退出，403 表示卡密封禁/冻结/到期或软件停用，404 表示软件已删除。SDK 需识别该终态帧并停止受保护操作。

默认首次确认在登录后 5–10 秒发起，之后每 10 秒一次。SDK 收到 `verify` 后回传本次 `challenge`。默认 30 秒未确认会释放名额。永久卡也需联网。断线、超时或授权失效后，宿主应停止受保护操作，登录成功后再恢复。

## 服务端调用客户端函数

终端用 `traa_on` 或 `client.on` 注册函数。管理端从 `activity` 的 `mode="sessions"` 结果中取得在线会话展示 ID，作为 `session_id`。

| 管理动作 | 输入 | 结果 |
| --- | --- | --- |
| `client_call` | `session_id, method, params` | 调用 `id` |
| `client_result` | 调用 `id` | `pending` 等待，`done` 含 `result`，`error` 含 `error`，`expired` 表示已过期或不存在 |
| `client_send` | `session_id, method, params` | 单向通知。`accepted=true` 表示已登记，没有回执 |

开启版本通知后，登录成功会向当前会话发送 `update`，参数为 `version` 和 `url`。在登录前注册处理函数，宿主决定怎样提示用户。

### 按卡密通知一页在线终端

把下面的函数放在[默认入口](templates/backend/main.lua)的管理分支内，与 `manage.client_call` 同级。可从[卡密行操作](../docs/NATIVE.md#给卡密或会话添加操作)传入 `license_id`。终端需注册 `refresh_config`。

```lua
manage.refresh_config = function(ctx)
    local input = ctx.input
    local targets, after = sessions.for_license(ctx, input.license_id, input.after)
    local accepted = 0
    for _, target in ipairs(targets) do
        if calls.send(ctx, target.id, "refresh_config", {}) then
            accepted = accepted + 1
        end
    end
    return { accepted = accepted, total = #targets, after = after }
end
```

每页最多 20 条，只涉及当前软件的这张卡。首次省略 `after`，需要继续时传回上一页游标。免费会话不关联卡密。公开业务先用 `sessions.check(ctx)` 校验连接，从第二个返回值的 `info` 读取当前身份。

### 投递与失败处理

- `calls.request` 返回调用 ID。队列已满或会话结束时拒绝事务，撤销同一请求中的写入。
- `calls.try_request` 遇到上述情况返回 `nil, "busy"` 或 `nil, "offline"`。业务可继续提交。用 `calls.result(ctx, id)` 查询结果。
- `calls.send` 登记通知，成功返回 `true`。队列满或离线时的返回值与 `try_request` 相同。参数错误或授权失败仍会拒绝事务。

每个会话最多容纳 16 条未投递消息和已投递待答调用。单条含封装最多 16 KiB，登记后 30 秒过期。结果保留 60 秒。按登记顺序推送，已下发的消息不重发。

一批最多 16 条、60 KiB。回执的 `items` 含 1–16 项，每项带调用 `id` 和 `result` 对象或 `error` 字符串。整个 `input` 最多 16 KiB。回执可乱序，格式错误、重复、过期或属于其他会话的 ID 会导致整批回滚。

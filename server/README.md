# TraaAuth 服务端

[首次部署](../docs/QUICK-START.md) · [备份与升级](#停止备份与升级) · [服务器维护](#服务器资源) · [软件项目](#软件项目) · [终端接口](#终端接口) · [管理接口](#管理接口) · [独立测试](#独立测试)

## 部署

在 Linux 服务器上使用服务账户启动。桌面端经管理接口连接：远程使用 HTTPS 代理，本机使用回环地址。终端 SDK 连接授权接口，默认地址为 `http://127.0.0.1:8081`。

从项目根目录选择一种启动方式。

| 部署方式 | 命令 | 需要的文件 |
| --- | --- | --- |
| 源码 | `TRAAUTH_TOKEN=… sh server/start.sh` | 同一版本的 `server/`、`shared/` 和根目录的 `.dockerignore`。首次构建需要联网，Docker 负责构建 HTTP 模块和工作台。 |
| [离线包](../docs/RELEASE.md) | `TRAAUTH_TOKEN=… sh server/start.sh --offline` | 完整解压的服务端包。脚本加载 `server/image.tar` 并核对 `server/image.id`。 |

脚本会保留已有的同名容器。首次创建套接字目录可能需要 `sudo`，也可请管理员提前创建，所有者为服务账户，权限为 `700`。设置 `TRAAUTH_TOKEN` 后即可用桌面端[连接服务器](../docs/QUICK-START.md#连接并创建软件)。

### 启动参数

在启动前设置环境变量。修改后需重新创建容器。主机重启后，使用原账户和配置再次运行启动脚本。

| 环境变量 | 默认值 | 用途 |
| --- | --- | --- |
| `TRAAUTH_CONTAINER` | `traaauth` | 容器名。下文的 Docker 命令使用默认名称。 |
| `TRAAUTH_IMAGE` | `traaauth:source` | 源码构建的镜像名 |
| `TRAAUTH_PUBLIC_PORT` | `8081` | 宿主机回环地址上的授权端口 |
| `TRAAUTH_TOKEN` | 无 | 管理令牌，至少 24 个字符且不含空白。桌面端连接必需 |
| `TRAAUTH_PORT` | `8080` | 设置 `TRAAUTH_TOKEN` 后，宿主机回环地址上的管理端口 |
| `TRAAUTH_DATA` | `server/data/` | 数据库和签名身份。自定义目录建议使用绝对路径。 |
| `TRAAUTH_USER` | 当前 UID 和 GID | 格式为 `UID:GID`。该用户需要读写数据、软件项目及模板，并拥有套接字目录。 |
| `TRAAUTH_SOCKET_DIR` | `/run/traaauth` | 宿主机上的管理套接字目录，修改时需同步更新代理配置中的路径 |
| `TRAAUTH_NOFILE` | `65536` | 容器进程可打开的文件描述符上限 |

### 反向代理

[示例配置](deploy/nginx.conf)分开处理授权和管理请求。将需要的配置放入 Nginx 的 `http` 块，替换域名、证书和密码文件。

- **终端授权**只需转发 `POST /api/key` 和 `POST /api/call`。对外使用 HTTPS。长轮询最长等待 20 秒，代理读取超时应更长。检查代理的 `worker_connections` 和进程上限，给客户端与上游连接都留出余量。
- **桌面管理**使用 HTTPS 和管理令牌。由代理透传 `Authorization` 与 `X-Traaauth-Software`，转发到本机令牌接口。客户端自行声明软件作用域，令牌持有者已具备全部管理权限。管理接口请勿直接暴露到公网。
- **Web 和移动管理**使用 HTTPS、独立的 HTTP Basic 身份验证和软件子域名。由代理覆盖 `X-Traaauth-Software`。仅允许可信的代理进程访问私有套接字，不要放宽目录权限或转发维护请求。
- **记录来源 IP**时，将 `TRAAUTH_TRUSTED_PROXY` 设为服务端实际看到的代理 IP，由该代理覆盖 `X-Real-IP`。其他来源的转发地址会被忽略。卡密记录首次绑定 IP，会话和操作记录显示各自的请求 IP。

### 在宿主机手工构建

需要自行编译 HTTP 模块和前端时，可直接挂载源码运行。准备 Docker、C 编译器、LuaJIT 2.1 开发头文件、curl、tar、sha256sum、Node.js 和 npm。先停止原容器，在项目根目录执行。

```sh
(
    set -e
    cd server
    sh install-http.sh
    (cd ui && npm ci && npm run build)
    sh run-container.sh
)
```

这种方式在前台运行，直接挂载宿主机的 `server/`。请提前准备好套接字目录。核心改动需重启，界面宿主改动需重新构建前端。

## 停止、备份与升级

1. 保存草稿，记录服务账户、版本和启动参数。用 `docker stop traaauth` 停服。容器会自动移除，数据和软件项目保留在宿主机。
2. 一起备份数据库、签名身份、软件项目、模板和当前版本源码。默认都在 `server/` 下，源码部署还需保留 `shared/` 和 `.dockerignore`。如设置了 `TRAAUTH_DATA`，在同一次停服期间备份实际数据目录。**备份包含签名私钥和卡密原文**，请限制访问，单独保管。
3. 在新目录恢复同一次备份的数据库和 `server/resources/`。合并自定义核心、`server/templates/` 与 `server/ui/template/`。旧版直接定制过 `server/ui/src/` 时，把定制版放到 `server/ui/template/`，让新版 `ui/src/` 参与构建。
4. 按原配置启动，核对签名公钥、软件项目、卡密和设备，再从终端登录。需要回退时先停新服务，另存新数据，再恢复旧版本和升级前的整套备份。回退会丢失备份后的写入。

### 在空目录演练同版恢复

以下命令适用于已停服、使用默认目录的源码部署。从项目根目录执行，保持原实例停止，避免占用同一套接字、端口或容器名。

```sh
(
    set -eu
    umask 077
    mkdir ../recovery-check
    tar -czf ../recovery-check/backup.tar.gz server shared .dockerignore
    cd ../recovery-check
    mkdir restored
    tar -xzf backup.tar.gz -C restored
    cd restored
    sh server/start.sh
)
```

离线部署请归档完整解压目录，恢复后运行 `sh server/start.sh --offline`。外部数据目录需恢复到独立路径并重新设置 `TRAAUTH_DATA`。核对持久数据和原项目后再登录，重启后临时会话应为空。卡密导出、源码包和镜像都无法单独恢复业务。

### 升级前检查数据和客户端

- **数据库**支持空库或六字段的 `applications` 表，字段依次为 `id, name, enabled, revision, source, settings`。`source` 为空字符串，`settings` 是映射。旧库仍用五字段、内嵌源码或缺少项目配置时，请先在旧版副本完成迁移，勿直接清空字段或覆盖各软件的策略。
- **授权协议**要求 `version=2`。服务端、软件业务和终端 SDK 需配套更新。核对 [main.lua](templates/main.lua) 注册的 `poll`、`confirm`、`reply` 及其依赖，保留各软件的定制逻辑。升级后终端需重新登录。
- **工作台**按软件保留源码。先核对已有软件的 `backend/` 和 `config/`，再合并所需的 `frontend/` 及其中的 `shared/`。例如，旧软件要支持拖放目录，需合入 `files.ts`、`ResourceTree.svelte` 和 `Explorer.svelte`。独立模板也需同步。
- **桌面端**涉及原生命令时需[重新打包](../docs/DEVELOPING.md#桌面客户端)。升级前备份本地工作区，安装后按需合并 `client/src/workbench/` 的改动。只构建前端不会更新原生命令。

## 日志和诊断

| 要查什么 | 从哪里看 |
| --- | --- |
| 进程启动失败 | `docker logs --tail 100 traaauth`。容器已移除时，在原启动命令末尾加 `--foreground` 查看错误。 |
| 启动、监听、保存及错误摘要 | 主窗口的「服务器日志」。当前进程保留最近 512 条，重启后清空。 |
| 公开业务提示「软件处理失败」 | 当前软件的「运行诊断」。按操作和时间定位，点「打开源码」，保存修复后用原输入重试。每款软件保留最近 50 组运行错误，重启后清空。 |
| 表结构、字段与索引 | 主窗口的「数据库结构」。只读，不显示业务行或密钥值。 |

服务器日志和数据库结构只在服务器范围读取，无需开启维护。运行诊断不保存请求参数或原始调用栈。登录、退出与解绑见该软件的「操作记录」。

## 服务器资源

维护默认关闭。维护账户可以修改下次启动时以服务身份执行的代码。仅在可信的维护时段[停服备份](#停止备份与升级)后开启。

```sh
TRAAUTH_MAINTENANCE=1 TRAAUTH_TOKEN=… sh server/start.sh
```

在主窗口的软件列表打开「服务器资源」。请求经管理接口进入 `maintenance` 范围。服务端将宿主机 `server/` 挂载为 `/project:rw`。保存核心需要在对应目录创建和替换文件的权限。

| 工作台路径 | 可以做什么 | 生效范围 |
| --- | --- | --- |
| `/ui/src/`、`/templates/` | 编辑模板，在同一根目录内管理文件。受保护的入口不可改名或删除。 | 之后创建的软件 |
| `/init.lua`、`/apps.lua`、`/core/` 中列出的文件 | 仅编辑内容。保存时检查 Lua 语法。 | 重新部署后的整台服务 |
| `/sdk/` | 查阅 SDK 源码 | 只读 |

首次开启维护时，若 `server/ui/template/` 不存在，启动脚本会从 `server/ui/src/` 复制一份。工作台里的 `/ui/src/` 指向这份独立模板。以后即使关闭维护，已有模板仍优先使用。

维护结束后停服，去掉 `TRAAUTH_MAINTENANCE` 再启动。改过核心时从完整源码重建，离线镜像仍含旧代码。启动失败时从备份还原对应源码，保留数据库和软件项目。

## 软件项目

创建软件时，服务端将前端、Lua 业务和配置复制到 `server/resources/<软件 ID>/`。后续从这个目录加载。删除软件会删除业务数据和会话，磁盘上的项目目录会保留。

| 项目路径 | 用途 |
| --- | --- |
| `frontend/App.svelte` | 工作台入口。活动栏、资源树、概览、卡密、会话和自定义数据页都来自本项目 |
| `backend/main.lua` | 注册管理和公开业务。登录、确认、回调、设备和卡密规则在同目录的模块中 |
| `config/settings.lua` | 验证间隔和会话有效期。软件选项明确指定的值优先 |
| `config/policy.lua` | 当前软件的选项校验、会话重置条件和管理操作限制 |
| `resources/` | 图片、文档及自定义资源。也可在项目根目录创建其他文件和目录 |

[上传文件和文件夹](../docs/USER-GUIDE.md#上传和下载文件)时，普通文件限 8 MiB，单块限 256 KiB。每款软件同时保留一个分块上传，3 分钟后过期。工作台代码限 512 KiB，业务 Lua 模块限 64 KiB。

Lua 用 `require` 加载模块时，先查项目根目录，再查 `backend/`。`ctx.read_resource("resources/说明.txt")` 可读取当前项目内的文本，最多 512 KiB。移动模块前，先在新位置创建文件并更新引用，再删除旧文件。若入口或配置试加载失败，保留原文件和运行中的规则。

### 处理文件冲突

在原标签点击「比较更改」，对照只读的「服务器版本」编辑「本地草稿」。

- **完成合并**保留整理后的草稿。按 Ctrl+S 才会写回服务器。期间文件再次变化时请重新核对。
- **采用服务器版本**替换本地草稿，可撤销。
- **关闭比较**保留草稿和冲突。文件已删除时，先复制草稿，待文件恢复后再重新读取。

## 软件与卡密

[卡密管理](../docs/USER-GUIDE.md#管理卡密和设备)支持随机生成和指定卡密。随机卡长 8–64 位，前缀后至少保留 6 位随机字符。每次最多生成 10,000 张，每批最多提交 100 张。指定卡密为 1–128 字节，不能包含空白、逗号和控制字符。

### 编辑、续期与导入

| 操作 | 对现有授权的影响 |
| --- | --- |
| 修改备注 | 不影响在线会话 |
| 延长有效期 | 未激活的卡调整可用时长，已激活的卡从原到期时间续算。已过期的卡延长后仍可能过期，请先预览。 |
| 缩短、重设有效期或修改设备上限、可解绑次数 | 结束这张卡的当前会话 |
| 冻结或封禁 | 冻结会暂停未到期的有效期，解冻时补回冻结时间。封禁只阻止使用。 |
| 结束单次会话 | 保留设备绑定、解绑次数和其他会话 |
| 管理员解绑 | 结束这张卡的所有会话，不扣自助解绑次数。卡密页解绑会清除该卡全部绑定。 |

单列 TXT 每行一张，参数取自表单。详细 TXT、CSV 或 JSON 的文件参数优先。保留有效期和备注建议使用详细 JSON。点击「解析预估」核对差异和跳过项，确认后分批导入。已有卡不覆盖，某批冲突时，之前成功的批次仍保留。导入不迁移设备、会话、历史记录或软件项目。

### 登录选项

- 新软件默认开启**校验设备**。开启时，按每张卡密的设备限制绑定，默认一台。关闭时，不同设备标识可同时登录，同一个设备标识只占用一个会话。没有提供标识的请求共享一个名额。设备标识由终端提供，不能证明硬件身份。
- **免费模式**开启时，任意字符串均可作为卡密联网登录，跳过设备绑定和卡密激活，仍需联网。更改免费模式、设备校验、验证间隔、会话有效期或停用软件都会结束现有会话。
- 新发卡默认允许自助解绑一次。旧软件若没有设置设备校验策略，沿用每张卡的设备上限。
- 重启后在线和近期会话清空。每款软件持久保留最近 500 条操作记录。

## 终端接口

使用 [C11 SDK](sdk/c/README.md) 或 [Lua SDK](../docs/LUA-SDK.md) 接入。通过可信的「概览 → 接入信息」取得软件 ID 和 Ed25519 签名公钥，随终端发布。不要信任未经验证的首次 HTTP 响应提供的签名公钥。迁移时请保留服务端签名身份。

SDK 通过 `POST /api/key` 获取并验证临时公钥，再向 `POST /api/call` 发送加密请求。两端时钟需同步。输入上限 16 KiB，失败不自动重试。代理仍可见 IP、时间和报文大小。

| 操作名 | JSON 字段 | 成功结果 |
| --- | --- | --- |
| login | key，绑定时还需 device | session、valid_for（秒）、expires（限时卡） |
| poll | session | type 为 verify、call 或 idle |
| confirm | session、challenge | valid_for（秒） |
| reply | session、id、result 或 error | accepted |
| unbind | session | unbound、remaining |
| logout | session | logged_out |

登录冲突返回 409，软件停用、授权无效、到期和设备超限返回 403，无效会话返回 401。解绑、封禁、撤销或停用会立即作废相应的服务端会话。正在等待的终端会被唤醒并重新验证。需要逐次验证的操作应先获得服务端确认。

默认由服务端在登录后 5–10 秒发起首次确认，之后每 10 秒确认一次。SDK 收到 `verify` 时回传本次 `challenge`。默认 30 秒未确认会释放名额。永久卡也需联网。断网、超时或验证失败后，宿主应停用受保护功能，重新登录成功后再恢复。

### 服务端调用客户端函数

终端通过 `traa_on` 或 `client.on` 注册函数。管理端用 `activity` 的 `mode='sessions'` 取得在线记录的 `id`，作为 `session_id`，不要传登录凭据。

1. 调用 `client_call`，传入 `session_id`、`method` 和 `params`。先返回调用 ID，让事务提交。
2. 在另一次请求中将该 ID 传给 `client_result`。`pending` 表示等待中，`done` 和 `error` 分别返回结果或错误，`expired` 表示已过期或不存在。

每个会话只能有一项待答调用，30 秒未答复即过期。结果保留 60 秒。授权判断由服务端完成。

## 自定义业务

[业务入口](templates/main.lua)返回 包含 `run`、`manage` 和 `public` 的操作表。`run` 用于文本预览，`manage` 只接受管理请求，`public` 只接受终端请求。保存时用空输入试运行预览，业务操作在下次请求时执行。

通过 `ctx.input` 读取参数，`ctx.settings` 读取软件选项。业务函数返回可编码为 JSON 的表，结果上限 64 KiB。每次调用独立执行事务。异常或 `ctx.reject(4xx, message)` 会回滚本次持久与临时数据变更。只有可信管理员可以提交脚本，Lua 与数据库共享进程。

| 能力 | 用途 |
| --- | --- |
| `ctx.json_size(value)` | 计算 JSON 编码字节数。默认 `catalog`、`overview` 每次最多取 100 张卡，`activity` 的会话列表最多取 80 条。沿 `after` 读到末页，单次结果上限 64 KiB |
| `ctx.name`、`ctx.now` | 软件名、服务器 Unix 时间（秒） |
| `ctx.data.get(key)`、`set(key, value)`、`delete(key)` | 当前软件专用的持久数据，键长 1–256 字节，单个值上限 64 KiB |
| `ctx.data.get_many(keys)`、`ctx.live.get_many(keys)` | 按键数组批量读取当前软件的记录，至多 20 个键，返回键到值的映射，忽略缺失和已过期的记录 |
| `ctx.data.page(prefix, after)` | 按非空键前缀分页，每页至多 20 条，返回记录和下一页游标 |
| `ctx.live.get(key)`、`set(key, value, ttl)`、`delete(key)` | 临时数据，ttl 单位为秒。到期立即不可读，后台定时清理。停用会清空临时数据 |
| `ctx.live.count(prefix)`、`ctx.live.delete_prefix(prefix)` | 统计未过期的临时记录，或清除当前软件内指定前缀的记录 |
| `ctx.live.counts(first, last)` | 按等长前缀统计当前软件未过期的临时记录，包含两端，返回有记录的前缀和数量 |
| `ctx.random()`、`ctx.sha256(text)` | 32 字节随机数的十六进制文本、SHA-256 摘要 |

### 查看和编辑自定义数据

「自定义数据」管理当前软件的 `ctx.data`。键为 1–256 字节的 UTF-8 文本，`license:`、`audit:` 前缀和 `audit_serial` 留给内置业务。`ctx.live` 不在这里显示。

值为最多 64 KiB 的完整 JSON 文本。对象键名不能重复。`false`、`0` 和空字符串都是有效值。删除请用删除操作，根值不接受 `null`。绝对值超过 `9007199254740991` 的数字请用字符串。发生冲突时，先核对服务器原文再保存或删除。

## 管理接口

桌面端向管理接口发送 `POST /api/manage`，远程经 HTTPS 代理，本机使用回环地址。JSON 请求上限 512 KiB，含原文、新内容和编码开销。成功返回 `protocol = "traaauth/1"` 和 `data`，失败返回 `error`。软件窗口用 `X-Traaauth-Software` 指定软件 ID。`revision` 取自当前软件摘要，版本变化时返回 409。

桌面端连接需要管理令牌。在启动前配置 `TRAAUTH_TOKEN`，至少 24 个字符且不含空白。容器会映射 `127.0.0.1` 上的 `TRAAUTH_PORT`，默认 8080。请求使用 Bearer 令牌。管理接口具备资源维护、服务器日志和数据库结构等完整能力，请勿直接暴露到公网，远程访问必须经 TLS 代理。

| op | 其他字段 | 结果 |
| --- | --- | --- |
| server_logs | after, started（可选） | 当前进程的事件摘要，仅服务器范围 |
| database_schema | 无 | 空间、字段和索引，仅服务器范围 |
| workspace | version（可选） | 版本、目录、文件标记、可写范围和界面模块，未变时只返回版本 |
| read_resource | path | UTF-8 文本和文件标记 stamp，或预览信息 |
| import_resource | path, size, offset, source, expected, transfer | 仅软件范围。source 是 Base64 分块。替换时传原文件标记 expected，续传时使用上次返回的 transfer 和 offset。 |
| create_source | parent, name, folder | 新文件或目录的路径 |
| save_source | path, expected, source | 保存后的路径，原文与 expected 不符时返回 409 |
| move_source | path, parent, name | 移动或改名后的路径，目录及其子项一起校验 |
| delete_source | path | 删除的资源路径，Lua 试加载失败时返回 422 |
| list | 无 | 软件摘要列表 apps |
| signing_key | 无 | 签名公钥 public_key |
| create | name, settings（可选） | 软件摘要 |
| edit | id, revision, name, settings | 更新名称和选项，返回软件摘要 |
| open | id | 软件摘要及 source |
| save | id, revision, source | 更新后的软件摘要 |
| rename | id, revision, name | 更新后的软件摘要 |
| enable | id, revision, enabled | 更新后的软件摘要 |
| run | id, input | output 和 revision |
| options | id | 当前软件的已保存选项及项目默认值，省略 id 时仅允许未限定软件的管理端读取模板默认值 |
| actions | id | public 和 manage 操作名列表 |
| invoke | id, revision, action, input | 对应管理操作的返回值 |
| diagnostics_list | id, revision | 限当前软件管理范围。items 按时间倒序，含 serial、time（Unix 秒）、action、message 和可确认的 path、line、stamp |
| data_list | id, revision, input | 按 prefix 和 after 分页，返回 rows 和下一页游标，每页最多 20 条 |
| data_read | id, revision, input | 传 key，返回完整 JSON 原文 source |
| data_create | id, revision, input | 传 key 和 source，已有键返回 409 |
| data_save | id, revision, input | 传 key、expected 和 source，原文已变返回 409 |
| data_delete | id, revision, input | 传 key 和 expected，只删除原文一致的记录 |
| delete | id, revision | 删除软件及其全部业务数据，返回 id |

`settings` 包含 `description`（最多 500 个字符）、`verify_device` 和 `free_mode`（布尔值）。新建软件省略 `verify_device` 时默认开启。编辑时省略则保留原值，包括旧软件的按卡策略。

`data_*` 操作要求软件范围与 `id` 一致。`expected` 按字节比较，请原样传回上次读取的 `source`。自定义管理白名单时，在 `config/policy.lua` 的 `before_manage(ctx)` 中按需允许对应操作。

## 独立测试

在项目根目录执行。容器只读挂载源码，在空目录内运行测试，退出时自动移除。

```bash
docker run --rm --network none -v "$PWD/server:/src:ro" -v "$PWD/shared:/shared:ro" -w /work \
    --entrypoint sh tarantool/tarantool:3.9.0 -ec '
        mkdir ui
        cp -R /src/ui/src ui/
        mkdir -p ui/src/shared
        cp -R /shared/editor /shared/workbench /shared/theme.ts ui/src/shared/
        cp -R /src/init.lua /src/apps.lua /src/core /src/templates /src/sdk /src/tests .
        exec env -u TT_INSTANCE_NAME -u TT_CONFIG tarantool tests/data.lua
    '
```

默认运行 [数据测试](tests/data.lua)。可将 `tests/data.lua` 换成 [tests/activity.lua](tests/activity.lua) 或 [tests/diagnostics.lua](tests/diagnostics.lua)。运行 [维护测试](tests/maintenance.lua) 时，将最后的 `tarantool tests/data.lua` 换成 `TRAAUTH_PROJECT=project tarantool tests/maintenance.lua`。

[在线测试](tests/online.lua)需要已初始化的独立 HTTP 服务和空库。请勿对实际业务实例运行。

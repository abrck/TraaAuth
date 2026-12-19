# TraaAuth 单机服务端

桌面端通过 SSH 连接 Linux，在服务器上使用私有套接字 `/run/traaauth/manager.sock`。HTML、样式、软件页面、编辑器和管理请求都经这条连接传输。默认不发布管理端口。

[首次启动](../docs/QUICK-START.md) · [备份与升级](#停止备份与升级) · [卡密管理](#软件与卡密) · [C11 SDK](sdk/c/README.md) · [Lua SDK](../docs/LUA-SDK.md) · [独立测试](#独立测试)

## 部署

### 使用 Linux x64 离线包

按[离线包启动步骤](../docs/QUICK-START.md#用离线包启动)解压 `TraaAuth-server.tar.gz`，在解压的 `TraaAuth` 根目录执行 `sh server/start.sh --offline`。脚本从 `server/image.tar` 加载无标签的镜像，按 `server/image.id` 确认镜像后启动。启动账户、SSH、套接字权限和端口要求与下文一致。首次运行自动创建数据目录、数据库和签名身份。创建软件时复制前端、Lua 和默认配置。管理仍使用 SSH 及私有套接字，无需另设 TraaAuth 密码。

离线启动失败时可用 `sh server/start.sh --offline --foreground` 查看。再次启动原版时保留 `--offline`。如需运行修改后的核心、共享宿主、SDK 或容器内示例，请停服后去掉 `--offline`，从当前源码重建。只修改某款软件的前端或 Lua 时，在原窗口保存并验证下一次操作。

### 从源码启动

桌面和服务端共用 `shared/` 下的源码。启动脚本将编辑器、工作台和主题放进 `ui/src/shared/`，已有 `ui/template/` 和软件项目保持独立。制作离线包时，先在 `server/ui/` 下运行 `npm ci` 和 `npm run build`，随包保留生成的 `ui/src/shared/`。合并新版界面到自定义模板或旧软件时，连同 `shared/` 子目录一并核对。

源码部署保留项目根目录的 `shared/` 和 `.dockerignore`，镜像从根目录按白名单构建。用可运行 Docker 的 Linux 账户登录服务器，在项目根目录运行 `sh server/start.sh`。首次构建需要下载基础镜像、系统软件包、tarantool/http 1.9.1 源码和 npm 依赖。脚本会校验 HTTP 源码的 SHA-256，在构建容器中编译原生模块，并根据 `ui/package-lock.json` 安装依赖、构建工作台。宿主机无需安装 C 编译器、LuaJIT 开发头文件或 Node.js。

首次创建 `/run/traaauth` 时脚本可能调用 `sudo install`。无法使用 `sudo` 时，请让管理员提前创建该目录，设为启动账户所有、权限 `700`。请用服务账户执行启动脚本，确保容器 UID 与 SSH 账户一致。

公开接口使用 4 个网络线程处理 HTTP 和加解密。重放检查、Lua 授权规则和数据库事务由同一事务线程处理。

在线终端会保持长轮询连接。启动脚本将容器的文件描述符上限设为 65,536，可用 `TRAAUTH_NOFILE` 调整，重建容器后生效。可运行 `docker exec traaauth sh -c 'ulimit -n'` 查看。代理也要为客户端与上游连接预留文件描述符，使用 [Nginx 示例](deploy/nginx.conf) 时请核对主配置的 `worker_connections` 和进程上限。按一万条长轮询规划时，代理两端合计约需两万条连接，另留登录和查询余量。实际容量还取决于 CPU、内存、确认频率和业务负载。

如果另设 `TRAAUTH_USER=UID:GID`，请先准备好 `server/data`（或 `TRAAUTH_DATA` 指定的目录）、`server/resources` 和 `/run/traaauth`。前两处要允许该用户读写，套接字目录须归该用户所有、权限为 `700`。该用户还需要读写当前前端模板目录和 `server/templates`。开启维护时请一并检查下文的项目写入权限。

服务使用 Tarantool 3.9.0。授权接口默认映射到宿主机的 `127.0.0.1:8081`，管理界面和请求使用私有套接字。主机重启后，重新运行启动脚本，确保套接字目录已恢复。服务就绪后，用桌面端连接服务器并[创建软件和发卡](../docs/QUICK-START.md#创建软件并发卡)。

容器默认名为 `traaauth`，本地构建镜像默认名为 `traaauth:source`。可用 `TRAAUTH_CONTAINER`、`TRAAUTH_IMAGE` 和 `TRAAUTH_PUBLIC_PORT` 分别更改容器名、镜像名和宿主机授权端口。同名容器已存在时，脚本会停止启动流程并保留原容器。

新软件直接使用当前模板。已有软件升级时，请将 `templates/` 下的 `main.lua`、`auth.lua`、`calls.lua` 和 `activity.lua` 按需合并到 `resources/<软件 ID>/backend/`，保留自定义逻辑。会话确认改用会话内的一次性挑战，请在停服升级时一起合并 `calls.lua` 和 `activity.lua`。

### 停止、备份与升级

- **查看日志**。用 `docker logs --tail 100 traaauth` 查看服务输出。如容器在启动时就退出，Docker 会自动移除它。在项目根目录用相同环境执行 `sh server/start.sh --foreground`，直接查看启动错误。构建失败时检查终端里的下载、校验或编译错误。管理连接失败时确认 SSH 登录账户与套接字目录所有者相同，且目录权限为 `700`。
- **停止和启动**。用 `docker stop traaauth` 停止默认容器。Docker 随后移除该容器，数据和软件项目保留在宿主机。回到原项目根目录，以同一账户、同一配置再次运行 `sh server/start.sh`。客户端需要重新连接，终端需要重新登录。
- **备份**。停服后一起备份 `server/data/`（快照、WAL、卡密、签名私钥）、`server/resources/`（每款软件的完整项目）、`server/ui/src/`、`server/ui/template/`（如有）、`server/templates/`（含配置）和当前版本源码，尤其是 `server/init.lua`、`server/apps.lua`、`server/core/`。若设置了 `TRAAUTH_DATA`，备份实际数据目录。将备份放在服务目录之外，限制访问权限。
- **升级**。将新源码解包到独立目录，恢复同一次备份的数据和 `resources/`，逐项合并模板与核心的自定义改动。旧部署改过 `ui/src/` 时，在首次构建前把原模板单独放入新版 `server/ui/template/`，保留新版 `ui/src/` 用于构建。已分离的部署直接恢复 `ui/template/`。请按需合并新版模板，保留原软件自己的前端和 Lua。用原配置在新版根目录重新构建启动，需要维护时按下文开启。桌面电脑上在新版 `client` 目录运行 `npm ci` 和 `npm run tauri build`，安装新版客户端。仅运行 `npm run build` 不会更新原生管理命令。Linux 和 macOS 安装版会保留应用数据目录下的 `workspace/`。升级前备份该目录，升级后将新版 `client/src/workbench/` 的修改合并到 `workspace/src/workbench/`，保留自定义文件，然后重开客户端。
- **恢复**。升级后核对原软件的页面、签名公钥和授权结果。需要回退时，先停新服务，保留当前数据，再用旧版源码和升级前的整套备份重新启动。恢复旧数据会丢失备份后的写入。

### 在空目录演练同版恢复

先记录服务账户和原启动参数，另行安全保存外部配置与凭据。默认目录部署可以在项目根目录按下面的顺序操作。仅停止自己准备演练的实例。自定义容器名要替换命令中的 `traaauth`。使用外部 `TRAAUTH_DATA` 时要在同一次停服期间单独归档该目录，恢复到独立路径并更新变量。

```sh
docker stop traaauth
umask 077
mkdir ../recovery-check && tar -czf ../recovery-check/business.tar.gz server
cd ../recovery-check
mkdir restored && tar -xzf business.tar.gz -C restored
cd restored
sh server/start.sh --offline
```

使用源码部署时，最后一行去掉 `--offline`。原服务保持停止，避免复用正在使用的套接字、容器名和端口。以上备份包含签名私钥及业务数据，请放在受保护的位置，切勿随软件包分发。登录前对照签名公钥、软件项目、卡密、设备、积分与数据库结构，临时会话应为空。用原卡和同一设备再登录，核对查询、退出和后台状态。SSH 服务、账户和转发权限由主机管理，迁移主机需独立准备并重新核对指纹。卡密导出、源码包和镜像都不能替代业务备份。

### 升级前检查数据和客户端

使用停服备份的独立副本验证。当前版本支持空库及现行六字段 applications 库（id、name、enabled、revision、source、settings）。第五列为空字符串，设置是已保存的映射，每款软件从自己的项目加载。请同时恢复同一时间的 data、resources 和自定义模板。五字段库、含内嵌入口、缺少设置或项目策略文件的副本会被拒绝。请在原版本确认备份完整性，先在副本按原版本支持的升级流程准备完整项目。不要手工清空第五列或给所有软件覆盖同一份策略。

**本次升级需要同时发布服务端、软件业务和终端 SDK。** 加密请求只接受 `version=2`。先备份，再将现有软件的自定义内容与[新模板合并](#合并会话与设备功能)。已有软件不会被新模板覆盖。重建服务和共享工作台后重新打开窗口，终端需重新登录。管理操作仍使用 `/api/manage`。

### 服务器日志

通过 SSH 连接后，在当前服务器的软件列表或「SSH 目标」下打开「服务器日志」。核对服务器和启动时间。可见时每秒按序号读取新增记录，最新在前。暂停后可以检索和按级别筛选，选中行按显示顺序复制。更改筛选会清除选择。恢复跟随时补读仍可用的记录，切走或关闭标签后停止跟随。读取失败时先检查连接和服务状态，再点「重试」。

只有私有管理通道的服务器上下文可读。列表仅含当前进程最近 512 条固定摘要，覆盖初始化、监听、软件项目文件保存及部分请求和业务错误。无固定保留天数，重启清空。页面显示已知中断、重启和覆盖范围。摘要不含原始请求、异常、文件内容或软件标识。定位 Lua 错误请进入对应软件查看「运行诊断」。

记录模块启动前、应用未采集的输出、容器及宿主日志不在此范围。由有权限的管理员按[查看日志](#停止备份与升级)核对启动终端或已有容器输出。若没有留存，无法补回。资源维护开关与数据库结构查看不提供额外的日志访问权限。

升级前先备份，更新桌面端和服务端源码后按[升级流程](#停止备份与升级)重建服务。核心不热更新。已创建软件保留自己的工作台。如需分组展示，在升级核心后将新版模板 `server/ui/src/Diagnostics.svelte` 的改动按需合并到该软件对应文件，保留定制。新软件从当前模板创建。

### 接入运行诊断

在独立软件窗口点「运行诊断」。当终端提示「软件处理失败」时，按时间和操作找到对应记录，点「打开源码」。修正并保存后，使用原来的输入重新调用该操作。空输入试运行只检查预览。旧记录会保留，实际调用结果才能确认修复是否生效。

每款软件在当前进程中保留最近 50 组公开业务处理函数的 Lua 运行错误，按最后出现时间排序。同一软件版本、操作、错误说明、源码位置及文件版本相同的记录合并。展开次数可看首次、最后出现时间及软件版本。超过 50 组时移除最久没有再出现的一组，被移除后再次发生会重新计数。页面打开时立即读取，可见期间每 5 秒刷新，也可手动刷新。删除软件或重启服务后清空。普通拒绝、保存检查失败、管理操作和无法确定来自项目的错误不进入列表。这里不保存原始异常、请求参数、凭据或调用栈。登录、退出等业务记录仍在「会话」「绑定设备」「操作记录」中查看。

位置来自出错时实际加载的项目文件。文件标记来自元数据，仅用于提示版本变化。打开已更新的文件时，旧行号只供参考。若标签中有草稿、正在保存或比较，保留当前编辑状态。文件移动或删除后，请在资源管理器中查找现有文件。

1. 先按[停止、备份与升级](#停止备份与升级)备份。合并 `init.lua`、`apps.lua`、`core/` 和 `ui/src/` 的改动，包含 `core/events.lua`，重新构建服务镜像并启动，以更新服务端核心与共享宿主。仅重启旧镜像无法载入新核心。
2. 现有 `ui/template/` 优先于 `ui/src/`。若有独立模板或需要升级的旧软件，分别在模板和选定的 `resources/<软件 ID>/frontend/` 中新增 `Diagnostics.svelte`，合并 `Remote.svelte.ts` 的请求和标签、`SourceFile.svelte.ts` 的定位方法、`App.svelte` 的导入和打开逻辑，以及 `ActivityBar.svelte` 的入口。保留定制页、业务和配置。仅更新模板只影响之后创建的软件。
3. 使用管理白名单时，在该软件 `config/policy.lua` 的 `before_manage(ctx)` 中按需允许 `diagnostics_list`。以后修复单个软件的业务 Lua，保存后下一次调用即可验证，无需重启服务。

### 合并会话与设备功能

以下路径相对 `server/`。先按上节备份，在副本中逐项合并，保留自定义页面、授权规则和配置。更新模板只影响新建软件。

| 接入对象 | 前端文件 | Lua 目录 |
| --- | --- | --- |
| 默认模板 | `ui/src/Sessions.svelte` | `templates/` |
| 已分离的运行模板 | `ui/template/Sessions.svelte` | `templates/` |
| 指定的已有软件 | `resources/<软件 ID>/frontend/Sessions.svelte` | `resources/<软件 ID>/backend/` |

只要存在 `ui/template/`，容器启动脚本就从这里加载新软件的前端模板，关闭维护也一样。将新版 `ui/src/Sessions.svelte` 的改动合入该模板，构建共享宿主仍用 `ui/src/`。已有软件需要逐个核对自己的配置、业务和界面。

1. 先合入 `activity.lua`，提供会话状态、期限、审查关联和卡密状态判断。
2. 同步合入 `sessions.lua`、`calls.lua`、`auth.lua`、`licenses.lua`、`devices.lua` 和 `main.lua`。删除旧的 `backend/heartbeat.lua` 及其入口。合入 `config/settings.lua` 和 `config/policy.lua`，将软件选项改为 `verify_interval` 与 `session_timeout`。
3. 一起合并 `Explorer.svelte`、 `Sessions.svelte`、`ActivityBar.svelte`、`EditorArea.svelte`、`App.svelte`、`Remote.svelte.ts`、`Licenses.svelte`、`licenses.ts` 和 `Dialog.svelte`，使导航、标签和按卡跳转一致。自定义 `main.lua` 可对照 `templates/main.lua` 核对 `activity`、`devices`、`disconnect` 和 `unbind`。页面按软件提供的操作显示按钮，仍遵守 `config/policy.lua` 的管理限制。若定制了解绑规则，请同步核对 `activity.unbind_effect` 的提示与实际结果。

用新建软件和已合并的测试软件分别登录，检查自动确认、定向回调、退出和自定义业务。

### 更新资源标签操作

单击文件可预览，双击或按 Enter 可保持打开并进入编辑器。中键点击文件可保持打开，中键点击标签可关闭。编辑或拖动预览标签换位后，继续浏览不会替换它。关闭当前文件会返回最近查看的文件。

按[升级步骤](#停止备份与升级)先备份。软件工作台涉及 `ui/src/ResourceTree.svelte` 的文件中键操作和 `ui/src/EditorArea.svelte` 的关闭焦点。重新构建并部署服务端前端以更新「编辑资源」使用的内置工作台。若存在 `ui/template/`，请将这两处改动合入该独立模板，供新软件使用。已有软件按需合入各自 `resources/<软件 ID>/frontend/` 下的同名文件，保留自定义页面、Lua、配置和数据。

本地和服务器维护工作台由桌面客户端提供。更新时保留本地定制，合入 `client/src/workbench/` 下的 `SideBar.svelte`、`EditorArea.svelte`、`ServerResources.svelte`、`ServerTab.svelte.ts` 和 `SourceFile.svelte.ts`。软件窗口的 Windows 拖放配置需要使用新版桌面程序并重新打开窗口。

### 接入文件比较

先按[升级步骤](#停止备份与升级)备份。在副本中逐项合入新版 `ui/src/` 下的 `SourceFile.svelte.ts`、`EditorArea.svelte` 和 `App.svelte`，保留自定义页面及「自定义数据」的独立保存逻辑。以下路径相对 `server/`。

- **新软件**。默认使用 `ui/src/`。若存在 `ui/template/`，即使已关闭维护，新软件也从这里复制前端，需将这三个文件的改动同步合入该目录。
- **已有软件**。只合入要升级的软件的 `resources/<软件 ID>/frontend/`。模板更新不会覆盖已有项目。无需改动 Lua、迁移数据或开启维护。
- **内置编辑器**。自定义页面的「编辑资源」使用随宿主构建的工作台。按部署流程从新版 `ui/src/` 重新构建并部署服务端前端，保留独立模板。
- **桌面窗口**。要在点击软件窗口标题栏的关闭按钮时保护未保存的草稿，需重新构建并安装桌面客户端。在项目根目录下的 `client/` 中依次运行 `npm ci` 和 `npm run tauri build`，然后安装生成的安装包。仅更新服务端前端不会启用这项保护。

### 在宿主机手工构建

要沿用原来的前台启动方式，请先停止快速启动的容器。以下命令从项目根目录执行，使用 Docker、C 编译器、LuaJIT 2.1 开发头文件、curl、tar 和 sha256sum。只有源码时还需 Node.js 和 npm。若使用的交付包已含 `ui/dist/index.html`，可跳过前端构建。更新过界面宿主源码时请重新构建。

```bash
cd server
sh install-http.sh
if [ ! -f ui/dist/index.html ]; then
    (cd ui && npm ci && npm run build)
fi
sudo install -d -m 700 -o "$(id -u)" -g "$(id -g)" /run/traaauth
sh run-container.sh
```

用运行服务的 Linux 账户登录 SSH。该账户须能读写数据目录、前端模板目录、`templates` 和 `resources`，独占套接字目录。部署时保留这些工作区目录。重启主机后需重新创建 `/run/traaauth`。使用 systemd 时可设置 `RuntimeDirectory=traaauth` 和 `RuntimeDirectoryMode=0700`。容器默认使用调用用户的 UID 和 GID，必要时通过 `TRAAUTH_USER=UID:GID` 指定。容器使用 Tarantool 3.9.0，数据默认保存在 `server/data`，可用 `TRAAUTH_DATA` 指定目录。

已安装 Tarantool 3.9 和 http.server 1.9.1 的主机也能在准备好上述套接字目录和前端后直接运行 `tarantool init.lua`。使用本地编译的模块时执行以下命令。

```bash
LUA_PATH='./.deps/?.lua;;' LUA_CPATH='./.deps/?.so;;' tarantool init.lua
```

## 连接

1. 确认 SSH 服务允许该账户进行本地 Unix 套接字转发。受限的 OpenSSH 配置可能需要对该账户启用 `AllowStreamLocalForwarding local` 和 `AllowTcpForwarding local`。连接不要求开放 root 登录，尽量使用专用服务账户。
2. 在「快速开始」点击「添加服务器」，或点击「SSH 目标」右上角的加号，输入主机名或 IP、端口、用户名。使用密码时填写 SSH 账户密码。使用 SSH 密钥时选择私钥文件，加密私钥还需输入口令。对应的公钥须已配置在该账户上。
3. 本地名称可留空。点击「添加并连接」，首次连接向管理员核对目标和 SHA-256 主机指纹。核对一致后点击「信任并连接」。指纹变化时连接会停止，确认主机确实更换后再重新添加目标。也可「仅保存地址」后从首页连接。客户端本地保存目标、已确认的指纹和最近软件的名称与 ID，不保存密码和私钥。
4. 连接成功后打开以服务器命名的软件列表。选择「创建软件」或「转到软件」。每款软件都有独立窗口，重复进入会聚焦原窗口，保留标签和草稿。「返回快速开始」可切换服务器。
5. 同一服务器上的窗口复用 SSH 连接。关闭客户端或一款软件后，其他软件窗口仍可工作。需要手动断开时，先关闭该服务器上的软件窗口，再到软件列表点击「服务器菜单 → 断开连接」。

## 只读查看数据库结构

使用同版桌面宿主和工作台，从已连接服务器的软件列表或 SSH 目标打开「数据库结构」。先核对标签里的服务器地址。展开空间可看字段名称与类型，以及主键、索引类型、唯一性和组成顺序。未声明格式时按字段序号显示索引，从 1 开始计数。刷新失败会清除旧结果，恢复连接后可重试。

服务器只接受来自私有管理套接字、未指定软件或维护作用域的结构请求。结构页只列出 TraaAuth 的四个核心空间及 Tarantool 系统空间，不读取业务行、密钥值和默认值。没有结构写操作，无需开启资源维护。仅有软件权限、软件业务、公开授权以及 TCP 管理均不能读取。拥有完整私有管理套接字权限的身份仍有服务器管理能力。

按软件 ID 与键区分的自定义数据保存在 `application_data`。积分是记录中的 JSON 属性。新增普通属性请在对应软件的「自定义数据」编辑，无需改共享空间或补写其他软件的数据。

升级前按[停止、备份与升级](#停止备份与升级)备份。容器部署需将新版 `core/http.lua`、`core/store.lua` 纳入镜像并重新构建部署。直接运行源码的部署需更新核心并重启。桌面端请同步更新宿主和前端，保留本地定制。单独替换界面文件或仅重启旧镜像无法启用此功能。

## 服务器资源

维护默认关闭。只为可信的 SSH 维护账户开启。该账户沿用服务账户的权限，能修改下次启动时以服务身份运行的代码。若已有容器，先[停止并备份](#停止备份与升级)。在 Linux 项目根目录运行以下命令。

```sh
TRAAUTH_MAINTENANCE=1 sh server/start.sh
```

在桌面主窗口「快速开始」连接目标，在软件列表点击「服务器资源」，或展开「远程资源管理器 → SSH 目标 → 当前服务器 → 资源」。未开启时，软件列表会显示「资源维护未开启」和「维护帮助」。连接失败先核对主机与端口。能通过 SSH 认证但打不开管理套接字时，请核对服务状态、套接字目录权限和 SSH 转发设置。

服务器文件和本地文件共用主窗口标签栏与编辑器。远程标签显示文件名和 SSH 地址。同一路径在不同目标上有独立的内容、查找和草稿。断开后草稿留在当前窗口，重新连接原目标再核对。保存前核对服务器和文件路径。对当前文件使用「保存」或 Ctrl+S。保存请求上限为 512 KiB，包含原文、新内容和 JSON 格式。遇到冲突，用「核对远端」比较内容，可保留草稿或确认采用服务器版本。

维护请求须经私有 `manager.sock` 并由桌面端显式指定维护作用域（`X-Traaauth-Software: maintenance`）。服务器未开启维护时会返回 403，提示「此服务器未启用资源维护」。兼容 TCP 管理接口、启动页（`launcher`）、软件窗口和公开接口均不能写核心。请勿向其他账户共享套接字或通过代理转发维护作用域。无法进入时，核对客户端版本、启动开关和 SSH 账户，能列出软件不代表可以维护。

| 服务器资源 | 允许的操作与生效时间 |
| --- | --- |
| `/ui/src/`、`/templates/`（含 `/templates/config/`） | 可新建文件夹和普通文件、编辑文本、预览图片。可在同一可写根目录内移动或改名。根目录和受保护入口不能改名或删除。保存后创建的软件获得新前端、业务和配置，无需重启。已有软件不变。 |
| `/init.lua`、`/apps.lua` 和 `/core/` 中的 `channel.lua`、`data.lua`、`desktop.lua`、`http.lua`、`runtime.lua`、`store.lua`、`workspace.lua` | 只允许修改内容。保存时仅检查 Lua 语法，当前进程继续运行原代码。按提示重建或重启后影响整台服务。 |
| `/sdk/`、`/examples/` | 只读，供查阅。 |

部署时传入的维护开关、端口、运行用户与目录挂载由启动流程读取。改变这些设置需按原方式重新创建容器。维护开关不改变软件授权规则。私有套接字用于服务器管理，软件窗口按软件 ID 限定请求范围。当前没有独立的单软件管理员登录。

每款软件的项目从「转到软件」进入。在该软件窗口保存前端后核对已打开的页面，保存业务 Lua 或软件配置后用下一次相关业务请求核对。数据库、密钥、SSH 凭据、日志、依赖和构建产物不在维护范围内。

**默认前端的实际位置**。两种容器入口首次开启维护时，若 `server/ui/template/` 不存在，启动脚本将 `server/ui/src/` 独立复制到这个目录。资源树仍显示 `/ui/src/`，例如 `/ui/src/Overview.svelte` 保存到宿主机 `server/ui/template/Overview.svelte`。后续启动即使关闭维护，也会继续挂载现有模板。未开启过维护且没有这个目录时沿用 `server/ui/src/`。模板目录需允许容器用户读写。构建只使用原来的 `ui/src/` 和 `ui/host/`，以免自定义模板影响启动页或已有软件的内置恢复界面。直接运行 Tarantool 不经过挂载脚本，不提供上述目录分离。建议通过这两个容器入口启用维护。

**核心与其他文件**。两种容器启动方式在开启维护时都会把宿主机整个 `server/` 额外挂到 `/project:rw`，设置 `TRAAUTH_PROJECT=/project` 和 `TRAAUTH_MAINTENANCE=1`。维护路径 `/apps.lua` 对应宿主机 `server/apps.lua`。容器用户需要在 `server/` 和 `server/core/` 内创建临时文件并替换原文件的权限。上述前端模板、`server/templates/`、`server/resources/` 分别挂到 `/work/ui/src/`、`/work/templates/`、`/work/resources/`。数据仍挂在 `/data`。

**使核心修改生效**。默认容器从镜像里的 `/work` 加载核心。先保存草稿并核对宿主机源码，再运行 `docker stop traaauth`，回到同一项目根目录，用原配置运行 `sh server/start.sh` 重建并启动。需要继续维护时再次加上 `TRAAUTH_MAINTENANCE=1`。重新连接后用相同输入核对结果。

[手工构建](#在宿主机手工构建)时 `/work` 仍是宿主机 `server/` 的只读挂载，在 `server/` 下用 `TRAAUTH_MAINTENANCE=1 sh run-container.sh` 启动，保存核心后停掉旧容器并重跑该命令即可。两种方式下次启动时不设置维护开关即可关闭维护。

**保存或启动失败**。编辑器只预检单个可编译的 Svelte、TypeScript 或 CSS 文件，保存后仍需新建软件确认模块依赖和运行结果。模板编译或 Lua 检查报错时，在对应文件标签中修正后重试。写入失败时核对宿主机目录权限。语法通过仍可能有运行错误。若核心或模板导致服务无法启动，查看[启动日志](#停止备份与升级)，停掉仍在运行的故障容器，通过 SSH 从备份恢复宿主机对应源码，再按原方式重建启动。例如，服务已停止，且已将备份根目录设置为 `BACKUP` 时，在项目根目录执行 `cp "$BACKUP/server/apps.lua" server/apps.lua`，核对内容，再运行 `TRAAUTH_MAINTENANCE=1 sh server/start.sh`。单独恢复源码时保留现有数据库和软件项目。

## 软件项目

创建软件时，服务端将工作台、Lua 业务和默认配置复制到 `resources/<软件 ID>/`。模板后续变动只影响新软件。已有软件直接加载自己的项目目录。启动时不迁移内嵌源码，不补写配置。升级前同时备份数据卷与项目目录。保留应用数据却丢失资源目录时，应从备份恢复。

| 项目路径 | 用途 |
| --- | --- |
| `frontend/App.svelte` | 工作台入口。活动栏、资源树、概览、卡密、会话和自定义数据页都来自本项目 |
| `backend/main.lua` | 注册管理和公开业务。登录、确认、回调、设备和卡密规则在同目录的模块中 |
| `config/settings.lua` | 验证间隔和会话有效期。软件选项明确指定的值优先 |
| `config/policy.lua` | 当前软件的选项校验、会话重置条件和管理操作限制 |
| `resources/` | 图片、文档及自定义资源。也可在项目根目录创建其他文件和目录 |

创建软件使用模板里的选项规则。编辑时，`settings(value, previous)` 返回保存的选项、错误原因、是否清理临时会话。`before_manage(ctx)` 在执行管理动作前检查该软件自己的规则。保存后下一次操作生效。公开登录和授权确认不执行管理规则。升级前核对每个项目自己的策略文件，保留已有界面。新模板的编辑框按需读取当前配置，仅在修改相应选项后覆盖继承值。

软件窗口只访问当前项目。保存被引用的 Svelte、TypeScript 或 CSS 后，当前窗口更新工作台。编译失败时保留可编辑草稿。在资源管理器里新建、保存、移动或删除 Lua 文件时，服务端会先按变更后的目录试加载入口和配置。试加载失败时保留原文件和运行中的规则。移动被引用的模块时，可以先在新位置创建文件，再改引用，最后删除旧文件。成功后下一次请求使用新实现。客户端使用 Ctrl+S，macOS 也可用 Command+S。触屏窄窗口在有未保存文件时提供保存按钮。

软件窗口负责接收当前项目的变更。完全替换 `frontend/App.svelte` 后，页面引用的模块仍会自动更新。工作台内保存会通知同一软件的其他在线窗口。直接在服务器磁盘上改文件时，窗口约每 4 秒复查一次，回到前台时也会刷新。

如果自定义界面没有挂载原来的编辑器，点击右下角「编辑资源」，或按 Ctrl+Shift+E（macOS 为 Command+Shift+E），临时打开同一软件的工作台。这里可以继续编辑原有草稿，或直接修改 `frontend/App.svelte`。保存时保留编辑器，点击「返回软件」或再次按快捷键查看已保存的界面。切换时保留本窗口内的未保存内容，关闭窗口前请保存需要保留的草稿。

在软件的资源管理器里，可以将本地文件或整个文件夹拖到目标文件夹或软件名称上。拖到文件上时，资源会上传到该文件所在的目录。也可以点击工具栏的「导入文件或文件夹」，或右键文件夹或软件名称，选择「导入文件…」或「导入文件夹…」。

导入时保留顶层目录和子目录，合并同名目录。要保留空目录，请使用拖放。文件夹选择器只提供包含文件的路径。工作区隐藏项和常见签名凭据会跳过。可以一次导入多个文件，替换同名文件前会逐项询问。若服务器上的文件已经变化，需要刷新后重新导入。

右键文件选择「下载」会取得服务器上已保存的原始内容。普通文件的导入和下载上限为 8 MiB，每块最多 256 KiB。每款软件同时接收一个分块上传，未完成的传输在 3 分钟后失效。导入的工作台代码上限为 512 KiB，Lua 模块上限为 64 KiB。

要让已有软件支持拖放和导入文件夹，请把 `server/ui/src/` 中 `files.ts`、`ResourceTree.svelte` 和 `Explorer.svelte` 的改动合入该软件的 `frontend/` 目录。使用独立模板时，同步合入 `server/ui/template/`。

在 `frontend/App.svelte` 中可直接引用项目里的图片、字体和 JSON。例如，将 `logo.png` 和 `settings.json` 导入本软件的 `resources/` 后，可在已有的脚本块里加入以下两行。

```ts
import logo from '../resources/logo.png';
import settings from '../resources/settings.json';
```

在页面中写入 `<img src={logo} alt={settings.title} />` 即可使用它们。替换图片或保存 JSON 后，打开的工作台会自动更新。只有实际引用的资源才会随页面读取。已有软件保留自己的工作台源码，升级服务端不会覆盖自定义界面。旧工作台需要自行合入模板的资源树、工具栏及文件传输代码才能显示新入口。

Lua 可用 `require("auth")` 解析本项目的模块，先查项目根目录，再查 backend。读取普通资源可调用 `ctx.read_resource("resources/说明.txt")`。可读文本上限 512 KiB。管理请求上限 512 KiB，含原文、修改内容和 JSON 开销。PNG、JPEG、GIF 和 WebP 可预览。删除软件保留磁盘目录，删除业务数据和运行中的会话。

### 处理文件冲突

别人先保存了同一文件时，软件页面运行最近成功加载的服务器版本。若本地有不同的草稿，点击「比较更改」，可复制只读的「服务器版本」，继续编辑「本地草稿」。服务器再次更新后，请重新核对。

- **关闭比较**保留草稿和冲突。文件已删除、无法按文本打开或读取失败时，可先复制草稿，待文件恢复后「重新读取」。
- **采用服务器版本**会替换草稿，可撤销。手动改到双方内容一致也会清除冲突和未保存标记。撤销后若内容再次不同，标签恢复为未保存。
- **完成合并**保留整理后的草稿。仍有差异时，点击「保存」或按 Ctrl+S 才会写入当前文件。若服务器原文已改变，保存会被拒绝，草稿仍保留。

## Web 与跨平台

在 Nginx 的 http 块加载 `deploy/nginx.conf`。示例使用一个独立运行的 Nginx 实例，其工作进程须能访问 TraaAuth 私有套接字。不要把套接字改为全员可读写。更换管理域名、通配子域、证书、密码文件和对外业务域名。管理站点使用 HTTPS 和独立的 HTTP Basic 身份验证。只给可信管理员账户。每款软件使用独立的域名。快速开始只允许列出和创建软件。域名绑定由 Nginx 覆盖写入，浏览器不持有服务端管理令牌。公开业务端口只转发签名密钥和加密信封。

管理站点可从支持安装的浏览器添加到桌面或主屏幕。应用不缓存授权响应，无法离线授权。触屏设备在当前视图进入软件，保存或关闭草稿后可从底栏返回软件列表。桌面浏览器在新页面进入。移动端从「快速开始」连接可信的 HTTPS 管理站点，最近使用的 12 个地址保存在本机，未保存密码。进入软件后可从底栏返回软件列表，再点击「切换服务器」回到本机。远程工作台不具备本地 IPC 权限。Android 使用原生对话框响应部署示例中的 Basic 登录（域为 `TraaAuth`）。登录管理站和软件时分别核对 HTTPS 主机与端口。应用不向软件页面传递管理站密码。系统返回键按访问历史返回，未保存的编辑会提示确认。其他移动 WebView 需要支持部署的登录方式。

桌面端在 client 目录运行 `npm run tauri build`。Windows 使用 NSIS。macOS 和 Linux 在首次使用时将安装资源复制到当前用户的可写应用目录。移动端在配置对应原生 SDK 的主机上先运行 `npm run tauri android init` 或 `npm run tauri ios init`，再运行同一命令并将 init 换成 build。iOS 与 iPadOS 共用 iOS 工程。

## 软件与卡密

1. 在服务器的软件列表旁点击「创建软件」，填写名称、描述和登录选项，点击「创建并打开」。创建成功后若开窗失败，请点击「重新打开」。在「概览」查看统计、进入「软件设置」或「接入信息」。在资源管理器中右键软件名称可以启用、停用或删除该软件。「文件 → 试运行 main.lua」只调用已保存的 run 函数。
2. 从活动栏打开「卡密管理」，点击「生成卡密」。随机生成默认使用大小写字母和数字，总长 16 位，可设为 8–64 位。例如前缀 VIP- 占 4 位，剩下 12 位随机字符，至少要保留 6 位。每次可生成 1–10000 张，按每批最多 100 张提交。选「指定卡密」可发一张自定的卡，规则与导入相同，长度 1–128 字节，不含空白、逗号或控制字符。重名不会覆盖。新发卡默认可解绑一次，填 0 可禁止自助解绑。旧卡和详细导入保留原值。限时卡通常从首次登录起算，月卡、季卡、年卡分别为 30、90、365 天。
3. 完成后保留原筛选。点击「查看本次生成」或「查看本次导入」可再次复制此次写入的卡密。结果只在当前页面保留最近一次。列表可直接复制卡密，旧记录只有摘要时显示 ID，原卡仍可使用。新卡原文随记录保存在服务端，数据文件和备份需限制访问。终端登录和确认接口不会返回卡密。
4. 用卡密、备注或状态查找，打开「筛选」可选类型、来源、首次绑定 IP 和时间。选「未来 7 天到期」只筛到期时间。点击日期表头独立排序，无日期的卡放在最后。全选和反选只影响当前页。翻页、排序和切换每页条数保留选择，缩小筛选范围会取消不再显示的选择。复制和导出已选卡时按当前排序跨页输出。列表不超过 300 张时每 10 秒自动刷新，超过后需手动刷新。刷新失败时请核对上次成功时间。
5. 点击「导出卡密」可选本页、已选或全部筛选结果。需要保留授权参数时选择「包含详细信息」，优先使用 JSON。行末「更多操作」可编辑、查看详情或调整状态。冻结会暂停尚未到期的有效期，解冻时补回冻结时间。封禁只阻止使用。删除前请核对软件和卡密尾部或所选范围，删除不可恢复。
6. 从单张卡的「更多操作」选择「查看会话」「查看绑定设备」或「查看操作记录」。也可从活动栏直接打开对应页面，详情见[会话与设备](#会话与设备)。

概览按工作台所在时区统计最近 7 天的新增和首次激活。总卡密包含现存的所有卡密，已激活包含有首次登录记录的卡密。环形图把每张卡密计入一个当前状态。在线会话单独统计，包含免费模式的会话。已激活的卡密可以没有在线会话。

### 编辑、续期与导入

在卡密行打开「更多操作 → 编辑」。只改备注可以直接保存，在线用户无需重新登录。原样保存没有写入。要延长一天，选「延长」，填 24 小时，点击「预览调整」，核对后再保存。

- 激活后从原到期时间增减。月卡续期仍为月卡。已过期的卡从旧到期时间续算，延长期不足时仍过期。延长未到期的卡保留会话，下次授权确认以新到期时间为准。
- 未激活卡调整的是首次登录可用时长。整天卡增加整天仍以天计，不足一天的部分以小时保存。「重新设置」对已激活卡从保存时起算。永久卡可以照常使用，编辑时不提供转永久选项。
- 修改设备上限、可解绑次数、缩短或重设有效期会结束该卡当前会话。封禁、冻结、解绑仍按软件原有策略处理。

**导入前核对。** 单列 TXT 每行一张，按表单补充参数。详细 TXT 按表头和制表符识别，另支持带表头的 CSV 和 JSON 数组。文件中的天数、小时数、永久标志、激活和到期时间、设备上限、可解绑次数与备注优先。缺失的参数才用表单值。只有到期时间且没有原始时长的详细卡保留固定到期时间。旧导出中的本地日期按导入机器的时区解释。备注有换行或制表符、CSV 带防公式前缀时请用 JSON。

点击「解析预估」核对逐卡参数和跳过项。预估和取消不写入。已有卡不覆盖，同一文件中参数冲突的重复卡会被拒绝。详细导入需勾选「接受以上差异」后确认。每批最多 100 张，若可导入项发生变化，该批取消并提示重新预估，之前成功的批次仍保留。

**备份与升级。** 导出文件含卡密原文，须妥善保管。导入在目标软件重新建卡，不迁移原软件、创建记录、设备绑定、首次 IP、审查、会话、积分或定制代码。不能安全保留的封禁和冻结卡会被拒绝。完整恢复需按[停止、备份与升级](#停止备份与升级)保存数据库、身份和独立软件项目。

新模板只用于新软件。已有软件先备份，再对照自身定制合并 `backend/issuance.lua`、`backend/licenses.lua`、`backend/devices.lua`、`config/policy.lua` 和 `frontend/` 下对应的卡密、会话及设置文件。先合并业务再合并界面，保留自己的授权策略与设置。指定发卡需要软件的 `issue` 支持 `key` 参数，旧业务可能忽略它并生成随机卡。请先在测试副本核对返回值。新管理操作 `preview_license` 仅预览，不保存。`import_preview` 返回与输入行一一对应的 `plan`，1 为写入，0 为跳过，工作台按原批次传回 `import_cards`。主窗口创建表单使用客户端的 `src/workbench/QuickStart.svelte`。仅更新服务程序不会替换已有软件内的文件。

### 会话与设备

从「快速开始」连接服务器，点击「转到软件」，从活动栏打开「会话」「绑定设备」或「操作记录」。从卡密进入会限定该卡，页面顶部显示当前范围。「清除筛选」解除范围和查询。日常查看和操作无需开启服务器维护。甲、乙在同一张卡的两台设备上登录，甲正常退出后，刷新可见「在线 1」「近期记录 2」。甲显示「已退出」，乙仍在线，两台设备仍绑定。

- **会话**。搜索卡密、会话 ID、IP 或设备指纹，点击「展开详情」查看登录时间、最近活动后的预计到期时间和已知的结束时间。筛选只改变命中条数。会话页在活动时每 10 秒刷新，概览每 15 秒刷新。需要对照时可分别手动刷新，刷新不会续期。
- **结束会话**。核对会话 ID、登录时间和设备再确认。只结束选中的登录，保留设备绑定、解绑次数、卡密有效期及其他登录。服务端会唤醒该会话正在等待的请求。若提示会话已结束，请核对刷新后的记录。
- **绑定设备**。登录次数按该卡与这台设备统计。设备上限表示整张卡最多能绑定多少台。展开详情可核对或复制完整设备指纹。「查看会话」只查本卡与这台设备。「查看整台设备会话」可看同一软件中该设备的全部近期登录。管理员解绑不扣自助次数，会结束该卡的所有会话。核对确认框中的软件、卡、设备及实际策略，重置会清除全部绑定和首次绑定记录。卡密页解绑会解除所选卡密的全部绑定。
- **操作记录**。每款软件持久保留最近 500 条事件，最新在前。展开详情可核对会话 ID、设备指纹和 IP。旧事件可能没有会话 ID，不能只凭相同的卡密、设备或 IP 确认是哪次登录。

从登录或最后一次成功确认起计算会话有效期。卡密先到期时显示「卡密到期」。未按时确认时显示「会话超时」。缺少结束依据时显示「已离线」，无法确认的时间显示「未记录」。

近期记录保留至会话预计到期后 5 分钟，提前退出或管理员结束不会重新计时。重启服务会清空在线会话和近期记录，终端需重新登录。卡密、设备绑定、审查事件和「自定义数据」中的自定义持久记录仍保留。

### 登录选项

- 新软件默认开启**校验设备**。开启时，按每张卡密的设备限制绑定，默认一台。关闭时，不同设备标识可同时登录，同一个设备标识只占用一个会话。没有提供标识的请求共享一个名额。设备标识由终端提供，不能证明硬件身份。
- **免费模式**开启时，任意字符串均可作为卡密联网登录，跳过设备绑定和卡密激活，仍需联网。更改免费模式、设备校验、验证间隔、会话有效期或停用软件都会结束现有会话。
- 旧软件在未指定校验策略时沿用每张卡原有的设备上限。未设置上限时，同一张卡只允许一个会话。已创建的软件继续读取自己的项目，见[合并会话与设备功能](#合并会话与设备功能)。

### IP 和客户端更新

卡密列表、详情和详细导出使用首次绑定 IP。旧卡未记录该地址时显示「未记录」。会话、设备和审查分别显示对应请求的 IP。默认记录直连地址。使用反向代理时，将 `TRAAUTH_TRUSTED_PROXY` 设为该代理连接服务端时使用的 IP，并由代理覆盖 `X-Real-IP` 请求头。其他来源的转发地址会被忽略。

开启自动更新后，SDK 通过 on_update(version, url) 将 HTTPS 更新地址和版本交给接入软件的更新程序。接入软件负责校验和安装。用户可调用 client.unbind() 自主解绑，成功后须重新登录。

## 终端接口

公开服务默认监听 `127.0.0.1:8081`。授权终端通过纯 HTTP 发送 JSON 信封。前置代理能观察时间、IP 和报文大小。软件 ID、操作、卡密、设备、会话和业务响应由终端与 Tarantool 进程加解密。管理端的 SSH 和 HTTPS 与此通道分离。

1. 从已验证身份的软件窗口「概览 → 接入信息」取得 Ed25519 签名公钥，随终端发布。不要从未验证的 HTTP 首次请求接受签名公钥。私钥保存在服务端数据库，迁移要保留，替换后需要更新终端公钥。
2. `POST /api/key` 返回带签名的临时 X25519 公钥和过期时间。SDK 使用预置公钥验签。保持两端时钟同步。接收密钥有效期 60 秒，每 30 秒轮换，重启后临时密钥失效。
3. `POST /api/call` 传送单次 HPKE 封装。实现采用 RFC 9180 基本模式、X25519、HKDF-SHA256 与 ChaCha20-Poly1305。响应密钥和随机数按不同标签从当前请求的导出密钥派生。每个接收密钥最多记录 131072 次已验证的封装，重复请求拒绝执行。失败不自动重试，不降级为明文。
4. SDK 还原业务状态和结果。单个业务输入限 16 KiB。公开业务仅接受正式 SDK 的加密调用。升级前先更新旧终端和桌面客户端，管理请求统一使用 /api/manage。

| 操作名 | JSON 字段 | 成功结果 |
| --- | --- | --- |
| login | key，绑定时还需 device | session、valid_for（秒）、expires（限时卡） |
| poll | session | type 为 verify、call 或 idle |
| confirm | session、challenge | valid_for（秒） |
| reply | session、id、result 或 error | accepted |
| unbind | session | unbound、remaining |
| logout | session | logged_out |

登录冲突返回 409，软件停用、授权无效、到期和设备超限返回 403，无效会话返回 401。解绑、封禁、撤销或停用会立即作废相应的服务端会话。正在等待的终端会被唤醒并重新验证。需要逐次验证的操作应先获得服务端确认。

默认由服务端在登录后 5–10 秒内错开发起首次确认，之后每 10 秒确认一次。SDK 保持一个加密长轮询请求，单次最多等待 20 秒，代理读取超时应高于此值。收到 `verify` 时，SDK 回传本次的一次性 `challenge`。只有成功确认才能续期。默认 30 秒未完成确认就释放名额，卡密到期会提前失效。断网、超时或验证失败后，宿主应停用受保护功能，重新登录成功后再恢复。永久卡仍需联网。重启服务后所有会话都要重新建立。

### 服务端调用客户端函数

终端先通过 [C11 的 `traa_on`](sdk/c/README.md) 或 [Lua 的 `client.on`](../docs/LUA-SDK.md) 注册 `app_version`。用管理操作 `activity` 的 `mode='sessions'` 取得本软件在线记录的 `id`，传入 `session_id`。不要传登录凭据。

在有权限的服务端 Lua 管理函数中发起调用。默认模板已经提供 `client_call` 和 `client_result` 两个管理操作，分别对应下面的提交和查询。

```lua
local calls = require('calls')
local function query_version(ctx)
    local id = calls.request(ctx, ctx.input.session_id, 'app_version', {})
    return {id=id}
end

local function read_version(ctx)
    return calls.result(ctx, ctx.input.id)
end
```

先返回调用 ID，让事务提交。另一次请求再用该 ID 查询。`pending` 表示仍在等待，`done` 可读取 `result.version`，`error` 可读取 `error`，`expired` 表示已过期或不存在。每次登录最多一项待答调用，30 秒未答复即过期，完成结果保留 60 秒。只传业务数据，按客户端登记的函数名分发。回调结果不能代替服务端授权判断。

## Lua SDK

在 Linux 服务器的项目根目录执行 `sh server/examples/first-login.sh`。默认示例登录后立即退出。需要保持在线时按下文接入积分示例并使用 `--points`。示例通过 `docker exec` 在运行中的容器内调用 [Lua SDK 示例](examples/first-login.lua)，不需要在宿主机安装 Tarantool。按提示逐行输入软件 ID、签名公钥和卡密。前两项来自通过 SSH 连接的软件「概览 → 接入信息」，卡密来自该软件的「卡密管理」。交互输入卡密时关闭回显，请勿将卡密写入命令行或日志。

- `TRAAUTH_CONTAINER` 指定容器名，默认 `traaauth`。`TRAAUTH_URL` 指定容器内可达的授权地址，不带结尾斜杠。默认 `http://127.0.0.1:8081` 访问同一容器内的服务，更换宿主机映射端口不影响这个地址。
- `TRAAUTH_DEVICE` 指定设备标识，默认 `first-login`。开启设备校验时，首次登录会占用设备名额。用同一标识重复验证。
- 「授权无效」时核对卡密和软件 ID 是否属于同一款软件。「无法连接验证服务器」时检查地址、签名公钥和两端时钟。对外接入可参考 [Nginx 配置](deploy/nginx.conf)中授权域名的两个转发路径，管理站点需另配 HTTPS 和身份验证。

### 接入自己的软件

复制 `sdk/` 下的 Lua 文件。宿主提供 `post_json(path, body, timeout)`，返回 HTTP 状态码与解码后的 JSON 对象。按 SDK 传入的秒数设置超时，空对象发送 `{}`。参阅[接入指南](../docs/LUA-SDK.md)。

```lua
local sdk = require("sdk.traaauth")
local client = sdk.new(app_id, post_json, {
    public_key = pinned_signing_key,
    on_stop = disable_features,
})
client.on('app_version', function() return {version='1.2.3'} end)
local ok, reason = client.login(key, device_id)
if not ok then return disable_features(reason) end
enable_features()
```

SDK 通过后台 fiber 自动监听。宿主检查 `client.authorized()`，在 `on_stop(reason)` 中停用受保护功能。正常退出调用 `client.logout()`。

正常退出后，同一进程连接同一服务和软件时，可以继续用原来的 `client.login(key, device_id)` 重新登录。已校验的接收公钥仍可用时，SDK 会省去一次 `/api/key` 请求，接近到期时会自动刷新。每次登录都要等待服务器确认。切换服务或软件时，使用对应的签名公钥和软件 ID 创建新客户端。

### 登录后调用自定义业务

在 `client.login` 成功后、`client.logout` 之前，用同一个客户端调用软件 `public` 表里的函数。下节给测试软件加上 `my_points` 后，在终端这样查询。

```lua
local result, reason = client.call('my_points', {})
if not result then return nil, reason end
print('我的积分', result.points)
```

- `client.call(action, input)` 返回业务函数的数据表，失败返回 `nil, reason`。`input` 可省略，用具名字段传参，例如 `{ with_unit = true }`。SDK 复制顶层字段并加入当前会话，不改动原表。不要传 `session`。操作名以字母或下划线开头，其余字符可用字母、数字和下划线。登录、退出、解绑使用专用方法，确认和回执由 SDK 自动处理。
- 复用登录时的签名校验和加密通道。正常调用发送一次业务请求，接收公钥接近到期时另行取钥。不会自动重试。含会话的 JSON 输入最多 16 KiB，结果最多 64 KiB。查询不会延长授权。
- 未登录、已退出或已过期时，调用提示「请重新登录」。`401` 表示会话失效。连接或验证失败时 SDK 结束会话并通知 `on_stop`。
- 普通业务拒绝请用 `403`、`422` 等合适的状态。此类拒绝、未登记操作的「接口不存在」和业务异常的「软件处理失败」都不会结束有效会话。失败时不要继续使用上一次的结果。示例会保留有效登录，修正业务后可按回车重查。遇到「软件处理失败」，在当前软件的[运行诊断](#接入运行诊断)中找到操作，打开源码修复并保存，再用原输入查询。

### 示例：查询我的积分

用默认模板新建一款卡密测试软件，保留默认验证间隔，生成一张测试卡。下面只修改这款软件。旧项目若已定制登录或会话结构，先核对相应字段。此例与下文的固定键 `points:member-001` 无关。

**1. 登录时创建本卡的记录。** 在软件窗口的「资源管理器」打开 `backend/auth.lua`。在 `login(ctx)` 内的 `ctx.data.set('license:'..id,card)` 后、`return sessions.start(...)` 前插入以下代码，按 Ctrl+S 保存。

```lua
    local points_key = 'points:' .. id
    if ctx.data.get(points_key) == nil then
        ctx.data.set(points_key, { label = '测试会员', points = 100 })
    end
```

**2. 公开查询函数。** 打开 `backend/main.lua`，在文件末尾的 `return {` 正上方、管理分支的 `end` 之后插入以下函数。

```lua
local function my_points(ctx)
    local _, live = sessions.check(ctx)
    local id = live.info.license
    if not id then ctx.reject(403, '该会话没有卡密积分') end

    local record = ctx.data.get('points:' .. id)
    if record == nil then ctx.reject(404, '还没有积分记录') end
    if type(record) ~= 'table' or type(record.points) ~= 'number' then
        ctx.reject(422, '积分记录格式不正确')
    end
    local result = { points = record.points }
    if ctx.input.with_unit == true then result.unit = '分' end
    return result
end
```

在同一文件末尾已有的 `public = {` 下一行加入 `my_points = my_points,`，保留其余操作，按 Ctrl+S 保存。`public` 允许终端发起请求。需要登录的操作必须在服务端检查会话和业务权限。本例只读当前会话关联的卡，不接受调用者指定记录归属。免费会话没有卡密积分。「文件 → 试运行 main.lua」不带真实会话和数据，请用以下命令验证。

**3. 在终端查询。** 使用包含本示例的源码和容器，在 Linux 项目根目录运行。沿用 [Lua SDK](#lua-sdk) 的 Docker 环境、容器选项和输入顺序，宿主机不用另装 Lua。依次输入软件 ID、签名公钥和卡密，每项按一次回车。此模式下终端输入均不回显。

```sh
sh server/examples/first-login.sh --points
```

看到「我的积分：100」后保留终端。在这个软件的「自定义数据」中输入前缀 `points:`，点击「筛选」，打开刚创建的记录。只把 `points` 从 `100` 改为 `125`，保留 `label`。先回到终端按回车，仍显示 `100`。在工作台按一次 Ctrl+S，看到「已保存」后回终端按回车，显示「我的积分：125」。等待时 SDK 会继续接收服务端的确认请求。完成所有查询后输入 `q` 回车退出。若最后一次查询仍然失败，示例会在注销后以状态码 1 结束。重登不会覆盖已有积分，包括 `0`。要区分多张卡，可以每登录一张就在自定义数据页给新记录改一个不同的 `label`。

**在同一登录中验证删除和重建。** 先只登录一张测试卡，在「自定义数据」按 `points:` 筛选，记下该卡的完整键。保存 125 后，点击「删除记录」并取消，按回车仍应读到 125。核对软件和键后确认删除，再按回车会提示「还没有积分记录」。保持终端运行，用原键新建 `{"label":"测试会员","points":0}` 并保存，再按回车读到 0。此时再输入 `q` 退出。期间不要重新登录，登录示例会为缺失的记录补回 100。其他卡和其他软件各自独立。

还可以把函数中的 `if ctx.input.with_unit == true then result.unit = '分' end` 改成 `result.unit = '分'`，保存后在退出前再按回车，查看返回的单位。其他软件保持原样。

**接入已有项目。** 先完成[版本升级](#停止备份与升级)。在指定软件中合入上述两段 Lua 并登记操作。日常修改软件的 Lua 或数据后，可在同一会话中再次查询验证。

## 自定义业务

`main.lua` 可以返回旧式文本函数，或返回包含 `run`、`manage`、`public` 的操作表。`run` 沿用 `ctx.name` 和 `ctx.input` 文本预览。保存时只检查操作声明和预览，不执行具体的管理或终端操作。`manage` 只接受管理请求，`public` 只接受终端请求。保存后下一次请求使用新源码。工作台根据 `manage` 的操作名显示功能。`overview` 提供分段统计，`licenses` 提供游标列表，`issue` 生成单张卡密，`issue_many` 支持批量生成。`unbind`、`ban`、`unban`、`revoke` 接受单个 `id` 或最多 20 个 `ids`。自定义脚本可通过 `ctx.settings` 读取软件选项。

业务函数接收 `ctx.input` 参数表，返回可编码为 JSON 的表，结果上限 64 KiB。每次调用使用单独的事务。抛出异常或用 `ctx.reject(4xx, message)` 拒绝时，持久数据和临时数据一同回滚。服务端不会向终端返回脚本异常详情。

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

### 创建第一条测试积分记录

1. 从主窗口「转到软件」，打开测试软件的「自定义数据」。空页点击「填入积分示例」，只填本地草稿。已有记录时可点击「新建记录」手动输入，无需修改 Lua。
2. 核对键（记录名）`points:member-001` 和记录内容 `{"label":"测试会员","points":100}`。点击「创建」或按 Ctrl+S 才写入。若键已存在，原记录不会被覆盖。请换一个未使用的测试键。
3. 创建后键固定。把 `100` 改成 `125` 并保存。返回列表，点击「查看刚创建的记录」，核对 `label` 和 `points`。新记录被原前缀或页码隐藏时也能直接查看。
4. 点击「删除记录」，核对软件、完整键和删除后果。先取消或按 Esc，确认记录仍在。试完后再次点击「删除记录」并确认。回到列表，按该键筛选，确认演示记录已消失。**删除无法撤销，回滚源码也无法恢复已删除的业务记录。**

该固定键仅用于练习，与[按卡查询](#示例查询我的积分)的键无关。开发者可以在该软件的 Lua 业务中用 `ctx.data.get('points:member-001')` 读取，用 `ctx.data.set('points:member-001', {label='测试会员', points=100})` 写入。后者会替换原值，请只在确实需要写入时调用。「文件 → 试运行 main.lua」没有 `ctx.data`。

### 查看和编辑自定义数据

1. 在软件窗口打开「自定义数据」。留空前缀可浏览全部记录。在「键或前缀」输入键的开头，点击「筛选」才应用。输入尚未应用时，刷新和翻页仍沿用原筛选。「清除筛选」返回全部记录第一页。
2. 点击记录旁的「打开」，核对键和完整 JSON。比如软件 A 的 Lua 已写入 `points:member-001`，可只将 `"points":100` 改成 `"points":125`，保留 `label` 等其他字段。列表中的摘要只供预览。
3. 点击「保存」。保存成功后，A 的下一次 `ctx.data.get('points:member-001')` 就能读到新值，软件 B 的同名记录保持原样。若期间业务已修改该记录，先核对「服务器值」和「本地草稿」，复制需要保留的内容，再点击「采用服务器值」并合并修改。解析失败时可直接修改草稿重试。放弃未保存的修改可点击「撤销更改」。
4. 只有已保存且没有待核对更改的详情可以删除。别人已改值时，先点击「重新读取」并核对完整内容，再决定是否删除。别人已删除时可返回列表。旧草稿不能重新创建已删除的记录。若业务会自动初始化记录，后续登录等操作仍可能重新创建它。

这里只管理本软件的 `ctx.data` 自定义持久记录。`license:`、`audit:` 前缀和 `audit_serial` 留给卡密、设备和审查业务。`ctx.live` 临时数据不在这里显示。请通过「卡密管理」和「会话」「绑定设备」「操作记录」操作对应业务。此页不提供服务端核心、连接凭据或数据库结构的编辑入口。

键须为 1–256 字节的 UTF-8 文本。新建和保存均支持最多 64 KiB 的完整 JSON 文本，按 UTF-8 字节计，包含引号、空格和换行。支持布尔值、数字、字符串、数组和对象，`false`、`0` 和 `""` 都表示存在的值。不能用根值 `null` 表示删除。对象字段名不得重复。绝对值大于 `9007199254740991` 的数字请用字符串表示。业务 `invoke` 仍限制为 16 KiB 输入和 64 KiB 输出。

**已有软件接入**

1. 先按[停止、备份与升级](#停止备份与升级)备份源码、数据和软件项目。在独立目录合入新版 `server/apps.lua`、`server/core/data.lua` 和 `server/ui/src/Data.svelte`，保留定制内容。核心在镜像内，用原配置执行 `sh server/start.sh` 重新构建并部署。只重启旧镜像无法增加这两项操作。新页面连到旧核心时可能提示「未知操作」，请保留草稿，联系管理员升级后再核对并提交。
2. 默认新软件使用 `server/ui/src/`。已有独立模板 `server/ui/template/` 时优先使用该目录，也需将新版 `Data.svelte` 合入模板。对已有旧版数据页的软件，只向选定软件的 `server/resources/<软件 ID>/frontend/` 合入同名文件。保留原有首页、Lua、配置和数据。其他软件继续用原页面列表、打开和保存，无需迁移记录。
3. 更早的软件若没有数据入口，另对照新版合入 `Remote.svelte.ts`、`SourceFile.svelte.ts`、`EditorArea.svelte`、`App.svelte` 和 `ActivityBar.svelte` 中与 `app:data` 相关的导入、导航、保存及草稿处理。
4. 若软件的 `config/policy.lua` 在 `before_manage(ctx)` 中使用白名单，核对 `data_list`、`data_read`、`data_save`，按权限分别允许 `data_create` 和 `data_delete`。日常新建、保存和删除记录无需重启。便携客户端的帮助可用新版 `client/help.html` 更新程序目录下的 `help.html`，请先备份定制内容。重新打包客户端也会带上新版帮助。

## 源码与运行边界

- `init.lua` 启动存储与 HTTP 监听。`core/` 负责请求、Tarantool 存储和 Lua 执行。`apps.lua` 管理软件。修改这些核心文件后按[服务器资源](#服务器资源)中的步骤重新部署。
- 每款软件使用自己的完整工作区。每个业务 Lua 文件限 64 KiB，文本预览输入限 4 KiB，结果限 64 KiB。业务入口保存时用空输入试运行，试运行不能覆盖所有分支。
- 只有可信管理员可以提交 Lua。业务脚本的可用环境限制了库和指令数，脚本与数据库仍在同一进程中，没有独立的内存隔离。核心代码不受这些业务限制。
- 软件列表每 4 秒刷新，也可以手动刷新。多人同时编辑导致保存冲突时，请复制草稿，重新打开远程源码后合并。
- 数据使用 memtx、同步 WAL 和每小时一次的快照，保留两份快照。重启时使用同一数据目录。升级前请[备份数据、软件项目和源码](#停止备份与升级)。

## 管理接口

桌面端通过 SSH 访问私有套接字上的 `POST /api/manage`。如管理工具或集成测试需要 TCP 接口，可在启动前设置 `TRAAUTH_TOKEN`（至少 24 个字符，不含空白）。此时容器额外将管理接口发布到 `127.0.0.1` 的 `TRAAUTH_PORT` 端口（默认 8080）。TCP 请求须附带 Bearer 管理令牌。两者使用 JSON 请求体。成功响应包含 `protocol = "traaauth/1"` 和 `data`，错误响应包含 `error`。

使用默认配置时，向管理接口提交 `{"op":"create","name":"示例软件"}`，省略 `settings`。要签发首张卡，进入该软件的管理范围，提交 `op` 为 `invoke` 的请求，带上创建响应中的 `data.id` 和 `data.revision`，将 `action` 设为 `issue`、`input` 设为 `{}`。卡密在响应的 `data.key` 中，请勿记录完整响应。

| op | 其他字段 | 结果 |
| --- | --- | --- |
| workspace | version（可选） | 版本、目录、文件标记、可写范围和界面模块，未变时只返回版本 |
| read_resource | path | UTF-8 文本和文件标记 stamp，或预览信息 |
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
| data_list | id, revision, input | `rows` 含 key、type、preview，下一页游标为 after |
| data_read | id, revision, input | key 和完整 JSON 原文 source |
| data_create | id, revision, input | 创建后的 key 和完整 JSON 原文 source |
| data_save | id, revision, input | 保存后读回的 key 和 source |
| data_delete | id, revision, input | 删除的 key 和 `deleted: true` |
| delete | id, revision | 删除软件及其全部业务数据，返回 id |

`settings` 包含 `description`（最多 500 个字符）、`verify_device` 和 `free_mode`（布尔值）。新建软件省略 `verify_device` 时默认开启。编辑时省略则保留原值，包括旧软件的按卡策略。

五个数据操作都直接使用管理接口的 `op`。请求头 `X-Traaauth-Software` 必须与 `id` 一致，`revision` 取自当前软件摘要。软件的 `before_manage(ctx)` 会收到 `ctx.action = op` 及 `ctx.input`。公开 SDK 没有这些管理操作。

- `data_list` 的 `input` 可为 `{}`，也可指定 `prefix` 和 `after`。每页最多 20 条。翻页时保持前缀不变，传回上一页的 `after`，更改筛选时清除游标。
- `data_read` 的 `input` 只需 `key`。记录不存在时返回 404。
- `data_create` 的 `input` 包含 `key` 和 `source`。只插入新键，已有键返回 409。
- `data_save` 的 `input` 包含 `key`、`expected` 和 `source`。`expected` 原样传回上次读取的 `source`，`source` 填入新的 JSON 文本。软件版本或记录原文发生变化、记录已删除时返回 409。重新读取并核对后再保存。
- `data_delete` 的 `input` 包含 `key` 和 `expected`。只删除原文与上次读取结果完全一致的那一条。记录已删除或原文不同返回 409。保存和删除均按原文字节比较，不能识别中途改动后又恢复为相同字节的情况。

参数或 JSON 无效返回 400。受保护键返回 403，管理策略拒绝时按该软件的策略返回。软件修订已变时返回 409，需刷新并重新打开。请按具体错误核对，不自动覆盖或重试删除。

### 独立测试

在项目根目录运行下列命令。它将服务端源码只读挂载到一次性容器，复制测试所需的文件，直接调用 `apps.handle` 和软件 Lua，检查分页、保存、冲突、容量、策略、卡密和会话隔离。测试自行初始化空库与项目目录，不需要启动 HTTP 服务或提供管理令牌。

```bash
docker run --rm --network none -v "$PWD/server:/src:ro" -v "$PWD/shared:/shared:ro" -w /work \
    --entrypoint sh tarantool/tarantool:3.9.0 -ec '
        mkdir ui
        cp -R /src/ui/src ui/
        mkdir -p ui/src/shared
        cp -R /shared/editor /shared/workbench /shared/theme.ts ui/src/shared/
        cp -R /src/apps.lua /src/core /src/templates /src/tests .
        exec env -u TT_INSTANCE_NAME -u TT_CONFIG tarantool tests/data.lua
    '
```

将上面命令中的 `tests/data.lua` 换成 `tests/activity.lua`，可单独检查同卡双设备、授权确认、退出重登、管理员结束、跨软件隔离、审查关联、无截止时间的记录和卡密先到期的统计。

测试 SDK 自定义调用时，在上述 `cp -R /src/apps.lua` 这一行的 `/src/tests` 前加入 `/src/sdk`，末行改用 `tests/sdk-call.lua`。测试通过本机 HTTP 加密接口检查输入、业务拒绝、自动确认、定向回调、管理员结束会话、重登、退出和模拟断网。

同一空库命令也可换用 `tests/diagnostics.lua`，检查异常定位、写入回滚、原卡恢复、管理策略、软件隔离和记录上限。

要验证卡密编辑、预览、续期和导入，可在同样的空库初始化后运行 `dofile('tests/management.lua')`。其中包括 100 批、共 10000 张卡密的游标读回。

以下在线测试需要初始化服务并在同一 Tarantool 进程中执行。使用全新的隔离数据目录和测试令牌，在 `box.cfg` 中设置 `app_threads = 4`，启动公开和管理 HTTP 服务后，在测试入口中按需使用 `dofile`。每组测试使用独立实例。

```lua
dofile('tests/online.lua')
-- 独立实例可分别运行 tests/manage.lua、tests/encrypted.lua 和 tests/duplex.lua
```

#### 测量 SDK 调用耗时

仅用于独立测试容器和采用默认验证间隔的测试软件。准备一张未激活的测试卡。脚本会在固定设备 `sdk-timing` 上激活并绑定该卡，等待 11 秒并检查自动确认后的在线状态，再分别用原客户端和新客户端重登。完成后可看到三对登录和退出记录。重复使用同一张卡时，首个登录耗时也属于重登。

从项目根目录用 Bash 运行，将容器名换成自己的测试容器。输入卡密时关闭回显。

```bash
(
    set +x
    set -e
    container=your-test-container
    docker cp server/tests/sdk-timing.lua "$container:/tmp/sdk-timing.lua"
    read -r -p '软件 ID：' id
    read -r -p '签名公钥：' pin
    read -rs -p '测试卡密：' card
    echo >&2
    printf '%s\n' "$id" "$pin" "$card" | docker exec -i "$container" env -u TT_INSTANCE_NAME -u TT_CONFIG tarantool /tmp/sdk-timing.lua
)
```

分别查看 `sdk.new`、`login` 和 `logout` 的毫秒数。`wait` 记录 11 秒等待期间的后台请求。末两列是该阶段发出的请求数。操作失败时脚本以非零状态停止。请在软件工作台核对激活时间、设备绑定和退出记录。

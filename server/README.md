# TraaAuth 服务端部署与运维

[自动安装](#自动安装) · [手动部署](#手动部署) · [公网授权](#公网授权) · [备份与恢复](#停止备份与升级) · [升级](#升级前检查数据和客户端) · [排障](#日志和诊断) · [接口参考](API.md)

TraaAuth 在 Linux 上运行，负责各款软件的授权校验、设备绑定和会话管理。安装后，两个端口默认只监听服务器的回环地址。

| 用途 | 宿主机默认地址 | 接口 |
| --- | --- | --- |
| 软件授权 | `127.0.0.1:8081` | `GET /api/realtime`，升级为 `traaauth/3` |
| 桌面管理 | `127.0.0.1:8080` | `GET /api/login` 读取登录界面。`POST /api/manage` 需要管理令牌 |

自动安装默认用 Nginx 在 TCP 18080 提供公网 HTTPS 管理。终端使用独立的[授权域名](#公网授权)。管理端退出不影响用户登录和续验。

## 自动安装

使用 systemd 的 Linux 服务器可按[发布版安装步骤](../docs/QUICK-START.md#安装服务端)部署。没有 systemd 时可[手动部署](#手动部署)。使用完整源码时，在仓库根目录先检查环境，再确认安装。

```bash
bash server/install.sh --check
bash server/install.sh
```

若默认端口已被占用，可在安装时指定两个不同的空闲端口。安装器将它们写入 `/opt/traaauth/service.env`。

```bash
TRAAUTH_PORT=19080 TRAAUTH_PUBLIC_PORT=19081 bash server/install.sh
```

发布版将上面的 `server/install.sh` 换成 `install.sh`。按提示填写服务器公网 IPv4。仅在本机使用或已有管理代理时可加 `--local`，跳过公网配置。

自动安装要求本机已安装并启动 Docker Engine 28 或更高版本；缺少 Git 且系统有 APT 时由安装器补装，Docker 渠道不满足会被直接拒绝并给出官方安装指引，安装器不会改动系统上的 Docker。公网管理需要 Nginx、curl、[Certbot 5.4+](https://letsencrypt.org/2026/03/11/shorter-certs-certbot) 和自动续期定时器；Certbot 5.4+ 需预先按官方方式安装，Nginx 和 curl 可由安装器按需通过 APT 补装。允许外部访问 TCP 80 完成签发和续期，TCP 18080 建议只允许管理电脑的公网 IP。不要开放 8080、8081。安装器不修改防火墙。

安装器在创建服务账户前检查 Certbot 版本和续期定时器，版本过低或缺少定时器会直接中止且不安装软件包。安装器验证本机 HTTPS 登录接口后显示管理地址。用 `sudo traaauth status` 查看配置，公网可达性需从管理电脑验证。要撤销公网管理，先关闭 18080 的外部访问，把 `/etc/nginx/conf.d/traaauth-manage.conf` 移到配置目录外，检查 `sudo nginx -t` 后重载 Nginx。单独处理该站点的证书，保留授权站点。

看到「服务已就绪」后保存管理令牌，按[接入指南](../docs/QUICK-START.md#连接并创建软件)创建软件并验证授权。

安装器在 `/opt/traaauth` 部署服务，使用专用账户。systemd 开机时从本地镜像启动。以下命令在服务器终端运行，适用于自动安装的实例。

| 任务 | 命令 |
| --- | --- |
| 检查本机服务 | `sudo traaauth status` |
| 查看最近 30 条日志 | `sudo traaauth logs` |
| 启动、停止、重启 | `sudo traaauth start`、`sudo traaauth stop`、`sudo traaauth restart` |
| 在私密交互终端查看令牌 | `sudo traaauth token` |
| 停服备份 | `sudo traaauth backup` |
| 解包到新目录 | `sudo traaauth restore 备份文件 新目录` |
| 预览授权站点 | `sudo traaauth https api.example.com --preview` |

### 管理令牌

管理令牌能管理整台服务器。限制 Docker 访问权，妥善保管权限为 `0600` 的 `/opt/traaauth/service.env`。怀疑令牌泄露时先限制管理入口，然后轮换令牌。

1. 通知管理员保存草稿并关闭管理窗口。重启会结束在线会话。
2. 用密码管理器生成随机令牌，例如 32 字节随机值的十六进制表示。
3. 运行 `sudoedit /opt/traaauth/service.env`，只替换 `TRAAUTH_TOKEN`。保留 `TRAAUTH_USER`、文件属主、权限和服务端签名身份。
4. 运行 `sudo traaauth restart` 和 `sudo traaauth status`。重新打开桌面端，确认旧令牌被拒绝，新令牌可连接，签名公钥未变。

### 安装中断

| 停在哪一步 | 处理办法 |
| --- | --- |
| 下载或构建失败 | 检查 GitHub、Docker Hub、容器内的系统软件源和 Tarantool 软件源。已安装的软件包会保留 |
| 提示账户或目录已存在 | 部署完成前失败时安装器会删除本次创建的 `traaauth` 账户和用户组；仍提示账户已存在说明该账户不是本次安装创建的，用 `getent passwd traaauth` 核对用途。检查 `/opt/traaauth` 和现有服务，保留已有数据，先确认安装阶段 |
| 本机服务已启动，公网管理失败 | 检查 TCP 80 和 18080、证书与代理。若站点配置已撤回，修复后执行 `sudo traaauth https --manage-ip 公网IPv4`，用 `sudo traaauth token` 查看令牌。已有其他代理时用 `--preview` 核对并手工合并，勿重装 |
| systemd 连续启动失败 | 查 `sudo traaauth logs`。修复端口或权限问题后运行 `sudo systemctl reset-failed traaauth` 和 `sudo traaauth start` |

仅当账户、服务目录、`service.env` 和镜像已经就位，且确认缺少命令和服务单元时，才补装这两个文件。

```sh
sudo install -m 0755 /opt/traaauth/server/deploy/traaauth /usr/local/bin/traaauth
sudo install -m 0644 /opt/traaauth/server/deploy/traaauth.service /etc/systemd/system/traaauth.service
sudo systemctl daemon-reload
sudo systemctl enable --now traaauth
```

## 公网授权

先把授权域名的 A 记录和使用中的 AAAA 记录指向服务器，允许 TCP 80、443。把下列示例域名换成自己的域名。已有站点或证书时，先看[反向代理](#反向代理)，手工合并所需配置。

```sh
sudo traaauth https api.example.com --preview
sudo traaauth https api.example.com
sudo systemctl list-timers 'certbot*.timer' --all
sudo certbot renew --cert-name traaauth-api.example.com --dry-run
```

第一条只预览。确认后，第二条使用本机的 Nginx 和 Certbot，为域名申请证书并写入 `/etc/nginx/conf.d/traaauth-public.conf`。有 APT 时按需补装缺少的软件包，其他系统请先自行安装。保留 80 端口供 webroot 验证。

脚本会启用系统提供的 `certbot.timer` 或 `certbot-renew.timer`。若两者都没有，请按本机 Certbot 的安装方式核对自动续期任务。

从外部网络用测试卡登录，等一次自动续验，再退出、重登。`sudo traaauth status` 只检查本机服务。证书申请失败时，先运行 `sudo certbot certificates` 和 `sudo nginx -t`，再查 DNS、防火墙和 Nginx 日志。

### 反向代理

[参考配置](deploy/nginx.conf)放在 Nginx 的 `http` 块中。按需选取站点，替换域名和证书，并核对上游端口。保留原配置，`sudo nginx -t` 通过后再运行 `sudo systemctl reload nginx`。切换失败时恢复原站点和域名。

- **授权站点**　只公开 `GET /api/realtime`。向上游转发 HTTP/1.1、`Connection: Upgrade` 和 `Upgrade: traaauth/3`。升级成功返回 `101`，之后双向转发二进制帧。每个终端占用客户端和上游各一条连接。
- **管理站点**　公网入口限制为可信来源。通过 HTTPS 转发 `GET /api/login` 和 `POST /api/manage`。登录路由不携带授权或软件范围请求头。管理请求保留 `Authorization` 和 `X-Traaauth-Software`。后端明文管理端口不得直接暴露到公网。
- **来源地址**　需要记录来源 IP 时，把 `TRAAUTH_TRUSTED_PROXY` 设为服务实际看到的代理 IP，由该代理覆盖 `X-Real-IP`。仅当请求来自该可信代理且头值是合法的 IPv4/IPv6 字面量时才采信，其他来源的值或非法值会被忽略并记录真实对端地址。
- **健康检查**　在服务器本机请求 `GET /health`。私有管理套接字目录保持 `0700`。

## 手动部署

在 Linux 上用能执行 `docker info` 的服务账户，从仓库根目录按[源码启动步骤](../docs/QUICK-START.md#从源码启动)设置管理令牌。脚本遇到同名容器会停止，不会替换已有容器。

| 场景 | 命令 |
| --- | --- |
| 从同版 `server/` 和根目录 `.dockerignore` 构建 | `sh server/start.sh` |
| 使用备份中的 `server/image.tar` 和 `server/image.id` | `sh server/start.sh --offline` |
| 在前台查看错误 | 在上述启动命令末尾加 `--foreground` |
| 停止默认容器 | `docker stop traaauth`，宿主机上的数据和项目保留 |

主机重启后用原账户和配置再次启动。需要直接挂载源码时，在 `server/` 下运行 `sh run-container.sh`；缺少 `server/.rocks` 时会像镜像构建一样，先校验 SHA-256，再从固定标签的 `tarantool/http` 1.9.1 源码构建 http rock（需要访问 GitHub）。此方式需要 `tt`、`curl`、`tar`、`sha256sum`、C 编译器和 Tarantool 开发头文件。

### 启动参数

启动前设置。更改后重新创建容器。自动安装的服务从 `/opt/traaauth/service.env` 读取环境变量；`sudo traaauth` 的 `status`、`backup` 和 `https` 也会读取其中的 `TRAAUTH_CONTAINER`、`TRAAUTH_DATA` 与端口设置。

| 变量 | 默认值 | 影响 |
| --- | --- | --- |
| `TRAAUTH_TOKEN` | 未设置 | 至少 24 个无空白的可见 ASCII 字符。未设置时不开启桌面管理端口 |
| `TRAAUTH_PORT` / `TRAAUTH_PUBLIC_PORT` | `8080` / `8081` | 宿主机回环地址上的管理端口和授权端口 |
| `TRAAUTH_CONTAINER` / `TRAAUTH_IMAGE` | `traaauth` / `traaauth:source` | 容器名和源码构建镜像名 |
| `TRAAUTH_DATA` | `server/data/` | 数据库和签名身份。自定义目录建议使用绝对路径 |
| `TRAAUTH_USER` | 当前 UID:GID | 需能读写主工作台、数据、项目和模板，并拥有套接字目录 |
| `TRAAUTH_SOCKET_DIR` | `/run/traaauth` | 私有套接字目录，权限 `0700`。首次创建可能需要 sudo |
| `TRAAUTH_NOFILE` | `65536` | 容器进程的文件描述符上限 |
| `TRAAUTH_TRUSTED_PROXY` | 未设置 | 可信代理地址 |
| `TRAAUTH_LOGIN_LIMIT` | `256/20` | 公开授权登录每来源的令牌桶 `<突发次数>/<每秒补充次数>`，按来源 IP（可信代理时用 `X-Real-IP`）。超出后直接关闭连接 |
| `TRAAUTH_LOGIN_GLOBAL_LIMIT` | `1000/100` | 公开授权登录的全局令牌桶，所有来源共用，防止批量尝试挤占事务线程 |
| `TRAAUTH_MAINTENANCE` | 关闭 | 设为 `1` 后允许[维护服务器资源](#服务器资源) |

## 停止、备份与升级

**备份包含签名私钥和卡密原文。** 在业务空闲时操作，先保存草稿、收齐需要保留的回执。把备份转存到受保护的异地位置，核对两端的 SHA-256。

### 自动安装实例

选择尚不存在的归档路径。省略文件名时，备份写入 `/opt/traaauth-年月日-时分秒.tar.gz`。

```sh
sudo traaauth backup /opt/traaauth-backup.tar.gz
sudo traaauth status
sudo sha256sum /opt/traaauth-backup.tar.gz
```

运行中的服务会请求确认并短暂停服。即使归档失败，命令也会尝试恢复原服务。分别检查归档结果和服务状态。原先已停服的实例会保持停止。

在 `service.env` 设置 `TRAAUTH_DATA` 时，`traaauth backup` 会拒绝并提示另行备份外部数据目录，避免生成缺少数据库和签名身份的归档。

| 归档包含 | 需要另存 |
| --- | --- |
| `server/`（含镜像、数据库、签名身份、主工作台、模板及软件项目）、`sdk/`、`client/` 构建输入、`.dockerignore`、`LICENSE`、`rust-toolchain.toml`、`scripts/package_desktop.py`、`scripts/TraaAuth.sh`、`docs/NATIVE.md` | `service.env`、系统服务、TLS 配置与证书、外部数据目录和桌面端用户偏好 |

### 在空目录演练同版恢复

恢复只接受可信归档。指定一个**尚不存在**的目录。下列命令只解包，不启动副本，也不切换原服务。解包失败时脚本会删除本次创建的新目录，不保留半成品。

```sh
sudo traaauth restore /opt/traaauth-backup.tar.gz /opt/traaauth-check
```

在原机演练时先停原服务，避免端口和套接字冲突。**以下命令只适用于默认数据目录和同版镜像。** 设置了 `TRAAUTH_DATA` 时，先恢复外部数据到独立路径。核对副本使用的变量指向恢复目录，防止读写原库。

```sh
sudo traaauth stop &&
sudo sh -c 'set -a; . /opt/traaauth/service.env; sh /opt/traaauth-check/server/start.sh --offline'
```

先核对软件 ID、签名公钥、卡密、设备和项目文件。重启后临时会话应为空。再用测试卡登录。确认副本使用默认容器名后，停止副本并恢复原服务。

```sh
sudo docker stop traaauth &&
sudo traaauth start &&
sudo traaauth status
```

换机时先在新机完成同版安装并停服，核对专用账户 UID、GID 和文件归属。保留新机原目录，再切换到同一次恢复的 `server/`、`sdk/`、`client/` 和根目录构建文件。使用新机管理令牌，签名公钥应与原机一致。避免两份副本同时对外服务。

### 源码部署的备份

1. 记录服务账户、版本和启动参数，停止容器。
2. 同一次停服期间备份 `server/`、`sdk/`、`client/`、根目录的 `.dockerignore`、`LICENSE`、`rust-toolchain.toml` 和实际的 `TRAAUTH_DATA`。确保包含数据库、签名身份、主工作台、软件项目和定制模板。构建缓存和桌面偏好单独处理。
3. 恢复到独立目录，核对权限。若数据目录在项目外，显式指定恢复后的路径。保持原服务停止，按原方式启动并核对数据。

### 升级前检查数据和客户端

| 检查对象 | 切换条件 |
| --- | --- |
| 数据库 | 空库，或同版 `applications`（`id, name, enabled, revision, settings`，类型 `string, string, boolean, unsigned, map`）、`application_data`、`application_live`、`service_identity` 的字段格式、引擎/临时属性与索引。格式、属性或索引不匹配时拒绝启动，不进行转换 |
| 软件项目 | 启动时检查每个已登记软件的 `ui/App.json`、`backend/main.lua`、`config/policy.lua`、`config/settings.lua` 是否存在，缺失时拒绝启动。切换前检查 `ui/App.json`、全部页面引用、`backend/main.lua` 操作表、`config/policy.lua`、`config/settings.lua` 与[概览字段](API.md#软件与卡密)。各模块使用项目根目录下的完整名称 |
| 授权链路 | 服务端、代理、Lua 和 C11 终端同步使用 TraaAuth/3。验证登录、续验、下发、回执、退出和重新登录 |
| 桌面端 | 管理接口使用 `traaauth/2`。按[升级与修复](../docs/NATIVE.md#升级与修复)在独立目录验证配套客户端和服务端后切换 |

任何一项不符都应暂停切换。回退前停新服务，另存新增数据，再恢复同一时点的服务端、数据、项目及配套代理、桌面和 SDK。回退到备份时点会丢失之后的写入。

### 退出运营

只停一款软件时，先通知用户并停用该软件。删除软件会清除业务数据和会话，磁盘项目目录仍保留。

整机下线时先完成异地备份。运行 `sudo systemctl disable --now traaauth.service`，用 `systemctl is-active traaauth.service` 确认状态为 `inactive`。

分别处理站点、证书和凭据，保留共享服务。删除数据库、项目和备份前单独确认保留期。

## 服务器资源

`server/workbench/` 持久挂载到 `/work/workbench`。普通管理连接可以编辑该服务器的主页面和命令。服务账户需要读写权限。备份时保留 `ui/App.json`、引用的页面、`commands/main.lua` 和工作台资源。

维护权限允许修改下次以服务身份执行的代码。默认关闭。先停服备份，只在可信维护时段设置 `TRAAUTH_MAINTENANCE=1` 并重启。主工作台在「管理服务器」页点「服务器资源」进入维护页面（页面标题为「服务器资源」）。

| 路径 | 修改何时生效 |
| --- | --- |
| `/templates/ui/`、`/templates/backend/`、`/templates/config/` | 只影响之后创建的软件。受保护入口不可改名或删除 |
| `/server/src/` | 保存核心清单内的 Lua 文件时检查语法。使用镜像部署时，从修改后的源码重建并部署 |
| `/client/` | 编辑已列出的原生工程文件。保存返回 `client_build`，审核后在目标平台构建并发布程序 |
| `/sdk/` | 只读 |

首次开启维护时，启动脚本将 `server/templates/ui/` 复制到 `server/overrides/ui/`。定制目录存在时优先使用，关闭维护或重建镜像也不会覆盖它。已有软件从[自己的项目](API.md#软件项目)加载。

关闭维护时模板只读。开启时，`server/src/` 和 `client/` 分别挂载到 `/project/server/src` 和 `/project/client`，模板改为读写。手动部署请保留目录的相对位置。服务账户需要创建和替换源码文件的权限。维护结束后移除维护变量并重启。已保存的离线镜像不包含之后的核心变更。

## 日志和诊断

| 现象 | 从这里查 |
| --- | --- |
| 自动安装的服务无法启动 | `sudo traaauth logs`，检查端口、目录权限和镜像 |
| 手动启动失败 | `docker logs --tail 100 traaauth`。容器已移除时用 `--foreground` 重现 |
| 要查监听、保存或进程错误 | 主工作台「运行日志」页，当前进程最近 512 条 |
| 终端提示「软件处理失败」 | 软件工作区「运行诊断」，按操作和时间定位。每款软件最多 50 组，重启清空 |
| 要查表、字段和索引 | 主窗口「数据库结构」，只显示结构 |
| 要查登录、退出或解绑 | 软件工作区「操作记录」。默认业务保留最近 500 条 |

查看日志和表结构无需开启资源维护。运行诊断不记录请求参数或原始调用栈。

## 独立测试

在 Linux 或 WSL 的仓库根目录准备专用镜像，避免替换现有部署的镜像。

```bash
export TRAAUTH_TEST_IMAGE=traaauth:verification
docker build -f server/Dockerfile -t "$TRAAUTH_TEST_IMAGE" .
bash server/tests/live.sh projects
```

[测试脚本](../server/tests/live.sh)按套件创建空库，只读挂载源码并复制模板。测试不挂载生产数据、软件项目或定制目录。换成[与你的改动相关的套件](../docs/DEVELOPING.md#按改动选择验证)即可。无参数窗口联调和部署测试使用临时回环端口。

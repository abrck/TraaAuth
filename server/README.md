# TraaAuth 服务端部署与运维

[Docker Compose](#docker-compose-一键启动) · [自动安装](#自动安装) · [手动部署](#手动部署) · [公网授权](#公网授权) · [备份与恢复](#停止备份与升级) · [升级](#升级前检查数据和客户端) · [排障](#日志和诊断) · [接口参考](API.md)

TraaAuth 运行在 Linux（Tarantool 3.9 + LuaJIT）上，负责各款软件的纯在线实时授权校验、设备限额与并发控制、会话管理、可编辑项目托管与同源 WebUI 服务。

| 用途 | 宿主机默认地址 | 接口 |
| --- | --- | --- |
| 软件公开授权 | `127.0.0.1:8081`（Compose 可绑定 `0.0.0.0:8081`） | `GET /api/realtime`（升级为 `traaauth/3`） |
| 管理接口与同源 WebUI | `127.0.0.1:8080` | `GET /api/login`、`/api/auth/*`、`/api/system/*`、`/api/apps/*` 与 WebUI |

管理端退出不影响在线终端登录和续验。公网环境请务必通过 HTTPS 反向代理暴露，不要直接暴露明文管理端口 `8080`。

## Docker Compose 一键启动

仓库根目录提供开箱即用的 [`docker-compose.yml`](../docker-compose.yml)，适合本地评估、开发联调或基于容器编排的自托管部署：

```bash
# 可选：若需要内置 WebUI，先构建静态前端至 server/web/
cd client && npm install && npm run build:web && cd ..

# 构建镜像并后台启动（持久化卷 traaauth_data 与 traaauth_resources 自动创建）
docker compose up -d --build
```

启动后即可访问：

- 管理接口与 WebUI：`http://127.0.0.1:8080`（空库首次打开自动引导创建首个超级管理员；也可通过环境变量 `TRAAUTH_ADMIN_USER` / `TRAAUTH_ADMIN_PASS` 自动初始化）
- 公开授权接口：`http://127.0.0.1:8081`

常用环境变量（可在根目录 `.env` 中覆盖，见 [`docker-compose.yml`](../docker-compose.yml)）：`TRAAUTH_BIND`、`TRAAUTH_PORT`、`TRAAUTH_PUBLIC_BIND`、`TRAAUTH_PUBLIC_PORT`、`TRAAUTH_ADMIN_USER`、`TRAAUTH_ADMIN_PASS`、`TRAAUTH_TRUSTED_PROXY`、`TRAAUTH_LOGIN_LIMIT`、`TRAAUTH_LOGIN_GLOBAL_LIMIT`。

## 自动安装

使用 systemd 的 Linux 服务器可按[发布版安装步骤](../docs/QUICK-START.md#安装服务端)部署。使用完整源码时，在仓库根目录先检查环境再确认安装：

```bash
bash server/install.sh --check
bash server/install.sh
```

若默认端口已被占用，可在安装时指定两个空闲端口（写入 `/opt/traaauth/service.env`）：

```bash
TRAAUTH_PORT=19080 TRAAUTH_PUBLIC_PORT=19081 bash server/install.sh
```

发布版将 `server/install.sh` 换成下载的 `install.sh`。按提示填写服务器公网 IPv4；仅本机使用或已有管理代理时加 `--local`。

自动安装要求本机已安装并启动 Docker Engine 28+；公网管理需要 Nginx、curl、[Certbot 5.4+](https://letsencrypt.org/2026/03/11/shorter-certs-certbot) 与自动续期定时器（Certbot 5.4+ 需提前按官方方式安装）。允许外部访问 TCP 80 完成证书签发与续期，TCP 18080 建议仅允许管理电脑 IP，勿开放 8080/8081。

安装器在 `/opt/traaauth` 部署服务并使用专用账户 `traaauth`，提供以下运维命令：

| 任务 | 命令 |
| --- | --- |
| 检查本机服务 | `sudo traaauth status` |
| 查看最近 30 条日志 | `sudo traaauth logs` |
| 启动、停止、重启 | `sudo traaauth start` / `stop` / `restart` |
| 停服备份 | `sudo traaauth backup` |
| 解包到新目录 | `sudo traaauth restore 备份文件 新目录` |
| 预览授权站点 | `sudo traaauth https api.example.com --preview` |

### 管理员账号

管理接口采用服务端成员权限认证：管理员密码以 PBKDF2-HMAC-SHA256 加盐哈希存于 `admin_users`，会话存于 `admin_sessions`。空库首次访问 WebUI 或桌面端时引导初始化首个超级管理员；若首次启动设置了 `TRAAUTH_ADMIN_USER` 和 `TRAAUTH_ADMIN_PASS`，则自动创建。成员账号、软件白名单与 5 项能力权限在管理端「设置 → 成员与权限」维护。

怀疑凭据泄露时，立即在「设置 → 成员与权限」停用对应账号或重置密码（旧会话立刻失效），并保留审计与备份。

### 安装中断

| 停在哪一步 | 处理办法 |
| --- | --- |
| 下载或构建失败 | 检查 GitHub、Docker Hub、系统软件源和 Tarantool 软件源 |
| 提示账户或目录已存在 | 用 `getent passwd traaauth` 核对用途并检查 `/opt/traaauth`，保留已有数据 |
| 本机服务已启动，公网管理失败 | 检查 TCP 80 和 18080、证书与代理；修复后运行 `sudo traaauth https --manage-ip 公网IPv4` |
| systemd 连续启动失败 | 查 `sudo traaauth logs`，修复后运行 `sudo systemctl reset-failed traaauth && sudo traaauth start` |

仅当账户、服务目录、`service.env` 和镜像已经就位且缺少命令与单元时，才补装：

```sh
sudo install -m 0755 /opt/traaauth/server/deploy/traaauth /usr/local/bin/traaauth
sudo install -m 0644 /opt/traaauth/server/deploy/traaauth.service /etc/systemd/system/traaauth.service
sudo systemctl daemon-reload
sudo systemctl enable --now traaauth
```

## 公网授权

将授权域名的 A / AAAA 记录指向服务器并放行 TCP 80、443，再运行：

```sh
sudo traaauth https api.example.com --preview
sudo traaauth https api.example.com
sudo systemctl list-timers 'certbot*.timer' --all
sudo certbot renew --cert-name traaauth-api.example.com --dry-run
```

从外部网络用测试卡完成登录、自动续验、退出与重登验证。

### 反向代理

[参考配置](deploy/nginx.conf)放在 Nginx 的 `http` 块中，替换域名、证书与上游端口；`sudo nginx -t` 通过后再 `sudo systemctl reload nginx`。

- **授权站点**：只公开 `GET /api/realtime`，转发 HTTP/1.1、`Connection: Upgrade` 与 `Upgrade: traaauth/3`。
- **管理站点**：限制为可信来源，通过 HTTPS 转发 `/api/login`、`/api/auth/*`、`/api/system/*`、`/api/apps/*` 以及同源 WebUI 静态资源，保留 `Authorization`、`X-TraaAuth-Revision` 与 `X-Forwarded-Proto`。后端明文 8080 端口严禁直接暴露公网。
- **来源地址**：将 `TRAAUTH_TRUSTED_PROXY` 设为服务看到的代理 IP，由代理覆盖 `X-Real-IP`（仅校验为合法 IPv4/IPv6 字面量时采信）。
- **健康检查**：在服务器本机请求 `GET /health`。

## 手动部署

在能执行 `docker info` 的 Linux 账户下，从仓库根目录运行 `sh server/start.sh`：

| 场景 | 命令 |
| --- | --- |
| 从源码构建并启动 | `sh server/start.sh` |
| 使用备份中的离线镜像 | `sh server/start.sh --offline` |
| 前台查看启动日志 | 在上述命令末尾加 `--foreground` |
| 停止默认容器 | `docker stop traaauth`（数据与软件项目保留在宿主机） |

需要直接挂载源码调试时，在 `server/` 下执行 `sh run-container.sh`（缺少 `server/.rocks` 时会自动按 SHA-256 校验从 `tarantool/http` 1.9.1 构建，需 `tt`、`curl`、`tar`、`sha256sum` 与 C 编译环境）。

### 启动参数

更改后重新创建容器。自动安装实例读取 `/opt/traaauth/service.env`。

| 变量 | 默认值 | 影响 |
| --- | --- | --- |
| `TRAAUTH_ADMIN_USER` / `TRAAUTH_ADMIN_PASS` | 未设置 | 空库首次启动自动创建的超级管理员账号与密码 |
| `TRAAUTH_PORT` / `TRAAUTH_PUBLIC_PORT` | `8080` / `8081` | 管理端口与公开授权端口 |
| `TRAAUTH_CONTAINER` / `TRAAUTH_IMAGE` | `traaauth` / `traaauth:source` | 容器名与镜像名 |
| `TRAAUTH_DATA` | `server/data/` | 数据库与签名身份目录 |
| `TRAAUTH_USER` | 当前 UID:GID | 容器内运行用户，需能读写数据、项目与模板 |
| `TRAAUTH_WEB_DIR` | `web` | 同源静态 WebUI 目录（由 `npm run build:web` 输出） |
| `TRAAUTH_NOFILE` | `65536` | 容器进程文件描述符上限 |
| `TRAAUTH_TRUSTED_PROXY` | 未设置 | 可信反向代理 IP |
| `TRAAUTH_LOGIN_LIMIT` | `256/20` | 公开登录握手每来源令牌桶 `<突发>/<每秒补充>` |
| `TRAAUTH_LOGIN_GLOBAL_LIMIT` | `1000/100` | 公开登录握手全局令牌桶 `<突发>/<每秒补充>` |

## 停止、备份与升级

**备份包含 Ed25519 签名私钥和卡密原文。** 业务低峰期操作并加密转存到异地，核对两端 SHA-256。

### 自动安装实例

```sh
sudo traaauth backup /opt/traaauth-backup.tar.gz
sudo traaauth status
sudo sha256sum /opt/traaauth-backup.tar.gz
```

| 归档包含 | 需要另存 |
| --- | --- |
| `server/`（含镜像、数据库、签名身份、模板及软件项目）、`sdk/`、`client/` 源码与清单、`.dockerignore`、`LICENSE` | `service.env`、systemd 单元、Nginx/TLS 证书、外部 `TRAAUTH_DATA` 与桌面端本地偏好 |

### 在空目录演练同版恢复

指定**尚不存在**的目录解包：

```sh
sudo traaauth restore /opt/traaauth-backup.tar.gz /opt/traaauth-check
```

原机演练时先停原服务，避免端口冲突（仅适用于默认数据目录和同版镜像）：

```sh
sudo traaauth stop &&
sudo sh -c 'set -a; . /opt/traaauth/service.env; sh /opt/traaauth-check/server/start.sh --offline'
```

核对软件 ID、签名公钥、卡密、设备与项目文件并测试登录后，停副本恢复原服务：

```sh
sudo docker stop traaauth &&
sudo traaauth start &&
sudo traaauth status
```

### 升级前检查数据和客户端

| 检查对象 | 切换条件 |
| --- | --- |
| 数据库 | 空库，或同版 `applications`、`application_data`、`application_index`、`application_live`、`service_identity`、`system_settings`、`system_events`、`security_audit`、`admin_users`、`admin_sessions` 的空间格式与索引 |
| 软件项目 | 启动时检查每个已登记软件的 `backend/main.lua` 与 `config.lua`；升级到 v2 前需确认旧项目已将 `config/settings.lua` 与 `config/policy.lua` 合并为 `config.lua`，并在 `backend/main.lua` 导出 `permissions` 表 |
| 授权链路 | 服务端、代理与 C11 SDK 同步使用 `traaauth/3` |
| 管理端 | 桌面端与 WebUI 同步升级至 v2 RESTful 路由，按[升级前检查](../docs/RELEASE.md#升级前检查)在独立目录演练后切换 |

任何一项不符都应暂停切换。回退前先停新服务并保存新增数据，再恢复同一时点的完整备份。

### 退出运营

只停单款软件可在管理端停用（删除软件清除业务数据与会话，保留磁盘目录）。整机下线请先完成异地备份，再执行 `sudo systemctl disable --now traaauth.service`。

## 日志和诊断

| 现象 | 查看位置 |
| --- | --- |
| 自动安装的服务无法启动 | `sudo traaauth logs`，核对端口、目录权限与镜像 |
| 手动或 Compose 启动失败 | `docker logs --tail 100 traaauth`（或 `--foreground`） |
| 系统监听、保存、成员与安全审计 | 管理端「设置 → 日志」（运行日志持久化于 `system_events` 最近 2000 条；安全审计持久化于 `security_audit` 最近 10000 条，支持时间筛选与 CSV/JSON 导出） |
| 终端提示「软件处理失败」 | 软件工作区「运行诊断」（每款软件最多 50 组，重启清空） |
| 管理操作记录与终端登录流水 | 软件工作区「操作记录」（管理审计 5000 条 / 登录流水 2000 条分 Tab 查看） |

运行诊断不记录请求参数原文或敏感凭据。

## 独立测试

在 Linux 或 WSL 的仓库根目录构建专用测试镜像，不触碰生产数据：

```bash
export TRAAUTH_TEST_IMAGE=traaauth:verification
docker build -f server/Dockerfile -t "$TRAAUTH_TEST_IMAGE" .
bash server/tests/live.sh projects
```

[测试脚本](tests/live.sh)按套件创建临时空库，只读挂载源码并复制模板。完整套件清单见[按改动选择验证](../docs/DEVELOPING.md#按改动选择验证)。

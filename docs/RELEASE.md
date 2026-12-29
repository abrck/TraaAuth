# 发布与升级

[下载与校验](#发布文件) · [安装脚本与 SDK](#构建服务端安装脚本) · [桌面打包](#构建桌面端安装包) · [发布版本](#发布版本) · [升级检查](#升级前检查)

## 发布文件

从[发布页](https://github.com/abrck/TraaAuth/releases)选择同一版本的文件和 `SHA256SUMS`。下载到空目录，在 Git Bash 或 Linux 中运行下列命令。

```sh
sha256sum -c --ignore-missing SHA256SUMS
```

逐个核对已下载的文件都有 `OK`。该命令会跳过缺失文件，哈希不一致时报告失败；未列在 `SHA256SUMS` 中的文件不会被检查，请只从发布页下载同名文件。

| 文件 | 在哪里用 |
| --- | --- |
| `install.sh` | 在使用 systemd 的 Linux 服务器上首次安装。脚本固定源码提交，安装需联网 |
| `TraaAuth-*.exe` / `.AppImage` / `.dmg` | Windows / Linux / macOS 桌面管理端安装包或便携程序 |
| `TraaAuth-SDK.zip` | 解压后从 `TraaAuth/sdk/c/README.md` 或 `TraaAuth/docs/LUA-SDK.md` 开始 |

用户安装见[快速开始](QUICK-START.md)。以下打包命令从干净的仓库根目录执行。

## 构建服务端安装脚本

在 Linux 或 WSL 中准备 Bash、Git、GNU coreutils 和 zip。部署联调还需要 Docker 和 Python 3。安装器要从 GitHub 取得指定提交，发布前确认该提交已推送。

```bash
bash scripts/package_server.sh "$(git rev-parse HEAD)" build/server-release
(cd build/server-release && sha256sum -c SHA256SUMS)
TRAAUTH_TEST_INSTALLER="$PWD/build/server-release/install.sh" \
  bash server/tests/live.sh deployment
```

[打包脚本](../scripts/package_server.sh)生成固定提交的安装器和按清单收集的 SDK 包。上面的联调会从该提交取源码，检查临时空库发卡、重启和独立恢复。省略 `TRAAUTH_TEST_INSTALLER` 则测试当前工作树。

服务端镜像的基础镜像固定为 `tarantool/tarantool:3.9.0` 的 RepoDigest：`server/Dockerfile` 两处 `FROM` 与 `server/run-container.sh` 的手动挂载路径使用同一值。升级基础镜像时先 `docker pull tarantool/tarantool:3.9.0`，用 `docker image inspect --format '{{index .RepoDigests 0}}' tarantool/tarantool:3.9.0` 取得 `@sha256:` 后的 digest，同步替换三处并重建镜像、运行相关套件后再发布。不要只改标签。

联调不安装系统服务。系统服务安装、开机启动和证书签发需要在独立测试服务器上验证。

CI 的 `server-test` 会在合并前运行同一部署测试，并校验 `package_server.sh` 生成的安装器与 `SHA256SUMS`。

## 构建桌面端安装包

准备 Node.js 22+ 与[桌面开发环境](DEVELOPING.md#桌面客户端)。在目标平台执行：

```sh
cd client
npm ci
npm run typecheck
npm test
npm run build
npm run build:web
npx electron-builder --publish never
```

产物输出在 `client/release/`。不得随客户端分发服务端数据、连接历史、管理员密码或业务数据。

只分发在目标平台验证过的包。记录源码提交、系统、工具链和哈希，保留上一版及校验和。

## 发布版本

1. 将面向用户的变更写入[更新日志](../CHANGELOG.md)的「未发布」。运行 `python3 scripts/release.py bump X.Y.Z`，使用高于当前版本的实际版本号。
2. 确认 `client/package.json`、`client/package-lock.json` 和更新日志一起更新。完成[对应检查](DEVELOPING.md#按改动选择验证)，合入 `main`。
3. 更新 `origin/main`，在待发布提交上运行 `python3 scripts/release.py verify vX.Y.Z`。通过后创建并推送同名标签。
4. [Release 工作流](../.github/workflows/release.yml)校验版本和提交，构建 Windows、Linux、macOS 桌面包以及 SDK 和安装脚本，汇总 `SHA256SUMS`。发布后重新下载，按本页开头核对。

已推送的标签保持不变。修复缺陷时发布补丁版本。需要撤回时将问题版本标为预发布，恢复上一版为 Latest，保留原标签和文件供追溯。

## 升级前检查

- 先按[服务端备份与恢复](../server/README.md#停止备份与升级)演练同版恢复。核对 `server/workbench/`、`server/src/`、`server/templates/`、`client/`、`sdk/` 和根目录构建文件，另存桌面用户偏好。
- 按[配套版本要求](../server/README.md#升级前检查数据和客户端)核对项目、数据库、签名公钥、代理和终端。只使用空库或同版数据。客户端与服务端在独立环境配套验证后切换。
- 任何关键检查失败都暂停切换。回退前先停新实例并保存新数据。恢复旧备份会丢失备份之后的写入。

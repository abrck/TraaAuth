# 离线部署与升级

## 离线包清单

使用同一批次的客户端、服务端和 SDK。解压前按随包的 `SHA256SUMS` 核对文件。旧版离线包的工作台和接口可能与当前源码不同，具体要求以随包文档为准。

| 文件 | 用途 |
| --- | --- |
| `TraaAuth-server.tar.gz` | Linux x64 服务端，含离线镜像和镜像标识 |
| `TraaAuth-Windows-portable.zip` | Windows x64 便携版，需要 WebView2 Runtime。试用配置保存在 `TrialData` 中。 |

[启动离线包](QUICK-START.md#用离线包启动)时，将两端分别解压到可写的新目录。重启同版服务继续使用 `--offline`。

## 升级前检查

1. 保存草稿，停止服务。[备份数据库、签名身份、模板和软件项目](../server/README.md#停止备份与升级)。客户端的 `src/`、`lua/`、`config/` 和 `resources/` 也要单独备份。
2. 在[独立目录演练恢复](../server/README.md#在空目录演练同版恢复)，确认[数据格式和客户端版本兼容](../server/README.md#升级前检查数据和客户端)。
3. 按需合并已有软件的前端和 Lua 定制。更新模板不会改动已创建的软件。

[历史版本测试记录](PERFORMANCE-STABILITY.md)使用旧协议，数据不代表当前版本的容量。

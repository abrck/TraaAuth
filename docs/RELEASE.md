# 发行说明

## 当前可用版本

仓库提供[源码启动方式](QUICK-START.md#从源码启动)，暂未公开发布安装包。项目配置中的 `0.1.0` 是内部版本号。

2026 年 12 月 16 日制作的本地候选包早于当前共享工作台重构。使用候选包时请按随包文档操作，客户端、服务端和 SDK 保持同版。需要当前代码时请从完整源码构建。

## 离线包清单

试用只需要前两个文件。请向交付方索取同一批文件及 `SHA256SUMS`。解压前比对文件名和 SHA-256，校验不匹配时请重新取得文件。

| 文件 | 使用场景 |
| --- | --- |
| `TraaAuth-server.tar.gz` | Linux x64 服务端，含 Tarantool 3.9.0 离线镜像、源码和 SDK 示例。 |
| `TraaAuth-Windows-portable.zip` | Windows x64 便携版。完整解压后用 `Start-Trial.cmd` 启动独立试用配置。 |
| `TraaAuth_0.1.0_x64-setup.exe` | 未签名的 NSIS 候选安装包，安装、升级、卸载尚未完成隔离验证。 |
| `TraaAuth-source.tar.gz` | 与本批候选包对应的源码、示例和文档。 |
| `TraaAuth-Lua-SDK.zip` | Lua SDK 和示例。命令行示例依赖已启动的同版服务。 |

便携版未签名，需 WebView2 Runtime。客户端的本地原生验证使用 Windows 11 x64。其他桌面系统、移动端和安装包的体验仍需分别验证。历史隔离测试的数据和限制见[性能与稳定性摘要](PERFORMANCE-STABILITY.md)。

## 升级前检查

- 保存草稿、停服，在同一时间点备份数据库、签名身份、配置、模板和软件项目。另存客户端的 `src/`、`lua/`、`config/` 和 `resources/`，保留旧目录。
- 在新目录[演练恢复](../server/README.md#在空目录演练同版恢复)。管理请求使用 `/api/manage`。旧 `/v1/manage`、`/v1/apps/` 和 `TRAAUTH_LEGACY_API` 已移除。
- 支持空库及当前六字段 `applications` 格式。旧库、内嵌入口和缺少设置或策略的项目请先[核对兼容性](../server/README.md#升级前检查数据和客户端)。
- 已有软件继续使用自己的前端和 Lua。共享模块和模板的变更需要逐项合并到已有定制中。旧模板不支持一体式标题栏时，原生窗口保留系统外框。

[离线使用步骤](QUICK-START.md#用离线包启动) · [开发指南](DEVELOPING.md) · [返回首页](../README.md)

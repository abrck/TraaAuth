# 参与 TraaAuth 贡献

欢迎提交 Issue 与 Pull Request！动手前请先了解仓库目录与工程红线（[AGENTS.md](AGENTS.md)）。

## 本地环境准备

- **前端与桌面端**：Node.js 22+、npm（位于 `client/`）
- **服务端联调与部署测试**：Linux 或 WSL、Docker 28+、Bash、Python 3
- **Lua 静态检查**（可选）：Luacheck 1.2.0、StyLua 2.7.0
- **C11 SDK 构建与格式化**（可选）：CMake、C11 编译器、`libcurl`、`OpenSSL`、`json-c`、`clang-format` 22.1.3

## 仓库目录速览

```text
server/src/          服务端核心（init.lua、apps.lua、routes/、core/）
server/templates/    新建软件默认模板（config.lua、backend/、ui/）
server/tests/        临时空库自动化联调套件（live.sh）
client/src/          Electron 桌面端 + 同源 WebUI 与页面沙箱源码
sdk/c/               终端 C11 单头文件开发套件
docs/                架构、开发、可编辑手册、ADR 与发布文档
scripts/             服务端打包与发布校验脚本
```

按改动定位具体模块请查阅[开发指南](docs/DEVELOPING.md#源码目录)。

## 常用开发与验证命令

在仓库根目录执行：

```bash
# 前端类型检查、单元测试与双端构建
make typecheck
make test
make build
make build-web

# 本地 Docker Compose 一键联调
make compose-up

# 静态检查（前端类型、拼写、Lua、C11 格式）
make lint

# 服务端独立空库测试（将套件名替换为改动涉及的范围）
docker build -f server/Dockerfile -t traaauth:verification .
TRAAUTH_TEST_IMAGE=traaauth:verification bash server/tests/live.sh projects manage management
```

## 反馈问题与安全报告

- 普通缺陷或功能建议请使用对应 [Issue 模板](.github/ISSUE_TEMPLATE/bug_report.yml)，提供最小复现步骤、版本与环境信息。
- 公开日志与截图前，请先脱敏主机名、管理员凭据、卡密、会话令牌与真实用户数据。
- **涉及安全漏洞请勿提公开 Issue**，请按 [SECURITY.md](SECURITY.md) 私密上报。

## Pull Request 规范

1. **聚焦单一目标**：一个 PR 解决一个明确问题，避免无关格式化或顺手重构。
2. **Conventional Commits 标题**：CI 会校验 PR 标题格式，例如：
   ```text
   feat(routes): 支持按前缀过滤卡密分页
   fix(sandbox): 修复页面切换后未清理的事件监听
   docs: 补充软件可编辑开发手册
   ```
   可用类型：`feat`、`fix`、`docs`、`style`、`refactor`、`perf`、`test`、`build`、`ci`、`chore`、`revert`。破坏性变更在冒号前加 `!` 并在正文写明迁移步骤。
3. **写清三件事**：变更前后的可见差异、根因与兼容性/回退评估、实际执行的验证命令与结果。
4. **同步更新文档与测试**：改动接口、默认值、目录结构或部署步骤时，同步更新对应文档与测试，并自审 `git diff` 排除个人配置、运行数据与构建产物。

维护者发版流程见[发布与升级](docs/RELEASE.md#发布版本)。

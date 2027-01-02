# Documentation Rules (`docs/`)

文档分层与写作标准；全项目原则见 [../AGENTS.md](../AGENTS.md)。全仓链接与锚点由 `python3 scripts/check_repo.py` 机械检查。

## 一条事实只住一个家

每条信息只在其归属层级写一次，其他文档仅写一句话定位并放相对链接（不带行号）：

| 层级 | 文件 | 唯一职责 |
| --- | --- | --- |
| L1 门面 | `README.md`、`README.zh-CN.md` | 定位、核心特点、最短 Docker 启动、文档入口 |
| L2 操作指南 | `docs/deploy.md`、`docs/editing.md`、`sdk/c/README.md` | 按角色分目标写实操：部署运维 / 软件定制 / SDK 接入 |
| L3 事实参考 | `docs/api.md` | 纯事实规格字典：REST v2、`ctx`、默认模板动作与选项、`traaauth/3` |
| L4 研发维护 | `docs/developing.md`、`CONTRIBUTING.md` | 架构目录、本地开发、验证矩阵与发版流程 |
| L5 历史与安全 | `CHANGELOG.md`、`SECURITY.md` | 版本变更历史与漏洞私密披露 |

## 写作要求

- **教程与参考分离**：操作指南按步骤达成目标；参考文档只陈述客观规格。
- **只写当前状态**：直述现行代码、路径、字段与命令，历史变更仅记录在 `CHANGELOG.md`。
- **语言与同步**：根目录双语门面（英文默认 + `README.zh-CN.md`），技术文档保持精简英文真源；变更接口、配置、环境变量或 `sdk/c/README.md` 末尾标题时同步更新对应归属文档与 `scripts/package_server.sh`。

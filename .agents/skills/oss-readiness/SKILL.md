---
name: oss-readiness
description: >-
  Audit and upgrade a repository to standard open-source project quality:
  clean directory layout, onboarding experience, community health files,
  CI/release hygiene, and concise contributor docs. Use when preparing a project
  for public open-source release or cleaning up repository sprawl.
---

# OSS Readiness（标准开源项目规范化）

> 提炼自成熟开源仓库（Sentry、PostHog、PocketBase 等）的仓库组织与社区协作实践。

## 审计维度

### 1. 仓库卫生与顶层结构
- 顶层目录一眼能看懂职责（`server/`、`client/`、`sdk/`、`docs/`、`scripts/`），无残留临时目录、个人 IDE/AI 私有缓存或未忽略的构建产物。
- `.gitignore` 严格隔离本地运行数据、生成物、锁外缓存与私密凭据。
- `package.json` / `Makefile` 无冗余依赖和失效脚本。

### 2. 五分钟上手体验（Onboarding）
- `README.md` 聚焦：项目定位、核心特色（为什么用它）、架构一眼看懂、Docker Compose / 单命令本地启动、最小接入示例、文档导航。
- 提供开箱即用的 `docker-compose.yml`（或明确的一键开发/部署入口），不强迫新贡献者先读五份运维脚本才能跑起来。

### 3. 标准社区协作文件
- `LICENSE`（明确协议与依赖许可兼容）
- `CONTRIBUTING.md`（本地环境准备、目录导航、测试命令、PR 规范）
- `SECURITY.md`（漏洞披露渠道与支持版本策略）
- `CHANGELOG.md`（按语义化版本记录破坏性变更与迁移说明）
- `.github/ISSUE_TEMPLATE/`（Bug Report / Feature Request）与 `.github/PULL_REQUEST_TEMPLATE.md`

### 4. 文档与规则瘦身
- `AGENTS.md` 只保留长期、可验证的架构边界与工作纪律；把具体技术决策移到简短 ADR（`docs/adr/`），删掉过时实现细节。
- 所有文档链接、命令与源码路径必须与重构后实际仓库 100% 一致。

## 验证清单

- 干净克隆后仅按 `README.md` 与 `CONTRIBUTING.md` 步骤即可完成构建与本地检查。
- CI（`.github/workflows/ci.yml`）与本地 `Makefile` 入口一致且无死步骤。
- 仓库内无任何真实密钥、内网地址、个人路径或临时工具垃圾。

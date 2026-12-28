# 界面配方工程

这个独立消费工程只依赖 `gpui-kit`，用法与普通应用程序一致。它保存 TraaAuth 客户端采用的 **已测试消费配方**：需要编译和交互证据的界面模式，完整源码会原样发布到[界面配方](../../../docs/RECIPES.md)。

在仓库根目录执行：

```sh
cd client
cargo run --release --locked -p traaauth-recipes
cargo test --release --locked -p traaauth-recipes
cd ..
python3 script/check-ai docs
```

`cargo run` 展示启动配方（`bootstrap`）的窗口。交互测试在真实 GPUI 测试窗口里检查：

- 条目列表的行尾按钮和整行点击分别更新所有者状态，行尾按钮不会冒泡触发行点击；
- 本地搜索在输入后更新匹配结果，强制无关重绘后继续输入仍然生效，能同时发现丢失的订阅和状态生命周期问题；
- 数据面板失败时显示原因和「重试」，点击后恢复为已加载条目。

这些是 GPUI 测试窗口检查；实机布局、键盘焦点和操作系统读屏仍按[开发指南](../../../docs/DEVELOPING.md#按改动选择验证)做原生复核。

## 维护配方

文档素材分两类：

- **已测试消费配方**：本工作区中的完整源码。用于公共初始化顺序、所有权边界、扩展 trait 导入或生命周期，这类内容容易过时。把稳定的 ID、源码、发布目标和 `Tested consumer recipe` 信任标签写入 `recipes.json`，再在每个发布位置加上带标记的 Rust 代码围栏。
- **上下文片段**：只解释一处局部 API 细节。保持简短，并在读者可能误认为完整应用时注明上下文；不要为了复刻每个组件页面而新增配方。

需要组合组件、保留状态或导入 trait 才能让公开调用生效时，优先选择权威配方。权威源码放在 `src/`，只导入 `gpui-kit` 公开导出的内容，并为承载行为的配方补上交互测试。

`recipes.json` 把权威源码文件映射到已发布的文档片段。修改并格式化源码后运行 `python3 script/check-ai-recipes --sync`。同步只替换匹配的 `<!-- recipe:<id>:start -->` 与 `<!-- recipe:<id>:end -->` 标记之间的 Rust 围栏内容，不重写标记之外的正文。CI 会拒绝空清单、缺失或重复的 ID 与发布目标、无效信任标签和过期片段。

## 验收标准

改动可以交付的条件是：可观察行为有回归检查，相关配置在提交的版本上通过，并且说明已验证和仍未验证的范围。

| 改动 | 必须运行 | 证据 |
| --- | --- | --- |
| 已发布配方正文或片段 | `python3 script/check-ai docs` | 源码与文档一致，漂移检测测试通过 |
| 界面配方源码 | `cargo test --release --locked -p traaauth-recipes` | 独立消费工程只依赖 `gpui-kit` 编译通过并跑过交互测试 |
| 客户端界面与共用逻辑 | `python3 script/check-ai rust` | 配方测试、桌面端单元测试与发布构建通过 |
| 服务端与 Lua 工具脚本 | `python3 script/check-ai lua` | Luacheck 与 StyLua 检查通过（Linux 或 WSL） |
| 以上多项 | `python3 script/check-ai all` | 以上全部通过 |

再按改动运行[开发指南](../../../docs/DEVELOPING.md#按改动选择验证)指定的其余测试。界面改动还需要在目标平台核对受影响交互、焦点、布局和读屏。`script/check-ai` 只让编译器、运行时和配方失败可复现，不建立 AI 模型成功率；任何模型评估都要另外记录模型与版本、提示、仓库版本、任务、首次结果、修复次数和独立行为检查。修复后不要报告首次成功，跳过的检查不能算通过。

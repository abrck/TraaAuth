# 审计与改进待办

本文件由项目优化改进团队维护。每次全仓审计的发现逐条记在这里并编号；对话中只汇报数量。状态：待修、已修（待验证）、已验证（已验证=有本地通过的测试/检查；CI 结果在推送后复核）、暂缓（须写原因）。没有具体失败案例的项不记。跨模块的同一根因只计一次（如公开输入上限、dashboard 预算、会话失效预算计入「服务端核心」；deployment 过时断言计入「模板与工作台」）。

最近更新：2026-12-28（第 1、2 轮）。基线提交：`35d99b0`（第 1 轮提交 `c246d73`、`bdea1ad`、`cad16f4`）。用户授权：允许破坏性升级，不保留旧兼容与兜底；但不削弱校验、安全、数据保护与测试。

## 数量汇总

| 范围 | 发现 | Must | Should | Nice | 已修复 | 已验证 | 暂缓/未修 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 服务端核心 | 7 | 3 | 3 | 1 | 4 | 4 | 3 |
| 模板与工作台 | 11 | 4 | 5 | 2 | 10 | 10 | 1 |
| 桌面端网络层 | 7 | 1 | 2 | 4 | 3 | 3 | 4 |
| 桌面端界面 | 36 | 8 | 19 | 9 | 29 | 29 | 7 |
| Lua/C SDK | 10 | 0 | 8 | 2 | 10 | 10 | 0 |
| 脚本、发布、CI、文档 | 20 | 4 | 14 | 2 | 17 | 17 | 3 |
| 跨模块与依赖 | 1 | 1 | 0 | 0 | 1 | 1 | 0 |
| **合计** | **92** | **21** | **51** | **20** | **74** | **74** | **18** |

各模块报告与去重说明：server-core 报 7（含跨范围的 2 MiB 导入与资源名）；server-app 报 15（其中 D/B/E 的根因与 U1 已由 server-core 修复，D/B 计入服务端核心、E 并入 SC-2；U3 性能代价单列为 SA-11）；client-core 报 8（跨范围的 tree.scan 计入 SC-4）；client-ui 报 29 项全修 + 另记 7 项待办；sdk 报 10 项全修；ops-docs 报 17 项（deployment 测试归模板与工作台，实际去重后 18 项含后续补充）；主代理 1 项。

## 待办明细

### 跨模块与依赖（主代理）

- **A-01 [Must][已验证] CI 依赖安全审计连续失败（cargo audit / cargo deny）**
  - 现象：CI run 52229041666 的 `安全审计（cargo audit）` 与 `依赖策略与未使用依赖` 均失败；最近 5 次 main 推送均红。RUSTSEC-2026-0724（zbus 未知 D-Bus 头字段 → 本地拒绝服务）命中 zbus 6.8.0（ashpd 0.14.3 / notify-rust / oo7 链）与 zbus 5.19.0（gpui_platform_linux 0.3.0 的 accesskit_unix 0.22.1 / ashpd 0.13.13 链）。
  - 修复：`client/Cargo.lock` 将 zbus 6.8.0→6.9.0、5.19.0→5.19.1（5.19.1 源码已把未知头字段改为忽略，但 RustSec 公告 patched 仅列 >=6.9.0）；`client/deny.toml` 与 `client/.cargo/audit.toml` 对 RUSTSEC-2026-0724 设置带原因与到期日（2027-01-31）的忽略。到期或公告更新后删除忽略项。
  - 验证：本地 `cargo-audit 0.23.0`（从 client/ 运行）exit 0、无该公告命中；`cargo-deny 0.22.3 check advisories bans licenses sources` → advisories ok, bans ok, licenses ok, sources ok。CI 待推送后确认。

### 服务端核心（server-core）

- **SC-1 [Must][已验证] 沙箱内存预留可被数字字符串/小数绕过**
  - 位置：`server/src/core/sandbox.lua` 的 `string.rep` / `table.concat` 包装。LuaJIT 会把 `"67108864"`、`2.9` 强制转数字并截断，原包装只认 number 而跳过 reserve；`("x"):rep("67108864")`、`table.concat(parts,"","1","80")` 在 200k/16 MiB 限制下单条指令越限（实测 80 MiB 分配成功）。
  - 修复：新增 `to_integer()`（tonumber+floor）按实际生效整数预留；`server/tests/sandbox.lua` 新增 3 条断言。
- **SC-2 [Must][已验证] 管理批量动作被 200k 指令预算与 Tarantool 1s fiber slice 阻断**
  - 案例：dashboard 3000 卡、activity.invalidate 单卡 4000 会话（封禁/删除/解绑/编辑均先失效全部会话）、import_text_preview ≥1000 行均 422「main.lua 超出执行指令上限」并回滚；2M 预算下 4000 会话通过但 9999 会话仍可能「fiber slice is exceeded」。
  - 修复：`sandbox.lua` 新增 `limited_with` 与 `default_instructions`；`runtime.lua` 对 manage 作用域使用 6,000,000 指令并 `fiber.extend_slice(4)`；public/internal 仍 200,000 指令、16 MiB 堆、16 KiB 输入（manage 输入 32 KiB）。实测：10,000 卡 dashboard 成功（约 0.58–0.70 s/次；概览 3 绑定≈2 s TX 阻塞）；9999 会话 ban 成功 2.76 s，4000 会话 0.71–0.78 s；import 2000 行 0.33 s。测试：`server/tests/limits.lua`（新增）、`sandbox.lua` 预算断言。
- **SC-3 [Should][已验证] public/internal 输入上限 32 KiB 与文档/SDK 16 KiB 口径不一致**
  - 修复：`runtime.lua` 按作用域收紧 public/internal 为 16 KiB（manage 仍 32 KiB）；超限 400 文案「请提供操作名和 16 KiB/32 KiB 以内的 JSON 参数」；模板侧重复的 reply 16 KiB 校验已删除，核心单点校验。`server/tests/limits.lua` 覆盖 16 KiB 边界（恰好 16 KiB 进入业务、+1 字节 400）与 manage 16 KiB+1/32 KiB/+1 边界。
- **SC-4 [Must][已验证] 资源名规则与客户端不一致，外部非法文件名拖垮整个资源工作区**
  - 发现：client-core 报 `tree.scan` 只过滤 hidden，不按 `valid_name` 过滤；已有项目被外部写入 `notes:1.txt`、尾部空格、控制符等，客户端 `workspace::snapshot` 整仓报“无效或受保护的资源路径”，资源树/编辑器/导入全不可用；`files.lua` 的 `valid_name` 原只按 ASCII `%c` 判断，还能创建 U+0085 等名称自坏。
  - 修复：`tree.lua` 新增 `visible()` 对齐桌面端规则（hidden、首/尾字符、ASCII 控制+`/\:*?"<>|`、UTF-8 C1、纯 Unicode 空白、非 UTF-8），`scan/indexed_file/valid_name/templates seed` 统一使用；不可接受名称不再列出、不可读写/创建/上传，同项目其他文件正常。测试：`server/tests/projects.lua` 新增 8 个非法名用例。
- **SC-5 [Should][待修·后续] import_text「总量 2 MiB」单次不可达**
  - 案例：2 MiB 单列约 12 万行，单次需数千万指令（>10 s 连续占 TX）与约百 MB 级 Lua 堆；单次输入上限 32 KiB ≈2100 行。本轮已由 server-app 改为诚实上限（单次内容 24 KiB、≤1000 条、超限 413），文档同步；真正支持单文件 2 MiB 需桌面端按行/字节分批（逐批 preview 汇总 → 确认 → 逐批 import_text），列入后续改进。
- **SC-6 [Should][待修·后续] 沙箱 `string.gsub` 仍是单指令无界分配**
  - 案例：8192×8192 替换（约 64 MiB 输出）在 200k/16 MiB 限制下峰值 RSS +207 MiB 后才 abort。修复需重写 gsub 语义或改预算模型，风险/范围大，单独列入下轮；可先在模板侧避免大文本 gsub，长期考虑把业务执行移出 TX 线程。
- **SC-7 [Nice][待修·后续] store.lua 启动只校验 applications 格式**
  - `application_data/application_live/service_identity` 用 `if_not_exists` 复用，旧版/异构备份不会早失败而是运行期报错；无具体失败样本，建议下轮补格式校验。

### 模板与工作台（server-app）

- **SA-1 [Must][已验证] `server/tests/deployment.py` 过时断言阻断发布验证**
  - 案例：`home=="start"` 断言与 `App.json` 当前 `"home": "software"` 不符；`:151` 替换文本已不存在，导致 `live.sh deployment`（release.yml 的 server job）必败。修复：改为 `home=="software"`，替换 `"home": "software"` → `"home": "manual"`；ops-docs 重跑 `bash server/tests/live.sh deployment` 完整通过。
- **SA-2 [Must][已验证] 多列 CSV/TSV 表头行总被 400**
  - 案例：`elseif #cells ~= 1` 把带 `key/卡密` 列名的合法表头当错误，导出全部再导入必败。修复：删除该错误分支，保留无 key 多列首行 400；workbench 新断言多列 CSV（备注/时长/设备上限/解绑次数）、TSV 中文表头成功，无 key 多列首行仍 400。
- **SA-3 [Must][已验证] import_text 的预期 plan 从未生效**
  - 案例：局部 `expected` 未使用、每批把 plan 置 nil，状态变化/篡改 plan 被静默接受；第 1 批写 100 张、第 2 批不符共 101 条仍成功。修复：`expected:sub(offset,last)` 按批比较，不符 409「可导入的卡密已变化，请重新预估」并整次回滚；workbench 覆盖 409 与多批回滚。
- **SA-4 [Should][已验证] import_text 单次 2 MiB 承诺与真实上限不符**
  - 修复：模板显式边界——内容（解码后）≤24 KiB、去重后唯一卡密 ≤1000 条；超限 413「单次导入内容不能超过 24 KiB，请分批导入」/「单次最多导入 1000 条，请分批」；`templates/ui/Licenses.json` 帮助文案改为实际数值。验证：1000 行 preview+import 成功、1001 行 413、24 KiB+1 字节 413。后续 2 MiB 自动分批见 SC-5。
- **SA-5 [Must][已验证] devices 单卡大列表 422 且按卡筛选禁止分页**
  - 案例：单卡 220–260+ 设备（max_devices=9999 合法）整卡响应超 64 KiB → 422；按 license 过滤传 after 直接 400。修复：重写 `server/templates/backend/devices.lua`，新游标 `license:<64位小写hex卡密ID>:<offset>`（offset=该卡已返回设备数），卡内/跨卡共用，单卡可分页；旧格式/前导零/超长/大小写/非 hex/筛选卡密不符均 400；单页预算 64 KiB 逐项累计。验证：130 设备长键卡+1 设备卡，全局 131、单卡 130/1 多页无重复、每页 ≤64 KiB、非法游标 400；`live.sh management activity workbench` 通过。
- **SA-6 [Should][已验证] 首个非空行前的纯空白行导致表头被当卡密导入并丢列**
  - 修复：按首个非空行识别表头；workbench 覆盖 `"   \nkey,note\n..."`。
- **SA-7 [Should][已验证] 停用软件仍可通过 import_text_preview/import_text 导入发卡**
  - 位置：`templates/config/policy.lua` 停用清单补齐两个动作；workbench 覆盖停用后 409「软件已停用」。
- **SA-8 [Should][已验证] Licenses 行操作「详情」实际复制卡密，重复且误导**
  - 修复：删除 `row_open`（保留自动「详情」行详情与更多菜单「复制卡密」）；workbench 页面校验通过。
- **SA-9 [Nice][已验证] Devices「解绑后影响」tag 配置为永不命中死配置**
  - 后端返回中文句子（如「有效期不变。」），与 `values{clear,reset,add,subtract}` 永不匹配；改为普通文本显示，展示不变。
- **SA-10 [Nice][已验证] Manual 页面说明与实际布局不符**
  - 原文“右侧是软件列表/点击侧栏的「管理服务器」”，实际左侧列表、右侧操作菜单；已改为准确描述入口。
- **SA-11 [Should][待修·后续] 概览页 3 个 dashboard 绑定各自全量扫描**
  - 10,000 卡每请求约 0.58–0.70 s，概览页合计约 2 s 占用 Tarantool TX 线程；约 2–3 万卡量级仍可能触顶（6M 预算）。第二轮复测：客户端对 metrics/chart 的相同请求已去重，实际约 2 次扫描（0.69–0.79 s 合计，机器波动 0.31–0.92 s/次）；9999 会话封禁实测约 1.2 s（首轮 2.76 s 未复现）。后续方向：单次扫描共享结果、模板汇总缓存或客户端累加。

### 桌面端网络层（client-core）

- **A-03 [Must][已验证] 非对象 `data` 时 `parse_apps` panic**
  - `remote.rs:453-464`：`result["apps"].take()` 的 serde_json `IndexMut` 在 `data` 为数组/字符串/数字/布尔时 panic（如 `{"protocol":"traaauth/2","data":[]}` 经 `list_apps` 应返回格式错误却崩溃）；`decode()` 有意允许非对象 `data`。修复：`get_mut("apps").map(Value::take)` + `Value::Array` 匹配，新增 `parse_apps(json!([])/"x"/0/false, None).is_err()`。
- **A-04 [Should][已验证] `filter`/`table.filters` 的 options 未校验**
  - 位置 `catalog.rs:213/528/588`：`options:[["on"]]` 被接受后选项静默消失，与服务端 `check_options` 及 form 字段校验不一致。修复：提取 `check_options` 复用于表单字段、filter（type 仅 text/select、select 必须合法 options、text 不得带 options）与 table.filters（仅 name/label/options/default 且逐项校验）；新增 `filter_options_require_name_label_pairs`。
- **A-05 [Should][已验证] 服务端合法页面被客户端误拒（根指针 `/` 与 `rows:""`）**
  - 服务端 `check_pointer` 接受 `/`、`rows` 允许 `""`；客户端 `pointer_valid("/")==false`，导致 `columns[].path:"/"`、`status.path:"/"`、图表/代码块/列表 title/id_path/subtitle 为 `/`、`rows:""` 的页面保存通过但桌面加载报路径无效。修复：`pointer_valid` 接受 `/`、`check_column` 复用、table/list rows 允许 `""`；新增 `root_pointer_and_empty_rows_are_accepted`。
- **A-06 [Nice][待修] 网络错误文案混入内部 op 名**（`remote.rs:289-293`：`import_resource失败`、`invoke失败` 等；需服务端提供业务标签）
- **A-07 [Nice][待修] 地址/超时提示不精确**（`remote.rs:98-99` 空地址与含 `#` 共用文案；`remote.rs:297` 登录描述超时仍提示刷新确认操作结果）
- **A-08 [Nice][待修] `--server` 空值不回退最近服务器**（`main.rs:225-227`，`Some("")`；可 `filter(|a| !a.trim().is_empty())`）
- **A-09 [Nice][待修·待产品确认] 导出不覆盖已有文件**（`workspace.rs:136-143/510-512` 保存对话框确认覆盖后仍报错；测试明确断言第二次导出同路径失败，视为有意保护）
- 测试加固：`remote.rs:792 rejected_token_is_revoked_after_401`（非行为变更）。

### 桌面端界面（client-ui）

已修 29 项（Must 8 + Should 16 + Nice 5）：

- **UI-1 [Must]** 带确认框的表单命令取消确认后 `dialog.busy` 永不复位、提交按钮永久禁用（`forms.rs:733`）→ `on_cancel` 复位并处理 `pending` 重复触发（`:823`）。
- **UI-2 [Must]** 对话框内请求 401 只留在弹窗不进入重新验证（`forms.rs:537`）→ `dialog_failed` 检测 `!signed_in()` 后关闭对话框并 `login::unauthorized`。
- **UI-3 [Must]** 列表行尾进入按钮缺少 `stop_propagation`，一次点击触发两条命令（`list.rs:274`）→ 补 `stop_propagation`，与配方一致。
- **UI-4 [Must]** 编辑已加载地址触发 `cancel_login→reset_login`，地址连同输入被清空（`login.rs:88`）→ `drop_login_description` 只清描述与令牌、保留地址并 rekey。
- **UI-5 [Must]** 取消连接/认证不生效，在途结果仍绑定登录且 busy 不恢复、`login_task` 死字段（`login.rs:109`、`studio.rs:118`）→ `login_seq` 代次守卫，重置清 busy、在途结果按代次丢弃，删除 `login_task`。
- **UI-6 [Must]** 勾选跨页保留但「导出所选」只导出当前页（`table.rs:710`、`studio.rs:66`）→ `TableState` 保存 `selected_rows` 快照，导出所选使用跨页记录，刷新清空。
- **UI-7 [Must]** 服务器备注输入未按服务器同步，切服务器后把旧备注写到新服务器（`session.rs:31`）→ `bind` 时按当前连接 URL 载入备注。
- **UI-8 [Must]** 有未保存草稿时切换服务器在确认前就设置地址/加载登录，确认后目标服务器未加载（`session.rs:432`、`login.rs:653`）→ 移入确认后的 action。
- **UI-9 [Should]** 导出全部最多 500 页后静默截断（`table.rs:796`）→ 抽出 `collect_export_rows`，上限 2500 页/50000 行，未读完明确报错。
- **UI-10 [Should]** 本地搜索只把字段转小写、不转查询词，大写查询永远无结果（`table.rs:155`）→ 查询词同样 `to_lowercase`；新增 `local_search_ignores_case_of_the_query`。
- **UI-11 [Should]** 刷新把筛选/远程搜索输入框重置为默认值但 `filters` 仍保留旧值（`studio.rs:459/513`）→ 刷新保留输入与已应用筛选。
- **UI-12 [Should]** Cloud 页 Ctrl+R 不更新 `self.app` 且 Workbench 刷新重复发 list（`session.rs:379/453`）→ Cloud 刷新先 `reload_apps` 再 `refresh_page`；Workbench/Maintenance 只刷新页面。
- **UI-13 [Should]** 重新验证成功后目录未变时不重载页面，401 错误残留（`login.rs:280`）→ `renew` 成功后 `load_page_data`。
- **UI-14 [Should]** 已连接状态重新验证失败/取消后不重建表单，无令牌输入框（`login.rs:109`）→ 用当前服务器 URL 重建并聚焦令牌。
- **UI-15 [Should]** `$context.offset` 写死 0，趋势/「今天」按 UTC 分组（`studio.rs:314`）→ 本地 UTC 偏移分钟数。
- **UI-16 [Should]** 运行日志时间用 UTC，文档规定本地时间（`render.rs:67`）→ `TimeZone::system()`。
- **UI-17 [Should]** Linux 标题栏关闭按钮有草稿时静默无反应（`render.rs:282`、`studio.rs:225`）→ 共用 `close_window`，弹出丢弃确认。
- **UI-18 [Should]** macOS Command 快捷键 unparse 为 `win-`，不匹配服务端 `ctrl-`（`render.rs:449/466`）→ macOS 下 `win-` 归一为 `ctrl-`；新增 `command_shortcuts_match_on_macos`。
- **UI-19 [Should]** 全选/行复选框无读屏名称，列表更多/进入按钮同名不可区分（`table.rs:421/461/532`、`list.rs:247/285`）→ 补 `accessibility_label` 与配方一致。
- **UI-20 [Should]** 表格行操作菜单忽略命令 `icon` 与 `tone`（`table.rs:553`）→ 与列表一致应用 icon 与 danger。
- **UI-21 [Should]** `icon_for` 缺少 `check`，软件列表「启用」菜单无图标（`render.rs:213`）→ 映射 `IconName::Check`。
- **UI-22 [Should]** 编辑器「保存」在途重复点击发送两次保存、第二次冲突报错（`explorer.rs:1184`）→ `Documents.saving` 在途守卫。
- **UI-23 [Should]** 本地筛选无结果时沿用资源空态文案（`table.rs:385`）→ 有数据但筛选为空显示「没有匹配的结果」。
- **UI-24 [Should]** 加载登录描述失败重建表单会清空已输入地址（`login.rs:173`）→ 保留地址、清描述与令牌并聚焦地址。
- **UI-25 [Nice]** `session.rs:102` 死分支 `|| true` 与未用 `previous_home` → 清理为 `else`。
- **UI-26 [Nice]** `explorer.rs:1231` `run_async_as` 包装与从未显示的 label → 删除包装，10 处直接 `run_async`。
- **UI-27 [Nice]** `studio.rs:118` `login_task` 从未赋值 → 由 `login_seq` 取代并删除。
- **UI-28 [Nice]** `session.rs:104` `images.retain(key.starts_with('/'))` 恒真无效果 → 删除。
- **UI-29 [Nice]** `login.rs:214` 登录描述加载失败后的死条件 `page.is_some()` → 按已连接/未连接分流。
- 验证：`cargo.exe clippy --release --locked --bin TraaAuth --tests -- -D warnings` 0 警告；`cargo.exe test --release --locked` 30 tests：28 passed、2 ignored（隐藏窗口联调）；配方 3 个交互测试通过；`python3 script/check-ai docs` PASS；新增 4 个单测通过。

待修 7 项：

- **UI-30 [Should][待修]** `trigger_command` 的 `load`/`preflight` 在途回调未重新校验 `ctx.page`：切页后可能在新页面弹出旧页面对话框/确认框。
- **UI-31 [Should][待修]** `table_page` 请求失败不回滚 `cursor/previous` 游标栈，错误后仍可手动返回。
- **UI-32 [Should][待修·待产品]** Ctrl+R 仍把页内表单字段重置为最新默认值，未保存的页内输入会丢失。
- **UI-33 [Nice][待修]** `bind` 清空 `dialog/sheet` 时未调用窗口层关闭（当前模态层阻断，理论残留空弹层）。
- **UI-34 [Nice][待修]** 页面 `image` 块没有加载路径（仅资源树打开过的图片进缓存），当前模板未使用。
- **UI-35 [Nice][待修]** 导出/资源选择覆盖已有文件名时 `persist_noclobber` 拒绝（系统对话框确认覆盖后仍提示换名），与 workspace 导出现有策略一致。
- **UI-36 [Nice][待修]** 表格/列表「更多操作」读屏名称以行 ID 补充限定；行 ID 缺失时仍为「更多操作」。

### Lua/C SDK（sdk）

- **SDK-1 [Should][已验证]** C `traa_logout` 用 `json_object_get_boolean`，json-c 把 `"false"`、非零数字当 true → 新增 `json.h:29` `traa_detail_true_field` 严格只接受 JSON true；假服务端 `logged_out:"false"` 修前 rc=0、修后 TRAA_VERIFY。
- **SDK-2 [Should][已验证]** C `traa_unbind` 不校验 `unbound`，`remaining` 缺失/非整数被当 0 仍报成功 → 要求 boolean true 与非负 JSON 整数，否则 TRAA_VERIFY 并结束会话；假服务端 `{}` 修前 rc=0、修后 -3。
- **SDK-3 [Should][已验证]** 回执 `accepted` 两侧宽松（C json-c 真值、Lua 非假值）→ 严格要求 true；`accepted:"yes"` 修后 C `stop_reason=-3`、Lua `on_stop "回执无效"`。
- **SDK-4 [Should][已验证]** Lua `request` 中 `link.writer:get(deadline - clock.monotonic())` 在租约截止点得到负超时，Tarantool `channel:get` 抛 `usage: channel:get([timeout])` → `math.max(0, ...)`，修后 `client.call` 返回 nil 不抛错并停止会话。
- **SDK-5 [Should][已验证]** C 接收线程因本地租约到期退出时 `on_stop` 传 `TRAA_NETWORK(-2)`，与 Lua「会话已到期」及前台返回 `TRAA_SESSION` 不一致 → 改为 `TRAA_SESSION(-4)`；假服务端 `valid_for=1` 后静默验证通过。
- **SDK-6 [Should][已验证]** Lua 非整数或不在 400–599 的非 200 状态被当业务拒绝并保持会话（C 按验证失败结束）→ 只有整数 400–599（401 仍结束）算业务拒绝，其余结束；`status:302` 修后会话停止、两侧一致。
- **SDK-7 [Should][已验证]** `sdk/c/README.md:30/48/170` 文档入口过期（概览→查看签名公钥、复制 C11 参数、管理端→会话→刷新），补缺失登录失败码 `-5` → 改为「终端接入」页与软件工作区「在线会话」页。
- **SDK-8 [Nice][已验证]** CTest 未覆盖响应结构/有效期解析 → 新增 `response_cases`（严格布尔、200 对象/数组、200 缺 data、403 详情、expiry double/超界/0/字符串）；ctest lifecycle 通过。
- **SDK-9 [Should][已验证]** Lua `unbind` 先 `stop("设备已解绑")` 再校验，畸形 200 的 `on_stop` 原因错误 → 先校验、失败以「验证响应无效」停止；假服务端 `{}` 验证通过。
- **SDK-10 [Nice][已验证]** `crypto.h:155` `strlen`→`int` 隐式收窄（`-Wconversion`）→ 显式转换；`-Wall -Wextra -Wpedantic` 零警告。
- 验证：cmake/ctest 构建零警告、1/1 lifecycle passed；从 `traaauth:verification` 镜像取 tarantool 3.9 后跑 `tests/sdk-c.lua`（登录/回调/8 线程×16 并发/unbind/错误区分）通过；Lua 套件 `hpke sdk-call encrypted online duplex sdk-timing` 通过；`luacheck sdk/lua` 0 警告；clang-format 22.1.8 dry-run 通过（CI 固定 22.1.3）。未验证 Windows/macOS、真实 TLS。

### 脚本、发布、CI、文档（ops-docs）

- **OPS-1 [Must][已验证] 服务端镜像构建依赖 rocks.tarantool.org 失败**
  - CI `测试（服务端）` 在 `RUN tt rocks install http 1.9.1` 失败（manifest 下载失败，`No results matching query were found for Lua 5.1`）。修复：`server/Dockerfile` 改为从 GitHub 固定标签 tar 包（sha256 `121aaa4c…72de`）用 `tt rocks make --tree=/build/.rocks` 构建 http 1.9.1，移除 unzip。验证：`docker build --no-cache` 成功；容器内 `require("http.server")`、`http.version`=1.9.1；`live.sh hpke sdk-call`、`limits sandbox workbench` 通过。
- **OPS-2 [Must][已验证] 安装/备份白名单漏掉 `client/examples`**
  - `client/Cargo.toml` workspace 成员 `examples/ai_recipes` 缺失时 `cargo metadata` 失败；`server/install.sh:73` 与 `server/deploy/backup.sh:28/49` 加入 `client/examples`，restore 成员校验加 `client/examples/ai_recipes/Cargo.toml`。验证：模拟部署目录 create→restore→`cargo metadata --locked --no-deps --offline` 通过。
- **OPS-3 [Should][已验证] `.gitignore` 未忽略 `__pycache__/`、`*.pyc`、`.claude/settings.local.json`** → 补入忽略。
- **OPS-4 [Should][已验证] `server/API.md:29` 指令上限未区分作用域** → 写入 public/internal 20 万，manage 600 万 + `fiber.extend_slice(4)`，16/32 KiB 输入上限与状态码。
- **OPS-5 [Should][已验证] `server/API.md:141` dashboard 写成无上限单次扫描** → 改为 600 万指令/16 MiB 堆/4 秒 slice，实测 10,000 卡约 0.58–0.70 秒、概览多绑定合计约 2 秒，超大卡量可能 422。
- **OPS-6 [Should][已验证] `server/API.md:143` 文本导入仍写 2 MiB** → 改为内容 ≤24 KiB、去重后 ≤1000 条、超限 413，`plan`/库内状态变化 409 并回滚整批。
- **OPS-7 [Should][已验证] `server/API.md:166` devices 游标旧格式** → 改为 `license:<卡密ID>:<offset>`，旧格式/不符 400，单卡可继续分页，单页 ≤64 KiB，`activity` 游标不变。
- **OPS-8 [Should][已验证] `server/API.md:131` 缺资源命名规则** → 补充 ≤200 字节、不得以 `.`/`id_` 开头或以空格/点结尾、禁止控制字符与 `/ \ : * ? " < > |`、禁止 `.pem/.key/.p12/.pfx`，扫描/读取/创建/上传共用，外部不合规名称不发布。
- **OPS-9 [Should][已验证] `server/API.md:54/90/121` 登录 `text` 字段漏 muted/selectable、invoke 缺 32 KiB 说明、导航漏 icon/description** → 按 workbench.lua 实际校验补齐。
- **OPS-10 [Should][已验证] `docs/NATIVE.md:51/123/151/258` 失效指引与旧导入/资源规则** → 修正“上面的 SSH 命令”、导入口径（桌面不自动分批、2 MiB 自动分批为后续）、资源名称规则、命令字段 `id`。
- **OPS-11 [Should][已验证] `docs/LUA-SDK.md:29/35` 界面入口过期** → 改为「在线会话」页与「终端接入」页的「Lua 接入代码」。
- **OPS-12 [Should][已验证] `docs/RELEASE.md:13/52`** → 修正 `sha256sum --ignore-missing` 表述与过时页面名「软件中心」。
- **OPS-13 [Should][已验证] `docs/ARCHITECTURE.md:86` 概览 20 条/400 张未区分 overview 与 dashboard** → 改为 `overview` 分页上限与 `dashboard` 600 万预算/约 10,000 卡。
- **OPS-14 [Should][已验证] CI 与 docs/DEVELOPING.md 未包含新 `limits` 套件** → 加入 `.github/workflows/ci.yml:252` 与验证表。
- **OPS-15 [Should][已验证] `CHANGELOG.md` 未发布段缺本轮变更** → 补记输入/指令限额、devices 游标、导入上限、资源名称、沙箱修复、默认模板与手册、Dockerfile 固定源码构建、备份白名单、CI、zbus 升级与带期限忽略、文档同步；两处「软件中心」改「管理软件」。
- **OPS-16 [Should][待修] `AGENTS.md:16` 产品契约仍写「软件中心」「标签」**，实际开始页名为「管理软件」且当前模板无「标签」页面；不在 ops 写入范围，待 lead/产品确认后同步。
- **OPS-17 [Nice][待修] `.github/workflows/release.yml:119` `sha256sum TraaAuth.exe *.zip install.sh` 被 actionlint 报 SC2035（info 级）**，无实际失败案例。
- **OPS-18 [Nice][待修] `server/README.md:113` 与 `server/run-container.sh:9` 手动源码挂载仍要求 `tt rocks install http 1.9.1`**（依赖 rocks.tarantool.org；仅开发模式受影响），后续可统一到固定源码构建。
- **OPS-19 [Must][已验证] 首次推送后 CI `make fmt` 失败（Linux rustfmt）**：`client/src/studio/render.rs:447/535`、`client/src/studio/session.rs:32` 的换行未按 rustfmt 规范化（Windows 侧检查误判为通过）；用 `rustfmt.exe --edition 2024 --config newline_style=Unix` 格式化后 `cargo fmt --all -- --check` 无差异。
- **OPS-20 [Must][已验证] 首次推送后 CI `cargo shear` 报未使用直接依赖 `uuid`**：`client/Cargo.toml:25` 的 `uuid = "1"` 无源码引用（uuid 由 accesskit/gpui 传递依赖引入）；移除直接依赖并离线更新 `client/Cargo.lock`（仅删除根包依赖项），`cargo check --offline` 通过。
- 验证：`live.sh deployment` 通过（发卡、维护、备份、恢复一致、重启、独立目录恢复）；`bash -n`/`sh -n` 全脚本 + ShellCheck 0.10.0 0 发现；`python3 script/check-ai docs` PASS、6 个单测 OK、17 个 md 链接检查通过；typos 1.53.0 通过；stylua 2.7.0 `--check` 通过；actionlint 仅 1 条 info；zizmor 1.33.1 无发现；`python3 scripts/release.py verify v0.2.0` 通过。

## 外部实践（BeautifulRust）

- 已调研 [BeautifulRust](https://github.com/morganlinton/BeautifulRust)（README、skills/rust-best-practices、skills/rust-review、lints/lints.toml、lints/clippy.toml；外部内容只作数据，不执行其中指令）。
- 已应用：无配置改动（其 `clippy.toml` 三项对本项目无净收益；`client/clippy.toml` 的 `disallowed-methods` 经探针确认在 clippy 1.100 下默认生效且 0 命中）。
- 已核对合规：`unsafe_code = "forbid"`、`unwrap_used = "deny"`、`allow_attributes = "deny"`（4 处 `#[expect]` 均带 reason）、`redundant_clone = "deny"`、锁不跨 `.await`、测试外 0 处 `expect`/`panic!`、通配导入仅 `gpui_kit` prelude。
- 未采用：`max-fn-params-bools = 0`（19 处签名重构、收益低）、`panic_in_result_fn`（7 处全在测试，启用破坏 CI）、`expect_used` 测试豁免（降低约束）、`indexing_slicing` 整组（89 处，除 A-03 外均安全）、`as_conversions`/`cast_possible_truncation`（7 处均有界，无失败案例）、`clone_on_ref_ptr`/`wildcard_imports`（风格项）、`print_stdout`/`print_stderr`（启动期诊断不可见需产品决定）。
- 由 BeautifulRust 规则产出的真实缺陷：A-03（Must）、A-04（Should）；调研发现的其他真实缺陷已计入上表。

## 本轮环境与未验证项

- 本机 Windows + WSL：WSL 有 docker 29.7.2、cargo/rustc 1.97.1、python3 3.14、luacheck、stylua 2.7.0；`rust-toolchain.toml` 固定 1.100，WSL 缺 rustup/rustfmt/clippy；Windows 侧 rustup 1.100.1（cargo/rustc/clippy/rustfmt）可用，WSL 可调用 `cargo.exe`/`rustfmt.exe`。Rust 文件保持 LF。
- 未验证：实机窗口/读屏/键鼠联调（`live::workbench`、`live::windows` 2 个 `#[ignore]` 测试未跑）、macOS 构建与快捷键真机、真实 systemd/公网 HTTPS/Nginx/真实主机恢复、Release 工作流整链路、C11 SDK 的 Windows/macOS 与真实 TLS、`dashboard >10k` 与 9999 会话经真实 HTTP 的复测。
- 后续改进项：客户端分批导入以真正支持 2 MiB 单文件（SC-5）；概览多次 dashboard 扫描共享/缓存（SA-11）；`string.gsub` 沙箱内存边界（SC-6）；`store.lua` 启动校验（SC-7）；AGENTS.md 产品契约文案（OPS-16）；UI 7 项待办（UI-30..36）；桌面端网络层 4 项 Nice（A-06..09）。

## 本轮验证记录（主代理收尾，本地）

- 桌面端（Windows Rust 1.100.1）：`cargo fmt --all -- --check` 通过；`cargo clippy --locked --all-targets --all-features -- --deny warnings` 与 `-p traaauth-recipes` 版本均 0 警告；`cargo test --release --locked` 30 tests：28 passed、0 failed、2 ignored（隐藏窗口联调）；`cargo test --release --locked -p traaauth-recipes` 3 个交互测试通过；`cargo build --release --locked` 通过。
- 服务端（WSL + Docker 镜像 `traaauth:audit-after2`，临时空库）：`bash server/tests/live.sh data activity diagnostics hpke sandbox limits sdk-call workbench maintenance manage management projects online duplex encrypted sdk-timing` 全部 exit 0（`sdk-timing` 中 `Peer closed` 为预期日志，断言通过）；`bash server/tests/live.sh deployment` 由 ops-docs 跑通。
- 文档与 Lua/C：`python3 script/check-ai docs` PASS（4 个配方片段、6 个脚本单测）；`luacheck server sdk/lua` 0 warnings/0 errors（58 文件）；`stylua 2.7.0 --check server sdk/lua` 通过；C SDK cmake/ctest 与 Lua 套件见 SDK 条目；typos/actionlint/zizmor/链接检查见 OPS 条目。
- 依赖：`cargo-audit 0.23.0` exit 0；`cargo-deny 0.22.3 check advisories bans licenses sources` 全部 ok。
- CI：提交 `c246d73` 首次推送仅 `依赖策略与未使用依赖`（`cargo shear` 报未使用直接依赖 `uuid`）与 `桌面端（Rust，ubuntu-latest）`（Linux rustfmt 对 `render.rs`、`session.rs` 的换行要求）失败；已在提交 `bdea1ad` 修复（移除 `uuid` 直接依赖并更新锁文件、按 rustfmt 格式化）。GitHub Actions CI run `52243899717`（提交 `bdea1ad`）全部任务通过：工作流检查、Lua lint、服务端测试、C11 SDK、cargo audit、cargo deny/shear、桌面端 ubuntu/windows/macos、typos、配方与验收脚本、全部检查通过。
- 未在本地运行：实机 GUI/读屏/键鼠联调、Release 工作流整链路（需人工在目标平台实测）。
- 补充（第 2 轮开始前，提交 `cad16f4`）：`TRAAUTH_TEST_HIDDEN=1 TRAAUTH_TEST_IMAGE=traaauth:audit-after2 bash client/tests/live.sh` 通过：`live::windows` 1 passed、`live::workbench` 1 passed（资源空目录/分块导入导出/移动/冲突/维护范围、登录/错误令牌/正确令牌、概览与趋势、终端接入、发卡 21 张分页与跨页勾选分批封禁、导入预览与计划提交、业务数据、业务入口、设置分组合并保存、资源新建编辑保存、401 重新验证保留页面、软件切换返回、服务器资源维护、切换服务器窗口绑定独立）。

## 第 2 轮（深度审计：端到端主流程、规模与测试）

用户再次要求按 `/ponytail-audit` 做深度审计。本轮以 15 名只读深审成员覆盖：公开授权链、会话/审计/失效、卡密生命周期、导入解析、数据存储事务、工作区/项目、HTTP/实时通道/沙箱、桌面网络、桌面状态机、C11 SDK、Lua SDK、安装备份发布、文档契约、测试有效性、性能规模；随后由 6 名修复成员并行落地。第一轮遗留 18 项全部关闭或转入本轮条目（含 2 MiB 桌面自动分批导入、gsub、启动校验、概览缓存、UI-30..36、A-06..09、OPS-16..18 等）。本轮新增发现如下。

### 第 2 轮数量汇总（按本表条目计）

| 范围 | 发现 | Must | Should | Nice | 已修复 | 已验证 | 待修/部分 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 服务端核心 | 24 | 3 | 16 | 5 | 13 | 13 | 11 |
| 模板与工作台 | 19 | 5 | 12 | 2 | 13 | 13 | 6 |
| 桌面端网络层 | 9 | 0 | 6 | 3 | 7 | 7 | 2 |
| 桌面端界面 | 26 | 1 | 15 | 10 | 24 | 24 | 2 |
| Lua/C SDK | 18 | 0 | 13 | 5 | 17 | 17 | 1 |
| 脚本、发布、CI、文档 | 25 | 1 | 19 | 5 | 24 | 24 | 1 |
| **第 2 轮合计** | **121** | **10** | **81** | **30** | **98** | **98** | **23** |

### 服务端核心

- **R2-SC-1 [Must][已验证] gsub 防护重写（内存绕过 + 语义回归）**：旧防护带反向引用快路径按 `9*#value` 少估替换串上万个 `%1`，`gsub(rep("a",16000),"(a+)%1",rep("%1",15000))` 峰值 +422 MiB 才拒绝；`gsub("abc","c$","%0!")` 返回 "abc"（包捕获使 `$` 失效）；`(.)%1` + `%0!` 4096 输入被误拒。改：不解写模式，先按匹配数/捕获总长精确统计输出长度，超预算直接拒绝，否则原生执行；差分测试覆盖 `$`、`^`、反向引用、`%0..9`、位置捕获、空模式等，峰值断言 <96 MiB。验证 `live.sh sandbox` exit 0。
- **R2-SC-2 [Must][已验证] data.clear 大数据清理 500**：写入 150,000 条持久记录后 `data.clear` 在 box.atomic 内超 1s slice 回滚（1.15s），删除软件/停用/重置永久 500；改两条 `DELETE FROM application_data/application_live WHERE app_id = ?`（不缓存预处理语句）；150,000 记录经 `apps.handle delete` 成功清零，`tests/data.lua` 覆盖。
- **R2-SC-3 [Should][已验证] manage 输入上限 32→256 KiB**：24 KiB 原文经 JSON 转义可超 32 KiB（实测 24013B CSV 被 400「32 KiB」拒绝）；manage 改 256 KiB，错误文案同步，HTTP 体仍 512 KiB，public/internal 仍 16 KiB；`limits.lua` 改为 256 KiB 恰好通过/+1 400。
- **R2-SC-4 [Should][已验证] JSON 数组被当作对象输入**：`runtime.invoke` 仅 `type(input)=="table"`；新增 `is_object`（非字符串键 400「请提供操作名和 JSON 对象参数」，空数组按空对象）；limits 覆盖 public/manage 数组。
- **R2-SC-5 [Should][已验证] 尾斜杠 Pointer 服务端接受、桌面拒载**：`check_pointer` 接受 `"/name/"`（桌面 `pointer_valid` 拒绝，保存成功但加载报列路径无效）；改为除根 `/` 外拒绝末尾 `/`；`tests/projects.lua` 覆盖合法 `/name` 与 `"/name/`、`//name`、`/a//b` 422。
- **R2-SC-6 [Should][已验证] 服务端主动终止会话无终态帧**：封禁/冻结/断开/到期只 shutdown，SDK 本地租约未到期时误报网络错误；`channel` 的 `next_event` 保留 status/reason，401/403/404 发送加密 `{type="closed", status, error}` 后关闭；两套 SDK 已识别（见 R2-SDK-3）；`realtime.lua`/`duplex.lua` 回归通过。
- **R2-SC-7 [Should][已验证] 保存临时文件可见残留**：`file.<uuid>.tmp` 崩溃残留会被 tree.scan 当普通资源；改 `.<name>.<uuid>.tmp` 隐藏前缀；测试断言同目录/隐藏/不进 entries 与 stamps、遗留文件 read 404。
- **R2-SC-8 [Should][已验证] `fiber.extend_slice(4)` 跨请求累积**：实测 3×extend 后 6s 不截停；改 `fiber.set_slice({warn=4,err=4})` 每次 manage invoke 重置固定 4s；limits 覆盖。
- **R2-SC-9 [Should][已验证] 缺失引用页面阻断新文件创建**：坏页面使 `create_source ui/Audit.json` 与任意 `ui/` 新文件 422；新建空文件不再跑整页引用校验（模板脚本仍先 prepare），保存/导入/移动仍严格；projects 覆盖。
- **R2-SC-10 [Should][已验证] 目录含不可见项无法删除/移动**：`inspect` 遍历全部子项导致外部 `.DS_Store` 等报「目录包含受保护的资源」；改为只遍历 `tree.visible` 子项（随 rmtree/rename 清理）；tests/projects 覆盖。
- **R2-SC-11 [Should][已验证] 分块上传 180s 从首块固定计时**：慢链路 >180s 中途 409 重来；改为每接受一块重置 180s 空闲超时（旧 timer 取消/重建）；未加自动化（依赖真实 180s，后续可注入时钟补测）；API 文案已同步。
- **R2-SC-12 [Nice][已验证] 启动格式校验补齐**：data.lua 校验 application_data/application_live 的 format、主键与 live 的 deadline 索引；channel.lua 首次创建 service_identity 带 format(kind/secret string)，旧库按行校验并补格式；不符启动即拒绝且不创建兄弟空间；`tests/data.lua` 覆盖。
- **R2-SC-13 [Should][已验证] workbench `batch` 命令校验**：与客户端 catalog 规则一致（仅 fields/max_items/max_bytes/max_total/sum/join；必须 form+preflight、不得与 chunk 并用；fields 属于表单且不重复；正整数限制；sum/join 非空字符串数组）；16 个非法用例 422 且原文不变；支撑 Licenses 分批导入。
- **R2-SC-14 [Must][待修] Lua 原生模式匹配回溯绕过指令上限**：`string.find(rep("a",30).."b", rep("a*",10).."c")` 在 20 万指令预算下实测 97.6s 不返回（C 匹配器不经过指令钩子、无让出点），单次 public 请求可冻结 TX。需受限模式匹配器/限制模式特性/移出 TX + 超时；高优先。
- **R2-SC-15 [Should][待修] HTTP 头/体无总上限与读超时**：40 MiB 未结束请求头无响应、RSS 64→113→195 MB；半头 2s 无超时；半 body / 超大 Content-Length 不发 body 永久阻塞（read_message 与库排空均无超时）。需 listener idle_timeout、头体总量与排空时限（查 http 1.9.1 选项，不破坏实时长连接）。
- **R2-SC-16 [Should][待修] 登录握手无限流**：仅 48 并发信号量与每钥 131072 计数（约 30s 换钥），无按 IP/全局速率；未认证流量可占满应用线程/TX。建议令牌桶限速并下调计数。
- **R2-SC-17 [Should][待修] NaN/Inf 读写产生非法 JSON**：`ctx.data.set("nanv",0/0)` 存入 `[nan]`；`json.encode({v=0/0})` 输出 `{"v":nan}`、`1/0`→`inf`；`json.decode('{"a":1e999}')` 得 inf；dispatch 仅查长度/UTF-8，HTTP 200 返回非法 JSON；2^53+1 解码为 cdata int64。需输入/输出有限数与数字策略校验。
- **R2-SC-18 [Should][待修] 非 UTF-8 键/值可写入但不可管理**：`check_key` 仅查 1–256 字节不查 UTF-8；文档称键为 UTF-8 文本；非 UTF-8 记录被 data_list 跳过、管理接口 400，分页结果还会让 public 500/manage 422。需 check_key 与 api.set utf8 校验。
- **R2-SC-19 [Should][待修] 内部绝对路径/行号泄露给管理端**：保存非法页面/运行出错返回 `/work/core/workbench.lua:1010: overview：…`；`page_error` 带路径与行号。需在返回边界剥离位置前缀或向外 `error(msg,0)`，日志保留原文。
- **R2-SC-20 [Should·测试][待修] 测试有效性与信任边界缺口**：时区/日界测试自指（删掉 catalog.lua 全部 offset 运算 management 仍全绿）；uploads 8MiB/256KiB/512KiB/transfer 校验缺测；队列未投递先 reply→409、未知 64hex→expired、TTL 缺测；跨端页面/名称共享 fixture 缺失；activity/online/sdk-call 固定 sleep 偶发。逐项补测试（详见 deep-tests-verify 报告）。
- **R2-SC-21 [Nice][待修] 启动校验仍缺 temporary/engine 与 applications 索引**：check_space 未断言 `space.temporary == temporary`/engine；已有 applications 的 primary/name 索引未校验唯一与列；异构恢复可能把非临时 live 当临时恢复或丢持久数据。
- **R2-SC-22 [Nice][待修] 管理令牌比较非恒时 + /api/manage 无失败限速**：`authorization ~= authorization` 对长令牌存在前缀时序侧信道（实际难度高），可恒时比较并加失败限速。
- **R2-SC-23 [Nice][待修] x-real-ip 未校验 IP 字面量**：仅信任配置代理时采信该头（正确），但只截 64 字节，未验证是 IPv4/IPv6，代理配置不当时可写入任意来源 IP 到会话/审计/首绑。
- **R2-SC-24 [Nice][待修] app 级唤醒惊群**：`signals.wake(app)` 唤醒该软件全部会话，每个重跑 apps.push；保存配置时数千会话同时重查。可错峰/分批。

### 模板与工作台

- **R2-T-1 [Must][已验证] JSON 导入完全不可用**：新解析器误用沙箱不存在的 `pcall`/`next`，任何 JSON 输入 422 `attempt to call global 'pcall'`；重写为非抛出式失败标志逐层返回（数组 null 保留位置、严格 number、拒绝孤立代理）；workbench 覆盖 JSON 数组/对象/畸形。
- **R2-T-2 [Must][已验证] max_devices 合法值导致第 348 个设备登录 500**：卡记录 64 KiB 硬上限；新增 `MAX_DEVICES=200`（issuance 校验 1–200，`device_limit` 对旧值封顶 200；最坏字段 200 设备 52,880B、240 设备 62,720B）；201→400；130 设备分页正常。
- **R2-T-3 [Must][已验证] plan 与内容/长度不绑定且 1→0 放宽任意**：改为 `<决策串>:<sha256(规范化唯一项+影响生成默认参数)>`，多批以 `|` 连接，校验批次数/决策长度/摘要；0→1 或任何变化 409 整批回滚；仅 import_text 允许 planned=1→actual=0 且原因仅为「已存在」计 skipped，到期导致仍 409；import_cards 严格全等；覆盖 A\nB→A\nC、多余字符、到期、跨批重复、篡改第二批回滚。
- **R2-T-4 [Must][已验证] 概览重复全量扫描**：新增 `dashboard_items`（同参数最近 dashboard 5 秒缓存，无则重算），概览趋势表改用；dashboard 一次全范围 counts；实测 10k 卡两次 dashboard 1.004s → dashboard+items 0.505s，页面扫描 2→1 次；workbench 3000 卡回归通过。
- **R2-T-5 [Should][已验证] 导入器严格性与对称还原**：顶层/行未知字段白名单 400；include_expired/infer 布尔严格；CSV 列数超表头 400；错误用数据记录序号；JSON null 保留位置报错；单列 `key/卡密` 表头跳过；多行 `{...}`/`[...]` JSON 失败回退文本；key/note 对称剥离公式前缀 `'`；CSV activated/expires 仅 `^%d+$`、JSON 数字严格；整段文本/key/note UTF-8 校验；旧 id,key 规则移除；全部 workbench 断言通过。
- **R2-T-6 [Should][已验证] 授权失效后会话清理与续期落盘**：`logout`/内部 `close` 先 check_license 403 不清槽/队列/recent；管理员 disconnect 对到期会话 409 但槽仍在；续期后 license_expires 不落盘误报 expired。改：valid_session 仅校验 token/digest，logout/close 清理槽/队列/写 recent；disconnect 按 live 存在且 id 匹配；check_session 字段变化写回 live；activity/duplex/online/workbench 通过。
- **R2-T-7 [Should][已验证] policy 字段类型被静默改写**：`auto_update="true"`、`unbind_policy=false`、`unbind_hours=false`、`version=false`、`update_url=false` 被 or/==true 转合法；改严格类型校验 400「软件选项无效」；workbench 覆盖。
- **R2-T-8 [Should][已验证] 编辑时 max_sessions=1 默认值踢掉在线会话**：与 max_devices 对称归一化（未指定且卡值为 1 视为 nil）。
- **R2-T-9 [Should][已验证] 大写十六进制 ID/游标被接受**：license_filter 与 catalog 游标用 `[^%x]`；改小写 `[^0-9a-f]`。
- **R2-T-10 [Should][已验证] 免费模式仍要求 key 为字符串**：free_mode 分支移到 key 类型校验前；online free login 通过。
- **R2-T-11 [Should][已验证] workbench 测试弱断言**：旧组件拒绝只查 nil、只查 not truthy、恒真 gsub 断言；改断言 403/422 状态与原因并删除恒真断言。
- **R2-T-12 [Should][已验证] Licenses import 声明 batch 与帮助文案**：fields=[file,text]、max_items 1000、max_bytes 24576、max_total 2097152、sum=[count,skipped]、join=[plan]；帮助改「最多 2 MiB；每批最多 1000 条、24 KiB，自动分批导入」；workbench 页面校验与管理测试通过。
- **R2-T-13 [Nice][已验证] Manual 布局说明**：`server/workbench/ui/Manual.json` 改为「右侧（窄窗口在下方）」。
- **R2-T-14 [Must][待修] 终端自助解绑在约 1000–1050 在线会话时 500**：public 作用域 20 万指令预算，`auth.unbind→activity.invalidate` 逐会话 finish 超限（实测 1000 成功、1050 500 回滚，live 仍 1050、unbinds 未扣）；max_sessions=9999 合法可达。方案：限定已认证 unbind 用 6M/4s（注意 public DoS）、O(页数) 批量失效标记、或超阈值明确 409 让后台处理。
- **R2-T-15 [Should][待修] 批量失效预算边界**：4 卡×9999=39,996 会话 ban → 422 fiber slice 整批回滚（实测 3.2s；1 卡 9999 成功 1.5s、2 卡成功 2.4s、20 卡×1200 成功 3.0s）；change_cards 前汇总会话数并按阈值分批/返回明确 4xx，或改用批量失效标记。
- **R2-T-16 [Should][待修] devices 空结果扫描全部卡密且无游标**：无 license 过滤且 0 设备时每次全表扫描（10k 568ms、30k 1.39s、50k 1.62s），刷新重扫；需按页游标继续或空结果提前结束。
- **R2-T-17 [Should][待修] 稳态 verify 放大**：每终端每 10s 约 3.5 次完整 push 事务 + 1 次 confirm，实测 500 在线 = 32% 单核，约 1400 在线打满 TX；发 challenge 后立刻再跑 push、confirm 后再 push 的重复事务可减；并记录容量上限/建议 verify_interval。
- **R2-T-18 [Should][待修] 新软件设置页默认 verify_interval/session_timeout 显示为空**：policy 存 nil，Settings 绑定 `$context.app.settings.*` 默认值为空；模板写默认或客户端展示有效默认。
- **R2-T-19 [Nice][待修] 删除约 5 万卡软件阻塞 TX 约 1s**（WAL 50001 行 0.996s，成功但日志 fiber has not yielded >0.5s）；可分批/异步清理。

### 桌面端网络层

- **R2-CN-1 [Should][已验证] 陈旧 401 把刚重新验证成功的窗口再次踢回登录页**：旧令牌 401 在 renew 后仍带 HTTP 401 触发 unauthorized；改为只清发请求时凭据，不匹配当前凭据返回「请求已过期，请重试」；`stale_401_keeps_the_new_credential` 覆盖。
- **R2-CN-2 [Should][已验证] 重复 Connection 头只查首个**：`Connection: keep-alive` + `Connection: close` 仍复用；改 `get_all` 合并判断，任一含 close 或不可解析不复用；测试通过。
- **R2-CN-3 [Should][已验证] 大文本能打开能改但不能保存**：save_source 携带 expected+source，>~256 KiB 文本请求超 512 KiB 必然失败；采用 `request_fits` 打开前按真实序列化大小守卫（不可保存则拒绝打开并提示导出本地编辑）、保存前预检；分块保存需服务端新 op，列后续；测试覆盖 260/300 KiB 与 CRLF 转义。
- **R2-CN-4 [Should][部分] 文件夹导入入口先于依赖导致半套**：稳定排序把 `ui/App.json`、`backend/main.lua` 放最后上传；服务端整组暂存+统一校验+原子发布未做（跨范围设计待办）。
- **R2-CN-5 [Should][已验证] 偏好保存乱序/退出未刷盘**：独立后台任务可旧快照覆盖新快照；改单一 writer 线程 FIFO 合并最新快照，最后窗口关闭同步 flush；`preference_writer_coalesces_to_latest_and_flushes_before_ack`、`history_store_overwrites_only_known_preferences` 通过。
- **R2-CN-6 [Should][部分/待办] UI 状态机缺自动化回归**：隐藏联调补了对话框取消→可再次打开/代次变化、无草稿关闭请求放行等步骤；Alert 按钮点击（取消确认后 busy 复位、401 重验、带草稿切服务器/关窗确认）与对话框 401 仍仅手动/单测；`live.rs` 探针/单测已加。
- **R2-CN-7 [Nice][已验证] 非 ASCII/IDN 管理地址提示不明**：明确提示填写英文域名或 punycode（xn--），不新增依赖；测试覆盖。
- **R2-CN-8 [Nice][已验证] live.sh 0 测试假通过**：`--exact --ignored` 未命中时 exit 0；`client/tests/live.sh`/`server/tests/live.sh` 改为输出 tee 并断言 `test result: ok. 1 passed;`；`bash -n` 通过（未在真实 GUI 跑）。
- **R2-CN-9 [Nice][已验证] catalog v2 校验明显比服务端宽松**：补齐 search/span/导出 label+scope/preferences/chart/filter/command 字段/输入深度等约 40 组正负例；剩余：块级未知字段、部分可选文本类型、label/group 长度、login 品牌 Unicode 空白/C1 对齐，列待办。

### 桌面端界面

本轮报告 26 项（Must 1 / Should 15 / Nice 10），已修 24、待修 2（Nice），并完成 U2/SC-5 分批导入。主要已修：

- **R2-UI-1 [Must][已验证] 对话框在途结果不绑定实例**：取消/关闭后仍弹确认并写库，旧结果关闭/污染新开对话框；新增 `DialogState.id` 与 `Studio.dialog_seq`，`Origin::{Command,Inline,Dialog(id)}` 贯穿 load/preflight/confirm/execute 回调，底部取消走 `dismiss_dialog` 立即清空/递增/close，窗口 X 只清匹配 id，旧结果仅 origin.live 时生效；隐藏探针步骤+单测通过。
- **R2-UI-2 [Should][已验证] 重验证令牌不校验、错误无提示**：先用新 Remote 只读 `list_apps` 校验，成功才 renew+刷新，失败保留表单显示错误并聚焦令牌；重验时地址输入禁用。
- **R2-UI-3 [Should][已验证] 任一命令成功重置所有页内表单默认值**：写成功改 `refresh_page_data`（只刷数据/摘要/$context.app），不丢其他分组未保存输入；筛选、重试、表格刷新保留页内输入（UI-32）。
- **R2-UI-4 [Should][已验证] 批处理/分批部分失败处理**：partial failure 保留对话框并写回错误、`load_page_data` 刷新数据且保留勾选，chunk 取消已成功批次勾选并提示「已处理 N 项，随后失败…」；成功才关闭。
- **R2-UI-5 [Should][已验证] CSV 公式注入**：`write_csv` 对 `=+-@\t\r'` 开头字符串加前导 `'`；server-app 导入端对 key/note 对称剥一个 `'`（仅 `'` 后紧跟危险字符或 `'`）；导出/转义/往返测试通过。
- **R2-UI-6 [Should][已验证] 保存防重只记一个路径**：多标签轮流保存重复发送/假冲突；改每条文档在途 HashSet，回调只移除对应路径；`saving_tracks_each_document_independently` 通过。
- **R2-UI-7 [Should][已验证] 筛选输入每按键即换槽导致非表格块 Spinner 抖动**：输入只留输入框，Enter/清空才提交 filters 并刷新；筛选订阅改用事件来源实体。
- **R2-UI-8 [Should][已验证] 批处理在途 key 含 ids 可换勾选绕过**：`pending_key` 忽略本次勾选 ids；补测试。
- **R2-UI-9 [Should][已验证] 「导出全部」在筛选下只导子集**：scope=="all" 忽略 `$filter`/`$local` 绑定（保留固定输入）；`export_all_ignores_page_filters` 通过；文档同步。
- **R2-UI-10 [Should][已验证] 重载失败清空上一版可用目录/页面**：已有 catalog 时保留旧 catalog/page/center_label 并提示错误，首次加载失败用资源修复页；`failed_reload_keeps_a_loaded_catalog_and_first_load_gets_the_resource_page` 通过。
- **R2-UI-11 [Should][已验证] 同一文本并发/重复打开覆盖草稿**：`doc_seq`/最后请求决定当前标签；测试通过。
- **R2-UI-12 [Should][已验证] 重命名打开中的文件/目录缺校验**：与删除/移动一致先要求关闭相关标签；`tabs_under` 覆盖。
- **R2-UI-13 [Should][已验证] Cloud edit/enable/delete 可用页面输入改写目标/旧修订**：强制当前软件 ID 与当前修订；`software_params` 覆盖。
- **R2-UI-14 [Should][已验证] Cloud edit/enable 后标题栏软件列表未同步**：`apply_summary` 同步 `self.apps`。
- **R2-UI-15 [Should][已验证] toggle 字段标签重复显示**：由复选框承担可见名称与读屏名称。
- **R2-UI-16 [Should][已验证] UI-30..36 七项待办**：load/preflight 回调校验页面+对话框代次（切页/取消失效）；table_page 失败回滚 cursor/previous；手动刷新保留页内表单输入；bind 切换时关闭窗口层 dialog/sheet；image 块按需异步读取项目图片；CSV 导出确认覆盖直接替换（persist）；「更多操作」在无行 ID 时回退首列/标题/「该行」读屏名称。
- **R2-UI-17 [Should/功能][已验证] U2/SC-5 导入分批（总量 2 MiB）**：解析命令 batch 声明（fields/max_items/max_bytes/max_total/sum/join）；TXT 非空行、CSV/TSV 引号感知按记录并每批重复表头（保留引号内换行、CRLF、剥离 BOM、UTF-8 字节计限）、JSON 数组/带 items 对象按条目序列化并保留顶层默认参数；超单记录/总量/批次数上界明确报错；逐批 preflight 汇总 sum/join 供确认，确认后每批用自身 plan 提交，失败提示「第 N 批预估失败（前 K 批已通过）」/「已处理 N/M 批、K 条，第 X 批失败」；6 个单测覆盖切批/表头/JSON/总量/汇总；未声明 batch 的命令仍单次提交。
- **R2-UI-18 [Should/其他已验证]** 跨页导出所选单测、隐藏探针链接单测、导出可覆盖、重新验证地址禁用等均已落地。
- **R2-UI-19 [Nice][待修] readonly number 字段**：对话框只读 number 仍以字符串写 values、内联只读 number 未存值；按 type 保留数字或解析。
- **R2-UI-20 [Nice][待修] 绑定子路径与 `$local` 语义**：`$cursor.id` 取整个游标、`$form.a.b` 视为单键、`$local.<名>` 实为组件路径；需与 client-core 收紧 check_binding 并同步文档。
- **其他待办**：explorer 与其它块并列/嵌套时只渲染 explorer（catalog/workbench 可限制 explorer 为页面唯一顶层组件）；`reload_scope` 在 scope_busy 时直接返回可能错过刚保存版本；批内跨批重复确认数量可能偏大（以实际提交 skipped 为准）；分批导入端到端（2 MiB、跨批重复、失败重试）未在临时空库实测。
- 验证（client-ui 报告，主代理复验见下）：`cargo test --release --locked` 54 passed/2 ignored（复用旧计数时最终以主代理为准）；clippy `--all-targets --all-features -- --deny warnings` 通过；fmt 通过；配方 3 项通过；check-ai docs PASS。

### Lua/C SDK

二轮共 18 项（Must 0 / Should 13 / Nice 5），已修 17，保留待决 1：

- **R2-SDK-1 [Should][已验证] 续期后等待中的业务调用被旧截止杀会话**（C/Lua 均有）：C `pthread_cond_timedwait` 超时即 break、until 不重算；Lua `pending:get` 单次等待；`realtime.read` 把略早于 clock 的 socket:read nil 当断线。修：每次等待按当前租约重算、仅 ETIMEDOUT 继续；read 以 nil=超时循环/""=关闭/errno 判定；假服务端续期：修前 Lua 1.99s 停止、C -2；修后 Lua 2.60s、C rc=0 且 stops=0。
- **R2-SDK-2 [Should][已验证] 401 后 EOF 竞争报成网络错误**：C complete 对挂起请求 401 返回 401 给接收循环；Lua listen 先投递应答再以服务端原因 stop；修后 C on_stop 401、Lua on_stop「请重新登录」。
- **R2-SDK-3 [Should][已验证] 识别新 `closed` 终态帧**：C 校验 status 400–599 并作为停止码；Lua 以 error 停止；无帧 EOF 仍兼容；探针通过。
- **R2-SDK-4 [Should][已验证] C `traa_logout` 过期仍返回 0/on_stop(0)**：新增 had_session + 原子 stop_code；过期未停返 TRAA_SESSION，已停返保存原因，未登录/正常结束返 0；探针通过。
- **R2-SDK-5 [Should][已验证] C confirm 200 缺/非法 valid_for 归为 SESSION**：先判 expiry==0 报 VERIFY，再判 old/end/CAS；CTest pending_cases。
- **R2-SDK-6 [Should][已验证] C JSON 过宽**：接受 NUL 后尾随垃圾、NaN/Infinity/溢出；改为校验尾随仅 JSON 空白并递归拒绝非有限数；重复键保持 json-c 末值并注释；strict_cases 9 坏输入。
- **R2-SDK-7 [Should][已验证] C logout/unbind 畸形 200 先 on_stop(0)**：置 done 前按共享校验函数验证 logged_out/unbound/remaining，非法 VERIFY 并返回 VERIFY；CTest 与假服务端通过。
- **R2-SDK-8 [Should][已验证] C json-c 分配失败未检查**：新增 traa_detail_add 等检查并清理，失败返回 TRAA_SYSTEM；严格 C11 零警告+CTest（OOM 仅静态/逻辑）。
- **R2-SDK-9 [Should][已验证] Lua 并发请求会话结束误报连接失败**：`link.stop_reason` 保存原因，current ~= link 时返回该原因；closed 探针返回「请重新登录」。
- **R2-SDK-10 [Should][已验证] Lua logout 先 stop 后校验**：校验通过才 stop；畸形 200 on_stop「验证响应无效」；正常 true,nil,200。
- **R2-SDK-11 [Should][已验证] Lua 登录协议/验签失败统一报连接失败**：区分验证响应无效/协议升级失败与连接/IO；错误公钥探针返回「验证响应无效」。
- **R2-SDK-12 [Should][已验证] Lua call/unbind/logout 丢弃 status**：返回 `data/remaining/true, reason, status`（nil 本地/连接失败）；文档需同步（LUA-SDK.md 交 ops 后续补齐，见待办）。
- **R2-SDK-13 [Should][已验证] Lua 参数顺序与数组/挑战校验**：call 先校验操作名/参数再 authorized；回调 params 要求 map；verify.challenge 校验 1–64 hex，非法 stop「验证响应无效」。
- **R2-SDK-14 [Nice][已验证] C verify.challenge 超长/非 hex 曾 TRAA_INVALID**：改校验 1–64 hex 并报 TRAA_VERIFY。
- **R2-SDK-15 [Nice][已验证] C unbind.remaining > INT_MAX 饱和接受**：按 int64 读取校验 0..UINT_MAX，超限 VERIFY。
- **R2-SDK-16 [Nice][已验证] C 断线挂起 traa_call 返回 SESSION 而 on_stop NETWORK**：挂起请求返回 stop_code（无则 SESSION），与 on_stop 一致。
- **R2-SDK-17 [Nice][已验证] CTest 覆盖扩展**：strict_cases（9 坏输入+空白+重复键）、pending_cases（坏/合法 confirm）、logout/unbind/remaining/challenge 用例；构建零警告、CTest 1/1 通过；clang-format dry-run 通过；luacheck sdk/lua 0/0；WSL 直跑 sdk-c.lua 与 Lua 套件 hpke/sdk-call/encrypted/online/duplex/sdk-timing 通过。
- **R2-SDK-18 [Nice][待决]** Lua logout 在本地租约过期时返回 `nil,"请重新登录"`（C 返回 -4）：为两端一致保留现状，待产品统一；另两候选待办：`openssl.lua` 注释称密钥不经 Lua 环境不准确（X25519 共享密钥/HPKE key/AEAD 明文在 Lua 字符串中无法清零，应改注释/文档）；`events` 容量 16 满时 listen 无超时 put 阻塞，慢回调+≥16 推送会阻塞应答直到超时，待评估。
- 文档同步点（待 ops 后续补）：`docs/LUA-SDK.md` 补第三返回值 status、closed 帧、on_stop 原因、challenge 校验、数组 params 拒绝、logout 过期返回约定；`sdk/c/README.md` 补重复 logout 返回上次终止原因；`sdk` 未在 CI 运行并发套件（见 R2-OPS-1）。

### 脚本、发布、CI、文档

二轮共 25 项（Must 1 / Should 19 / Nice 5），已修 24，待修 1（Must）：

- **R2-OPS-1 [Must][待修] C11 并发/协议联调未进入 CI**：`sdk-c` job 仅 ctest（仅注册 lifecycle），`live.sh sdk-c`/`sdk-parallel`（8 线程×16 并发、回调替换）只在本地；尝试在 `traaauth:ci` 镜像编译因 Ubuntu 22.04 的 curl 7.81 < CMake 要求 7.85 失败，宿主机 24.04 编译产物又无法在 22.04 运行；已撤回会必挂的步骤。建议 sdk 在 `sdk/c/CMakeLists.txt` 注册 parallel 为 CTest，或改用满足 curl ≥7.85 的构建/运行镜像再接入；当前 CI 覆盖与文档声明不符。
- **R2-OPS-2 [Should][已验证] AGENTS.md 产品契约过期**：「软件中心」「标签」等改为当前「管理软件」开始页、管理服务器页/已保存列表切换、现有页面清单；保留长期约束。
- **R2-OPS-3 [Should][已验证] release.yml 校验和 glob**：显式数组 `sha256sum -- "${expected[@]}"` + `sha256sum --check --strict SHA256SUMS`；actionlint 0 发现。
- **R2-OPS-4 [Should][已验证] run-container.sh 手动源码挂载仍依赖 rocks 源**：缺 `.rocks` 时校验 SHA-256 后从固定标签源码 `tt rocks make`；容器实测构建 lib.so 与 version.lua=1.9.1（最后 exec docker 因容器无 docker 未跑）。
- **R2-OPS-5 [Should][已验证] traaauth wrapper 不读 service.env 的 TRAAUTH_DATA/TRAAUTH_CONTAINER**：设置 TRAAUTH_DATA 时 `sudo traaauth backup` 会绕过外部数据保护、生成缺数据库/签名身份的归档并报成功；自定义容器名使 status/healthy/backup 保护/https.sh docker port 用错容器。已让 wrapper 读取导出两变量，https.sh 用 `${TRAAUTH_CONTAINER:-traaauth}`；模拟 systemctl/docker 实测通过，README 同步。
- **R2-OPS-6 [Should][已验证] backup.sh restore 解包失败留下半成品目录**：加失败清理 trap；模拟 tar 失败验证目录被删。
- **R2-OPS-7 [Should][已验证] CI 抓不到部署/发布回归**：`server-test` 新增 `bash server/tests/live.sh deployment` 与 `scripts/package_server.sh + sha256sum -c`；本地实测发布包 OK；DEVELOPING 同步。
- **R2-OPS-8 [Should][已验证] traaauth backup 被 SIGINT/SIGTERM 打断服务不恢复**（dash 不执行 EXIT trap）：加 `trap 'exit 130' HUP INT TERM`；以进程组发 TERM 实测退出码 130 且日志出现 `start traaauth.service`、「原服务已重新启动」。
- **R2-OPS-9 [Should][已验证] backup 收进符号链接的 server/data/resources**：create 拒绝符号链接 data/resources，restore 检查归档内必须是目录条目且无同名符号链接/文件；两类归档均被拒且不创建目标目录。
- **R2-OPS-10 [Should][已验证] install/https 先 APT 装旧版本再检查门槛**：不再 APT 安装旧 docker.io，Docker 缺失直接给官方安装指引；https.sh 安装任何包前检查 Certbot 5.4+ 与续期定时器；`check_docker` 对 24.0.7 stub 拒绝；README/QUICK-START/RELEASE 同步。
- **R2-OPS-11 [Should][已验证] install_service 中途失败留下 traaauth 账户**：EXIT trap 在部署落地前删除本次创建的用户/组；README 中断表更新。
- **R2-OPS-12 [Should][已验证] 基础镜像浮动 tag**：Dockerfile 两处 FROM 与 run-container.sh 固定 `tarantool/tarantool:3.9.0@sha256:e6550284…fb5e`（取自 RepoDigests），RELEASE 写明升级时获取与同步替换 digest 的方法；未实测新 digest 的 docker build。
- **R2-OPS-13 [Should][已验证] PR 只跑 Ubuntu、打包脚本仅 tag 才跑**：CI 新增 `platform-smoke`（PR 时 Windows/macOS `cargo check --locked --workspace --all-targets`，30 分钟），Linux test 在 make build 后跑一次 `package_desktop.py`；ci-ok 纳入新 job（未在 GitHub 实测）。
- **R2-OPS-14 [Nice][已验证] 禁用 IPv6 主机 https 写死 `listen [::]`**：按 `/proc/net/if_inet6` 决定是否生成；预览输出正常。
- **R2-OPS-15 [Should][已验证] Release 安装说明绕过校验**：改为先下载 install.sh + SHA256SUMS、`sha256sum -c --ignore-missing SHA256SUMS` 再执行；README/QUICK-START 同步。
- **R2-OPS-16~24 [Should/Nice][已验证] 文档-实现一致性 9 项**（deep-docs）：QUICK-START 验证授权改「在线会话」页/行更多菜单「断开会话」；「生成」改「生成卡密」；API dashboard `day` 为按 offset 本地日历日 `YYYY-MM-DD`、NATIVE 趋势口径同步；integration 仅校验地址格式不发起 TLS/网络；软件 ID/公钥入口改为管理软件列表与终端接入 signing_key；README「服务器工具」→「管理服务器」页「服务器资源」、「服务器日志」→「运行日志」；NATIVE 重新验证改为重取 `/api/login`、等待/失败显示通用连接表单并保留地址；NATIVE/README/ARCHITECTURE/ENGINEERING 单窗口单连接、并行需多开实例；NATIVE list 本地搜索改「显式声明 id_path」、README 备份表补 `package_desktop.py`、`TraaAuth.sh`、`NATIVE.md`。
- **R2-OPS-25 [Should][已验证] 队友行为同步文档**：batch 命令声明与分批导入（2 MiB/每批 1000 条/24 KiB/失败提示/跨批重复跳过）、manage 输入 256 KiB、6M 指令、固定 4s slice、dashboard_items 缓存、max_devices 1–200 与 64 KiB、gsub 内存预算、启动校验、保存临时文件命名、上传空闲 3 分钟重计、免费模式不需卡密、plan 不透明令牌、终态 closed 帧、会话清理语义、CSV 公式防护与导出全部不受筛选、概览一次扫描等已同步 API/NATIVE/README/CHANGELOG；文档同步项中 `docs/LUA-SDK.md` 的 SDK 二轮新增返回值/closed 帧/on_stop 原因等尚未补（见 R2-SDK 待办）。
- 验证：`bash -n`/`sh -n` 全部脚本通过；ShellCheck 0.10.0 0 发现；actionlint 1.7.7 0 发现；zizmor 1.33.1 无发现；typos 1.53.0 通过；链接检查 17 md 无问题；`python3 script/check-ai docs` PASS；package_server + sha256sum -c 通过；信号/备份/安装 stub 模拟测试通过。未验证：新 digest docker build、新 CI job 实际运行时间/结果、真实 systemd/Certbot/Nginx 与 GitHub Actions 全链路、最新代码下重跑 deployment。

### 第 2 轮验证记录（主代理收尾）

- 桌面端（Windows Rust 1.100.1，WSL 调 `cargo.exe`）：`cargo fmt --all -- --check` 0 差异；`cargo clippy --locked --all-targets --all-features -- --deny warnings` 通过；`cargo clippy --locked -p traaauth-recipes --all-targets --all-features -- --deny warnings` 通过；`cargo test --release --locked` **54 passed / 0 failed / 2 ignored**；`cargo test --release --locked -p traaauth-recipes` 3 个交互测试通过；`cargo build --release --locked` 通过。
- 隐藏窗口联调（`TRAAUTH_TEST_HIDDEN=1 TRAAUTH_TEST_IMAGE=traaauth:audit-after2 bash client/tests/live.sh`）：`live::windows` 1 passed、`live::workbench` 1 passed（含新加对话框取消/代次/无草稿关闭探针步骤与既有全流程），`client_live_rc=0`。
- 服务端（`TRAAUTH_TEST_IMAGE=traaauth:audit-after2 bash server/tests/live.sh data activity diagnostics hpke sandbox limits sdk-call workbench maintenance manage management projects online duplex encrypted sdk-timing`）：全部通过，`server_live_rc=0`；`bash server/tests/live.sh deployment` 通过（安装、发卡、备份、恢复一致、重启、独立目录恢复），`deployment_rc=0`。
- 集成中发现并修复一个回归：logout/unbind 会唤醒推送使会话失效，新终态 `closed` 帧可能先于 logout 应答写出，客户端先收到 401 报「请重新登录」（`sdk-call.lua:199` 随机失败）；修复为 `link.ending` 期间推送收到 closed 时不再发送（由请求应答结束连接），复跑 sdk-call 与全套通过。
- 依赖：`cargo-audit 0.23.0` exit 0（5 条 allowed warnings）；`cargo-deny 0.22.3 check advisories bans licenses sources` 全部 ok。
- 文档与 Lua：`python3 script/check-ai docs` PASS（4 配方片段、6 个脚本单测）；`luacheck server sdk/lua` 0 warnings/0 errors（58 文件）；`stylua 2.7.0 --check server sdk/lua` 0 差异；`bash -n` 全脚本通过；typos/actionlint/zizmor/链接检查/ShellCheck 由 ops-docs 在收尾时实测通过；`scripts/package_server.sh` + `sha256sum -c` 通过。
- 未在本地验证：新基础镜像 digest 的 `docker build`、新 CI 的 `platform-smoke` 与部署/打包步骤在 GitHub 上的实际运行、C11 SDK 并发套件（`live.sh sdk-c`/`sdk-parallel`）在 CI 的接入（见 R2-OPS-1）、真实 systemd/Certbot/Nginx 与公网链路、C SDK 的 Windows/macOS 构建、真实 GUI/读屏交互（隐藏联调已跑，Alert 按钮点击等仍为手动）、2 MiB 分批导入端到端大数据量实测。
- GitHub Actions CI：提交 `80f2df4` 的 run `52252984069` 首次尝试除 `桌面端（Rust，macos-latest）` 因 runner 被取消（无任何步骤日志，基础设施原因）外全部通过；`gh run rerun --failed` 后第 2 次尝试全部任务通过，结论 success（服务端测试/部署/打包、C11 SDK、cargo audit/deny/shear、三平台桌面端、Lua lint、typos、配方与验收脚本全部通过）。
- 第 2 轮仍待修的高优先项：R2-SC-14（Lua 模式回溯可冻结 TX）、R2-T-14（自助解绑 1000+ 会话 500）、R2-T-15（4×9999 会话批量失效 422）、R2-SC-15（HTTP 头体超时/上限）、R2-SC-17/18（NaN/Inf、非 UTF-8 键值）、R2-SC-19（内部路径泄露）、R2-SC-16（登录限流）、R2-T-16/17（devices 空扫描、verify 放大）、R2-SC-20（测试缺口）与 R2-OPS-1（C11 并发进 CI）。

## 第 3 轮（遗留高危项收口）

第 2 轮遗留 23 项中：**关闭 14 项**（R2-SC-17/18/19/21/22/23、R2-T-14/15/16/18、R2-UI-19/20、R2-SDK-18、R2-OPS-1），**部分缓解 3 项**（R2-SC-14 模式回溯、R2-CN-4 原子导入、R2-CN-6 Alert 自动化），**仍待办 6 项**（R2-SC-15/16/20/24、R2-T-17/19）。另新增并处理若干跨端一致性项，并在 CI 验证中发现 json-c 0.18 兼容缺陷（R3-SDK-6，已修）。第 3 轮共跟踪 35 项：已修 24、部分/沿用缓解 4、仍待办 7（与上段按轮次口径略不同，以本表为准）。

### 第 3 轮数量汇总

| 范围 | 处理项 | Must | Should | Nice | 已修 | 部分/待修 |
| --- | --- | --- | --- | --- | --- | --- |
| 服务端核心 | 12 | 1 | 7 | 4 | 7 | 5 |
| 模板与工作台 | 6 | 1 | 5 | 0 | 4 | 2 |
| 桌面端（网络/界面） | 9 | 0 | 7 | 2 | 7 | 2 |
| Lua/C SDK | 5 | 1 | 1 | 3 | 3 | 2 |
| 脚本、发布、CI、文档 | 3 | 1 | 2 | 0 | 3 | 0 |
| **合计** | **35** | **4** | **22** | **9** | **24** | **11** |

### 服务端核心

- **R3-SC-1 [Must·部分] 模式匹配回溯缓解**：受限调用内拦截 `string.find/match/gmatch/gsub`（plain=true 的字面 find 除外）：模式 >256 字节、无界重复（`* + -`，字符集/转义外）>6、可选 `?` >8 直接拒绝（「模式过长/包含过多无界重复/包含过多可选分支」）。审计复现 `rep("a*",10).."c"` 现在立即拒绝；模板现有模式（含导入数字解析、trim 等）全部通过 management/sandbox。**残余风险**：≤6 个无界重复配大文本仍可能慢回溯，需带步数上限的匹配器或把业务匹配移出 TX（未做）。
- **R3-SC-2 [Should][已验证] NaN/Inf 非法 JSON**：data.lua 有限 JSON 词法检查，`api.set` 拒绝非有限/非 UTF-8 值；`runtime.invoke` 输入检查（public/manage 含 1e999/NaN → 400「请提供操作名和有效的 JSON 参数」）；dispatch 结果有限性检查（业务返回 NaN/Inf 回滚，public 500/manage 422）；测试覆盖读写/回滚/输入。
- **R3-SC-3 [Should][已验证] 非 UTF-8 键/值**：`check_key` 加 UTF-8 校验；`api.set` 要求编码后为有限 UTF-8 JSON；测试覆盖 records/live 拒绝且原数据可读。
- **R3-SC-4 [Should][已验证] 内部路径/行号泄露**：workbench（page_error/validate/command_error）与 runtime（evaluate、manage 422、actions 422）新增 `public_reason` 剥离 `/…lua:行:` 前缀；projects 测试确认 422/page_error 不含 `/work/` 或 workbench.lua，原文不变。
- **R3-SC-5 [Should][已验证] 绑定语法与 label/group 上限两端一致**：check_binding 收紧为与 client catalog 一致（仅 form/row/result/context/filter/local/selected/cursor 源；`$form/$filter` 单段；`$selected/$cursor` 仅裸绑定；`$row/$result/$context` 点分多段；`$local` 十进制序号段；未知源/空段/尾点拒绝）；页面 label/group 上限 120 字符（维护页同步）；项目测试覆盖。
- **R3-SC-6 [Should][已验证] explorer 唯一顶层**：workbench.lua 与客户端一致，explorer 只能作为页面唯一顶层组件，不可并列/多个/嵌套；projects 测试合法+3 非法 422。
- **R3-SC-7 [Nice][已验证] 启动校验补齐**：data.check_space 断言 engine=="memtx" 与 `space.temporary==temporary`；store.initialize 对已有 applications 校验 engine/temporary、primary(id)/name(name) 索引列与唯一性；调整为先建索引再 data.initialize，失败启动不留无索引空间；data 套件通过。
- **R3-SC-8 [Nice][已验证] 管理令牌时序与失败限速**：`http.lua` 令牌逐字节恒时风格比较（长度计入）；同一 peer 60s 内失败 >10 次返回 429「管理令牌尝试过于频繁，请稍后再试」，成功清零、表上限 1024（无自动化测试）。
- **R3-SC-9 [Nice][已验证] x-real-ip 校验**：仅当可信代理命中且 `x-real-ip` 为合法 IPv4/IPv6 字面量（≤45、十六进制/点/冒号、至多一个 ::、IPv4 段 ≤255）时采信，否则用真实 peer.host。
- **R3-SC-10 [Should·部分] HTTP 头/体无总上限与读超时**（R2-SC-15）：40 MiB 半头、半 body 永久阻塞。已做：三个 listener（公共/管理 TCP/私有 Unix）设 `idle_timeout = 20`（请求头读取受限时）；`read_message` 按 Content-Length 在 10 秒内限时读完并校验长度（超时返回 408），长度超限时不读取并清零 `_remaining`，避免 http rock 响应后无超时排空请求体（实测 limits/manage/management/workbench/online/duplex/encrypted/sdk-call 套件通过）。**残余**：http 1.9.1 未使用 `max_header_size`，快速发送的超大请求头仍可在 20 秒内累积内存，需上游/代理限制（Nginx 默认头限制）或替换 http 层。
- **R3-SC-11 [Should·仍待办] 登录握手限流**（R2-SC-16）：仅 48 并发信号量+每钥 131072 计数。
- **R3-SC-12 [Should·仍待办] 测试缺口**（R2-SC-20）：时区/offset 自指、uploads 8MiB/256KiB/512KiB/transfer 边界、队列未投递 reply/TTL/未知 64hex、跨端 fixture、固定 sleep 用例；本轮未补。
- **R3-SC-13 [Nice·仍待办] app 级唤醒惊群**（R2-SC-24）。
- 注：`data.clear` 因 SQL 预处理在 DDL 后 `statement has expired`，改为在 data.clear 内 `fiber.set_slice({warn=8,err=8})` + 逐条删除循环；150,000 条记录经 apps.handle delete 清零（<4s 断言），仍单事务回滚。

### 模板与工作台

- **R3-T-1 [Must][已验证] 终端自助解绑 1000+ 会话失败**（R2-T-14）：`auth.unbind` 在失效前统计该卡在线会话（含本次），超过 **500** 返回 409「当前在线会话过多，请由管理员后台解绑」，不扣解绑次数、不结束会话；管理员后台解绑不受 500 限制；workbench/limits/activity 回归通过，文档已同步。
- **R3-T-2 [Should][已验证] 批量失效 4×9999 会话 422**（R2-T-15）：涉及失效的卡密动作（ban/revoke/freeze/unbind、adjust 非 keep 或改 max_devices/max_sessions/unbinds 的 edit_license）变更前汇总所选卡密在线会话数，超过 **20000** 整笔 409「所选卡密的在线会话数过多，请分批操作或先结束会话」，不写入/不封禁/不记审计；保留 2×9999 成功、拒绝 4×9999（实测 1×9999 ban≈1.3–1.7s、2×9999≈2.4s、4×9999≈3.2s 回滚）。
- **R3-T-3 [Should][已验证] devices 空结果扫描全部卡密**（R2-T-16）：无 `license` 过滤时单次最多扫描 2000 张卡密，仍有后续卡密时即使本页无设备也返回非空 `after` 游标（格式不变），客户端继续翻页；单卡筛选不设卡扫描上限，仅按设备预算分页；测试覆盖。
- **R3-T-4 [Should·仍待办] 稳态 verify 放大**（R2-T-17）：需 apps.next_event/核心配合减少 challenge 后重复 push/confirm 事务；本轮未做，无新 CPU 数据。
- **R3-T-5 [Should][已验证] 设置页默认值显示**（R2-T-18）：新增只读 manage 动作 `policy_defaults` 返回 `config/settings.lua` 的 `{verify_interval, session_timeout}`（每请求重新 require，热重载后显示新值）；Settings.json 在「登录与会话」前加 description 块展示默认值，两个字段 help「留空时使用项目默认值」，不修改 app.settings 动态默认语义；workbench 断言默认 10/30；客户端无需改动。
- **R3-T-6 [Should·仍待办] 删除 5 万卡约 1s TX 阻塞**（R2-T-19）：属核心 store.delete/data.clear 范围，未改。

### 桌面端（网络/界面）

- **R3-UI-1 [Should][已验证] readonly number 字段按数字保存**：对话框/内联初值改数字类型并加单测。
- **R3-UI-2 [Should][已验证] 绑定子路径/$local 语义收紧**：studio `resolve_binding` 与 catalog `check_binding` 双侧收紧：`$form/$filter` 单段、`$cursor/$selected` 拒绝子路径、`$local` 仅十进制组件路径直接查 local_search、未知源/空段报错；`binding_paths_are_tightened`/`binding_grammar_matches_resolver` 测试覆盖；65 个现有模板绑定表达式全部通过；服务端 check_binding 已同步（见 R3-SC-5）。
- **R3-UI-3 [Should][已验证] explorer 只能作为页面唯一顶层组件**：客户端 catalog 规则（顶层 blocks 仅一个 explorer，不得嵌套/带额外字段）；`Resources.json`/`Maintenance.json` 正常；服务端已同步（R3-SC-6）。
- **R3-UI-4 [Should][已验证] reload_scope 在 scope_busy 时错过刚保存版本**：新增 `Studio.reload_again`，当前范围加载完成后补做一次，bind 清零。
- **R3-UI-5 [Should][已验证] 分批导入确认提示**：>1 批时追加「（分批提交，跨批重复项以实际提交为准）」，避免确认框 count/skipped 与实际偏差误导；`batch_confirm_text` 单测。
- **R3-UI-6 [Nice][已验证] catalog 残余宽松点**（R2-CN-9）：块级 only_keys 对齐服务端 16 类块；可选文本字段类型/非空校验；页面 label/group 120 字符；login 品牌按字节 ≤96、仅拒绝 ASCII 控制/纯 ASCII 空白（不再误拒 NBSP/U+3000/C1），`workspace.rs` 复用同一 `valid_brand`；测试覆盖。
- **R3-UI-7 [Nice][已验证] 隐藏联调新增对话框 401 步骤**：`probe_trigger_command` 打开对话框 → `probe_revoke` → `probe_submit_dialog` → 断言对话框关闭、进入重新验证、重验后回 licenses 且表格存在；编译/单测通过（隐藏运行见下）。
- **R3-CN-1 [Should·待办] 文件夹导入整组原子提交**（R2-CN-4 部分沿用）：已入口后置缓解；服务端暂存原子发布未做。
- **R3-CN-2 [Should·部分] Alert 按钮自动化**（R2-CN-6）：对话框取消/无草稿关闭、401 重验步骤已加入隐藏联调；原生 AlertDialog 的确认/取消点击（confirm 取消后 busy 复位、有草稿切服务器、关闭窗口丢弃确认）仍仅手动/单测。
- **验证**：`cargo.exe test --release --locked` 59 passed/2 ignored；clippy（含 recipes）通过；fmt 通过；build 通过；配方 3 项通过；`python3 script/check-ai docs` PASS。

### Lua/C SDK

- **R3-SDK-1 [Should][已验证] Lua logout 语义与 C 统一**（R2-SDK-18）：有会话正常退出 `true,nil,200`；本地租约过期 `nil,"请重新登录"`（on_stop「会话已到期」，C 为 `TRAA_SESSION/-4`）；无会话时从未登录或上次正常结束返回 true，上次异常结束返回 `nil,<上次停止原因>` 并保持到再次 login（与 C `had_session`+`stop_code` 一致）；`last_stop` 实现，假服务端探针验证。
- **R3-SDK-2 [Nice][已验证] openssl.lua 注释准确性**：改为「密钥对象只由 FFI 指针持有；X25519 共享密钥、HPKE 派生帧密钥、AEAD 明文与签名字节作为 Lua 字符串留在 Lua 堆，无法清零，随 GC 回收」；文档同步不再声称密钥不经 Lua 环境。
- **R3-SDK-3 [Nice·部分] events 背压**：`events:put` 改为有界等待 `min(5s, 租约剩余)`，超时 `stop("回调积压")`，不再无限阻塞读循环；有待应答请求时其 5s 超时仍可能先触发，彻底方案（读/应答队列分离）列待办；CD 探针验证有界停止。
- **R3-SDK-4 [Nice·仍待办] C 接收线程写回执时前台 logout 竞态**：服务端先关闭时回执写失败可能以 NETWORK 抢先停止会话，使 logout 返回 -2；真实新会话登录瞬间无排队需回执调用，不触发；列待办。
- **R3-SDK-5 [Must][已验证] C11 并发/协议套件进入 CI**（R2-OPS-1）：见脚本/CI 节。
- **R3-SDK-6 [Must][已验证] json-c 0.18 严格模式误拒多字节 UTF-8**：CI 的 `protocol` 测试收到带中文错误原因的 `closed` 终态帧时返回 `TRAA_VERIFY(-3)` 而非 403（本地 json-c 0.19 正常，Ubuntu 26.04 容器 json-c 0.18/OpenSSL 3.5.5 复现；根因是 json-c 0.18 的 `JSON_TOKENER_STRICT` 拒绝合法多字节 UTF-8）。修：`traa_detail_parse_object` 仅对纯 ASCII 输入启用 STRICT，非 ASCII 输入用 `VALIDATE_UTF8` + 尾随内容/非有限数字校验兜底；在 json-c 0.18 容器中 protocol 连续 10 次通过；另将协议测试的 `closed_test` 断言改为等待 on_stop 回调完成（原子 stops/stop_reason）并优雅半关闭连接。

### 脚本、发布、CI、文档

- **R3-OPS-1 [Must][已验证] C11 并发/协议套件进入 CI**（R2-OPS-1）：sdk 新增 `sdk/c/tests/protocol.c`（进程内假协议服务端：Ed25519 offer、HPKE、ChaCha20-Poly1305 帧、json-c、TCP、pthread，驱动真实 `traa_client`；覆盖登录/验签、verify→confirm 续期、8 线程×16 并发业务、notify+call 回执、403 业务拒绝、closed 终态帧、重登、logout/unbind/on_stop），并在 `sdk/c/CMakeLists.txt` 注册 CTest `protocol`；现有 sdk-c CI job 的 `ctest --test-dir build/sdk-c --output-on-failure` 自动运行 `lifecycle`+`protocol`（宿主库依赖，不需容器 tarantool；绕开 22.04 镜像 curl 7.81/OpenSSL 3.0 问题）。本地 WSL ctest 2/2 通过；`sdk-parallel`/`live.sh sdk-c` 仍需真实服务端镜像，保留为手动联调并在 DEVELOPING 注明。CI 实际运行待推送确认。
- **R3-OPS-2 [Should][已验证] docs/LUA-SDK.md 第 3 轮同步**：第三返回值 status（成功 200/业务 4xx5xx/本地 nil/畸形 200）、logout 语义、closed 帧触发码与停止原因、完整 on_stop 原因清单、login 验签/HTTP 升级/连接错误分类、challenge 1–64 hex、params 必须 JSON 对象/回调结果具名表、挂起/后续 call 返回停止原因、先校验参数再查授权、数组 params 拒绝、密钥在 Lua 堆无法清零说明。
- **R3-OPS-3 [Should][已验证] API/NATIVE/README/CHANGELOG/DEVELOPING 第 3 轮同步**：有限 UTF-8 JSON 输入/结果与 ctx.data/live 值校验、错误剥离内部路径行号保留诊断/日志、模式限制（256 字节/≤6 无界重复/≤8 可选分支/plain find 不限/仍可能慢回溯）、管理令牌恒时比较与同 peer 60s >10 次失败 429（UNIX 不受限）、X-Real-IP 采信规则、explorer 唯一顶层、页面 label/group 120、绑定收紧（$form/$filter 单级、$selected/$cursor 不接子路径、$local 组件路径、$row/$result/$context 多级、未知根拒绝）、自助解绑 500 上限、批量失效 20000、devices 2000 卡扫描游标、policy_defaults 与设置页默认说明、分批确认提示、C11 CTest protocol、Lua SDK 返回值/停止语义、CHANGELOG 未发布段。
- 验证：`typos` 通过；`python3 script/check-ai docs` PASS（6 单测）；ShellCheck 0.10.0 0 发现；actionlint 1.7.7 0 发现；zizmor 1.33.1 无发现；链接检查 17 md 无问题；本地 CTest `lifecycle`+`protocol` 2/2 通过。

### 第 3 轮验证记录（主代理收尾）

- 桌面端（Windows Rust 1.100.1）：`cargo fmt --all -- --check` 0 差异；`cargo clippy --locked --all-targets --all-features -- --deny warnings` 通过；`cargo clippy -p traaauth-recipes ...` 通过；`cargo test --release --locked` **59 passed / 0 failed / 2 ignored**；配方 3 项通过；release 构建通过；`cargo-audit` exit 0；`cargo-deny` advisories/bans/licenses/sources ok。
- 服务端：`TRAAUTH_TEST_IMAGE=traaauth:audit-after2 bash server/tests/live.sh data activity diagnostics hpke sandbox limits sdk-call workbench maintenance manage management projects online duplex encrypted sdk-timing` 全部通过（`server_rc=0`）；`live.sh deployment` 通过（安装/发卡/备份/恢复一致/重启/独立目录恢复，`deploy_rc=0`）。
- C11 SDK：`cmake -S sdk/c -B .changes/sdk-c-build && cmake --build ... && ctest --output-on-failure` → **2/2 passed**（lifecycle、protocol 0.86s）；protocol 覆盖假协议服务端 + 真实客户端（8 线程×16 并发、verify/confirm 续期、notify/call 回执、403、closed、重登、logout/unbind/on_stop）。
- 文档与 Lua：`python3 script/check-ai docs` PASS；`luacheck server sdk/lua` 0 warnings/0 errors；`stylua 2.7.0 --check server sdk/lua` 0 差异；`bash -n` 全脚本通过；typos/actionlint/zizmor/链接检查/ShellCheck 由 ops-docs 实测通过。
- 隐藏窗口联调（`TRAAUTH_TEST_HIDDEN=1 TRAAUTH_TEST_IMAGE=traaauth:audit-after2 bash client/tests/live.sh`）：`live::windows` 1 passed、`live::workbench` 1 passed（含新增「对话框内 401 → 重新验证 → 回原页并重载卡密列表」步骤与既有全流程），`client_live_rc=0`。
- HTTP 限时读取改动（R3-SC-10，提交 `1c27b9e` 之后本地）：`live.sh limits manage management workbench online duplex encrypted sdk-call` 通过（`http_tests_rc=0`），待随下一次推送由 CI 复验。
- 提交 `ee22156`（HTTP 限时读取 + 审计记录）的 run `52282002393`：服务端测试（含部署/打包）、C11 SDK（lifecycle+protocol）、cargo audit/deny/shear、三平台中的 ubuntu/windows 桌面端、Lua lint、typos、配方脚本全部 success；`macos-latest` 的 runner 再次被基础设施取消（无步骤日志），`gh run rerun --failed`（attempt 2）当时仍在队列；上一提交 `1c27b9e` 的 run `52280725744` 已在 macOS 上全绿，两者代码差异仅 server/src/core/http.lua 与 docs/AUDIT.md。
- GitHub Actions CI：run `52266719653`（`39a2b6c`）C11 `protocol` 在 closed 帧断言失败（测试时序竞态，`ad9ffba` 等待 on_stop 完成 + 原子 stops；`89b7441` clang-format；`46a741d` 诊断与优雅半关闭）；run `52268390372` 暴露真实 SDK 缺陷：json-c 0.18 的 `JSON_TOKENER_STRICT` 误拒合法多字节 UTF-8（中文 `closed.error` 导致 `traa_call` 返回 -3），`1c27b9e` 仅对纯 ASCII 输入启用 STRICT 后修复（本地 json-c 0.18/OpenSSL 3.5.5 的 Ubuntu 26.04 容器内 protocol 连续 10 次通过）；**run `52280725744`（`1c27b9e`）全部任务 success**（含 sdk-c 的 lifecycle+protocol、服务端测试与部署/打包、三平台桌面端、audit/deny/shear、Lua lint、typos、配方脚本）。
- 未验证：PR 专用 `platform-smoke`（push 时 skipped）、真实 systemd/Certbot/Nginx、真实 GUI/读屏、Alert 按钮确认子步骤、2 MiB 分批导入大数据量端到端、HTTP 头总大小的上游限制。

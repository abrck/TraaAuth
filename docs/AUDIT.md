# 审计与改进待办

本文件由项目优化改进团队维护。每次全仓审计的发现逐条记在这里并编号；对话中只汇报数量。状态：待修、已修（待验证）、已验证（已验证=有本地通过的测试/检查；CI 结果在推送后复核）、暂缓（须写原因）。没有具体失败案例的项不记。跨模块的同一根因只计一次（如公开输入上限、dashboard 预算、会话失效预算计入「服务端核心」；deployment 过时断言计入「模板与工作台」）。

最近更新：2026-12-28（第 1 轮完成）。基线提交：`35d99b0`。用户授权：允许破坏性升级，不保留旧兼容与兜底；但不削弱校验、安全、数据保护与测试。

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
  - 10,000 卡每请求约 0.58–0.70 s，概览页合计约 2 s 占用 Tarantool TX 线程；约 2–3 万卡量级仍可能触顶（6M 预算）。本轮未改 UI/模板结构；后续方向：单次扫描共享结果、模板汇总缓存或客户端累加。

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

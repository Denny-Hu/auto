# DSH × KiCad 渐进生成与自动刷新

- 日期：2026-12-27
- 实现分支：`main`
- 关联插件：`dsh-autoeda/`（`@auto/dsh-autoeda`，仍是 5 个 DSH 工具）
- 入口工具：`kicad_generate_schematic`
- 关联示例：`dsh-autoeda/examples/8051_min_system.json`

## 1. 结论

插件新增了**渐进生成（progressive generation）+ KiCad 自动刷新**层。启用方式是在现有的
`kicad_generate_schematic` 工具调用中传入 `progressive: true`；无需安装第 6 个工具。

```text
设计 JSON
  → generate_schematic 分阶段构造
  → 每阶段原子发布一个完整、可重新解析的 .kicad_sch 快照
  → 通过 Windows 窗口消息让正在运行的 eeschema 重新加载该快照
  → sidecar 实时输出 NDJSON 阶段事件
  → 最后一个快照完成后，由 kicad-cli 执行一次 ERC
  → DSH 工具返回最终结果、stage_log、refresh_summary 与 progress_log
```

这仍**不是**“导线一根根实时画出来”的动画。每个阶段先把一个完整合法的 `.kicad_sch` 写到磁盘，
再让 KiCad 的“文件 → 放弃变更（Revert）”重新载入整张图。因此 KiCad 窗口里能看到的是 4 次**整图快照
切换**，而不是对 GUI 发送“放置一个符号 / 画一条线 / 加一个标签”的逐图元命令。

## 2. 四个渐进阶段

`python/autoeda/design.py::generate_schematic()` 在渐进模式下依次发布 4 个快照：

| 序号 | 阶段名 | 已写入的内容 |
| --- | --- | --- |
| 1 | `design_loaded` | 空图纸、纸张尺寸、标题栏与最小 `.kicad_pro` |
| 2 | `symbols_placed` | 全部普通器件已按网格/给定坐标放置，尚未连线 |
| 3 | `nets_connected` | 网络标签、电源符号、短导线与普通网络连接已生成 |
| 4 | `power_flags_added` | 每个电源轨的 `PWR_FLAG` 及其电源符号已补齐，得到最终完整原理图 |

每个阶段的固定顺序是：

1. `Schematic.save()` 用临时文件 + `os.replace()` 原子替换 `.kicad_sch`。
2. 必要时创建最小 `.kicad_pro`。
3. 用 `Schematic(saved_path)` 从磁盘重新解析该文件，确认快照符合 KiCad 格式后再发布事件。
4. 调用刷新回调（若启用）让 KiCad 重新加载。
5. 输出并落盘一条 `stage` 事件。
6. 按 `stage_delay_ms` 停顿，给观察者看清当前快照的时间。

经典模式（`progressive` 省略或为 `false`）保持原行为：内存中完成全部构造后只写一次最终文件，
不启动、不刷新 KiCad GUI，返回结构也保持兼容。

## 3. DSH 工具接口

`kicad_generate_schematic` 新增 4 个可选参数：

| 参数 | 类型 / 默认值 | 说明 |
| --- | --- | --- |
| `progressive` | boolean，`false` | `true` 启用四阶段快照、NDJSON 事件和自动刷新；`false` 走经典单次生成 |
| `stage_delay_ms` | integer，`1000` | 渐进模式下每个快照发布后的停顿，CLI 限制 `0..10000` ms；为 0 时切换很快，可能看不清 |
| `refresh_kicad` | boolean，`true` | 渐进模式下每阶段是否驱动已打开目标文件的 `eeschema` 重新加载 |
| `open_kicad` | boolean，`true` | `refresh_kicad:true` 且没有匹配窗口时，是否用第一阶段快照启动 `eeschema.exe` |

渐进调用仍由 `ctx.tools` 中的 `kicad_generate_schematic.execute()` 处理：

- `progressive !== true`：调用旧的 `runSidecar('generate', ...)`，stdout 为单个 JSON 响应。
- `progressive === true`：调用 `runSidecarEvents('generate_progressive', ...)`，增量解析 stdout 的
  NDJSON，收集所有非终止事件到 `stage_log`，以 `event:"completed"` 行的 `result` 作为最终结果。

返回对象在经典 `generate` 字段之外增加：

- `stages`：4 个阶段事件对象（来自 Python 结果）。
- `stage_log`：Node 侧收集到的 `phase` / `stage` 事件时间线（插件层附加）。
- `refresh_summary`：刷新次数、最终状态和逐阶段刷新时间线。
- `progress_log`：与原理图同目录的 `*.progress.jsonl` 相对路径。
- `stage_delay_ms`、`elapsed_ms`。

## 4. CLI NDJSON 协议与进度日志

原有 `doctor`、`search_symbols`、`generate`、`validate`、`export` 仍保持“stdin 一个 JSON、stdout
一个 JSON”。新增的 `generate_progressive` 是唯一的流式 action：

```jsonc
// 1) 开始
{"ok":true,"event":"phase","phase":"generation_started","schematic":"autoeda-out/8051_min_system.kicad_sch","stage_delay_ms":2500,"refresh_kicad":true,"open_kicad":true}
// 2) 每个阶段一行（共 4 行）
{"ok":true,"event":"stage","stage":{"event":"stage","name":"design_loaded","index":1,"total":4,"schematic":"autoeda-out/8051_min_system.kicad_sch","file_size":768,"counts":{"symbols":0,"power_symbols":0,"wires":0,"labels":0},"refresh":{"status":"refreshed","refreshed":true,"window":{"pid":1564,"hwnd":1643982}}}}
// 3) 最后一个快照之后执行一次 ERC
{"ok":true,"event":"phase","phase":"erc_started"}
{"ok":true,"event":"phase","phase":"erc_completed","passed":true,"counts":{"error":0,"warning":0,"exclusion":0,"total":0}}
// 4) 终止事件
{"ok":true,"event":"completed","result":{"schematic":"autoeda-out/8051_min_system.kicad_sch","stages":["…"],"refresh_summary":{"refreshed_count":4},"progress_log":"autoeda-out/8051_min_system.progress.jsonl"}}
```

错误也写成一行自描述的 NDJSON，并以非零退出码结束：

```json
{"ok":false,"event":"error","error":{"type":"design_error","message":"…"}}
```

只要目标路径已经解析成功，与 stdout 相同的完整事件流也会逐行刷新到
`<输出文件名去扩展名>.progress.jsonl`（UTF-8、LF），例如
`autoeda-out/8051_min_system.progress.jsonl`。即使在 ERC 或后续步骤失败，已经发布的前缀事件仍保留。

`phase` 事件包括：`generation_started`、`erc_started`、`erc_completed` / `erc_skipped` /
`verification_disabled`；最后是 `completed` 或 `error`。

## 5. KiCad 自动刷新机制

KiCad 不会监听外部 `.kicad_sch` 文件变化，其 IPC API 也没有“重新加载原理图”的直接调用。当前实现位于
`python/autoeda/kicad_gui.py`，仅在 Windows 上启用，流程如下：

1. 用 `EnumWindows` + 进程可执行文件/命令行信息找出 `eeschema.exe` 的顶层窗口。
2. 只有命令行中包含与目标文件**规范化后的完整路径完全相等**的窗口才算匹配。
3. 若恰好一个匹配窗口：读取窗口标题、检查模态框，通过 Win32 菜单 API 按本地化标签找到
   “File → Revert / 放弃变更”，投递 `WM_COMMAND`。
4. 等待 Revert 的 `#32770` 确认对话框，确认文本包含目标文件名。
5. 按按钮文字（如 `是 (&Y)`、`&Yes`）选择肯定按钮并点击；等待对话框关闭、编辑窗口重新启用。
6. 返回结构化刷新结果，并继续下一阶段。

本机 KiCad 10.0.5、中文界面上的实测标识：

- Revert 菜单：ID `20237`，标签 `放弃变更`，按 **label** 匹配。
- Revert 确认框：按钮 ID `5100`，文字 `是 (&Y)`，按 **label** 匹配。

### 5.1 返回状态

| `refresh.status` | 含义 | 是否继续生成 |
| --- | --- | --- |
| `refreshed` | 目标 KiCad 窗口已从磁盘重新载入当前完整快照 | 是 |
| `opened` | 没有匹配窗口，已启动 `eeschema.exe` 打开当前完整快照（首次 `open_kicad`） | 是 |
| `not_running` | 没有匹配窗口且 `open_kicad:false` / 未请求启动 | 是 |
| `skipped_dirty` | 窗口标题以 `*` 开头，用户有未保存编辑，拒绝 Revert | 是 |
| `blocked_modal` | 进程已有模态框（`#32770`），拒绝注入 Revert | 是 |
| `unsupported_platform` | 非 Windows 或没有可用 GUI backend | 是 |
| `ambiguous` | 多个窗口都声称打开了同一个目标文件，不猜测 | 是 |
| `open_failed` | 找不到 `eeschema.exe` 或启动失败 | 是 |
| `open_timeout` | 已尝试启动，但等待窗口出现超时 | 是 |
| `failed` | 目标不存在、窗口枚举/对话框/点击等其他失败 | 是 |
| `disabled` | `refresh_kicad:false`，只写快照与进度事件 | 是 |

刷新失败**不会删除已经原子发布的 `.kicad_sch`**，也不会中断后续阶段。最终交互查看是否成功要看
`refresh_summary`（`refreshed_count`、`failed_count`、`timeline`）或各 stage 的 `refresh.status`；
最终电气正确性仍由最后一个快照上的 `kicad-cli` ERC 决定。

### 5.2 安全策略

- 只按**精确完整路径**匹配窗口；不会按当前前台窗口或标题相似度乱选。
- 多个匹配窗口返回 `ambiguous`，不操作任何一个。
- 窗口标题显示未保存修改（`*`）时返回 `skipped_dirty`，保护用户手工编辑。
- 已存在模态对话框时返回 `blocked_modal`。
- 菜单与确认按钮都以**文字标签**识别；仅数字 ID 碰巧相同但标签不认识时不会点击，返回 `failed`。
- 确认框文字必须包含目标 `.kicad_sch` 文件名，否则关闭对话框并返回失败。
- 环境变量只作为显式覆盖：`AUTOEDA_EESCHEMA`、`AUTOEDA_KICAD_REVERT_MENU_ID`、
  `AUTOEDA_KICAD_REVERT_YES_ID`。

`open_kicad:true` 时，如果目标文件尚未在 KiCad 中打开，阶段 1 返回 `opened`（`refreshed:false`、
`loaded:true`），阶段 2–4 返回 `refreshed`；若一开始已经有匹配窗口，则四阶段都返回 `refreshed`。

## 6. 本机 8051 最小系统真实演示

2026-12-27 在本机 Windows 11、KiCad 10.0.5、DSH 0.4.0-rc.1 环境执行：

- 输入：`dsh-autoeda/examples/8051_min_system.json`
- 输出：`autoeda-out/8051_min_system.kicad_sch`
- `stage_delay_ms`：`2500`
- `refresh_kicad` / `open_kicad`：`true` / `true`
- 已有 KiCad 窗口：`eeschema.exe` PID `1564`，HWND `1643982`，窗口类 `wxWindowNR`
- 窗口标题：`8051_min_system — 原理图编辑器`（无 `*`，无残留模态框）
- 退出码：`0`
- 归档时间流：[`demo-runs/2026-12-27-8051-progressive/README.md`](demo-runs/2026-12-27-8051-progressive/README.md)（本节记录的是 17:30 那次演示；同目录另存了 17:46 那次 `stage_delay_ms=6000` 运行的 `8051_min_system.progress.jsonl` 原文、逐事件时间线与同一 KiCad 窗口的截图）

四阶段事件与磁盘快照：

| 阶段 | 文件大小 | 普通符号 | 电源符号 | 导线 | 标签 | 刷新状态 |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| 1 `design_loaded` | 768 B | 0 | 0 | 0 | 0 | `refreshed` |
| 2 `symbols_placed` | 62,472 B | 15 | 0 | 0 | 0 | `refreshed` |
| 3 `nets_connected` | 110,527 B | 15 | 13 | 91 | 78 | `refreshed` |
| 4 `power_flags_added` | 117,944 B | 15 | 17 | 93 | 78 | `refreshed` |

最终结果：

- 标题：`8051 Minimum System`；图纸：`A3`；MCU：`MCU_Intel:P8051AH`
- 器件：15 个；网络：39 个
- 最终统计：15 个普通符号、17 个电源符号、93 条导线、78 个标签、12 个库符号缓存
- `refresh_summary`：`attempts=4`、`refreshed_count=4`、`failed_count=0`、`status_counts={"refreshed":4}`
- `kicad-cli` ERC：`passed=true`，`error=0`、`warning=0`、`exclusion=0`、`total=0`
- 总耗时：`elapsed_ms=38175.3`（含 4 次 UI 刷新、4 次阶段停顿与最终 ERC）

运行产物均在已被 `.gitignore` 忽略的 `autoeda-out/` 下：

- `8051_min_system.kicad_sch` / `8051_min_system.kicad_pro`
- `8051_min_system.progress.jsonl`：CLI 自动保存的完整 NDJSON 事件流
- `8051_progressive_demo.jsonl`：本次演示捕获的同一 stdout 原始流
- `8051_progressive_demo_result.json`：`event:"completed"` 中的最终结果
- `8051_progressive_demo_manifest.json`：阶段截图与窗口状态清单
- `progressive-stage-1-design_loaded.png`
- `progressive-stage-2-symbols_placed.png`
- `progressive-stage-3-nets_connected.png`
- `progressive-stage-4-power_flags_added.png`
- `8051_min_system_progressive_final.png`
- `progressive-stage-contact-sheet.png`：四阶段 2×2 对照图

其中 `progressive-stage-contact-sheet.png` 是本次真实 `eeschema.exe` 窗口的截图拼版（不是 SVG 预览或
重绘图）：左上为空图纸，右上是已放置但未连线的 15 个器件，左下已出现网络标签/电源符号/导线，右下是
补齐 `PWR_FLAG` 的最终图。它证明窗口经过了 4 次完整快照重载，而不是逐根导线动画。

## 7. 复现方法

### 7.1 直接运行 Python sidecar

在仓库根目录：

```powershell
$env:PYTHONPATH = (Resolve-Path .\dsh-autoeda\python).Path
$env:PYTHONUTF8 = '1'

$design = Get-Content .\dsh-autoeda\examples\8051_min_system.json -Raw -Encoding UTF8 | ConvertFrom-Json
$request = @{
  workdir        = (Get-Location).Path
  design         = $design
  output         = 'autoeda-out/8051_min_system.kicad_sch'
  verify         = $true
  stage_delay_ms = 2500
  refresh_kicad  = $true
  open_kicad     = $true
} | ConvertTo-Json -Depth 20

$request | python -u -m autoeda generate_progressive
```

stdout 会实时出现 1 条 `generation_started`、4 条 `stage`、ERC 阶段事件与 1 条 `completed`；同一份事件流
自动写到 `autoeda-out/8051_min_system.progress.jsonl`。若 KiCad 中尚未打开该路径，且本机装有
`eeschema.exe`，第一阶段会启动它并返回 `opened`；后续阶段开始返回 `refreshed`。

只想生成快照而不碰 GUI 时，把 `refresh_kicad` 设为 `false`。非 Windows 平台也使用该模式观察事件与快照。

### 7.2 经 DSH 的 `kicad_generate_schematic` 工具

工具参数与上面一一对应：

```json
{
  "design": { "title": "…", "components": ["…"], "nets": ["…"] },
  "output": "autoeda-out/8051_min_system.kicad_sch",
  "verify": true,
  "progressive": true,
  "stage_delay_ms": 2500,
  "refresh_kicad": true,
  "open_kicad": true
}
```

返回值的 `stage_log` 是流式事件时间线，`stages` 是 Python 侧的 4 个阶段快照记录。

## 8. 验证与测试

本轮实现后运行：

- `python -m pytest dsh-autoeda/tests/test_autoeda.py -q` → **46 passed**
- `node --test tests/plugin.test.mjs`（在 `dsh-autoeda/` 下）→ **11 passed**
- 真实 KiCad 10.0.5 渐进演示：4 个阶段全部 `refreshed`，最终 ERC `0 error / 0 warning`
- 真实 `KiCadGui().refresh()` 单步复测：`status=refreshed`，按标签识别菜单 `放弃变更`（ID 20237）与
  确认按钮 `是 (&Y)`（ID 5100），不依赖数字 ID 兜底

Python 测试覆盖阶段顺序/统计、每阶段磁盘文件可重新解析、刷新回调失败不阻断生成、渐进参数校验、
NDJSON 与进度日志、ERC 在最终快照之后执行、错误事件、精确命令行路径匹配、全部 GUI 状态以及
“不认识菜单/按钮标签时不点击”的安全断言。Node 测试覆盖 `runSidecarEvents` 的 NDJSON 分片解析、
错误/取消处理、渐进参数 schema、`progressive:true` 经注册工具返回 `stage_log`，以及经典模式返回结构
保持兼容。

## 9. 已知边界

- **不是逐图元/逐导线动画**：只有 4 个粗粒度完整快照与整图重载；没有 `wire_added` 级别事件。
- **自动刷新仅 Windows**：依赖经典 Win32 `eeschema.exe` 顶层菜单与对话框；非 Windows 可设置
  `refresh_kicad:false` 使用渐进快照和事件。
- **要求精确路径匹配**：若 KiCad 是以无法解析路径的启动方式打开同一文件，会返回 `not_running` 并可
  由 `open_kicad:true` 另起一个由插件以绝对路径启动的窗口。
- **保护未保存修改**：KiCad 窗口有 `*` 或模态框时不会强制刷新；需要先保存/放弃手工改动或关闭对话框。
- **刷新失败非致命**：磁盘快照与 ERC 仍继续；应查看 `refresh_summary` 判断 UI 是否真的切换了。
- **界面语言/版本变化**：菜单/按钮标签无法识别时会安全失败；可显式设置 `AUTOEDA_KICAD_REVERT_MENU_ID`
  与 `AUTOEDA_KICAD_REVERT_YES_ID`。
- 仍不做 PCB 布局布线、仿真或元件采购；原理图布局仍是规则化自动摆放。
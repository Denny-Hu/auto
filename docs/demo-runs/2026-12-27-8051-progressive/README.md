# 8051 最小系统渐进生成时间流（2026-12-27）

- 归档日期：2026-12-27
- 示例：`dsh-autoeda/examples/8051_min_system.json`（8051 单片机最小系统）
- 模式：渐进生成 + KiCad 自动刷新（DSH 工具 `kicad_generate_schematic` 传 `progressive: true`；CLI action 为 `generate_progressive`）
- 环境：Windows 11 / KiCad `10.0.5`（`eeschema.exe` 与 `kicad-cli`）/ DSH `0.4.0-rc.1` / Python sidecar `autoeda`
- 目标文件：`autoeda-out/8051_min_system.kicad_sch`（运行时产物，已被 `.gitignore` 忽略；本目录只归档事件流与窗口截图）
- 关联文档：[`progressive-generation-and-auto-refresh.md`](../../progressive-generation-and-auto-refresh.md)、[`schematic-generation-summary.md`](../../schematic-generation-summary.md)

## 1. 这份归档是什么

2026-12-27 在本机用真实 KiCad `10.0.5` 的 `eeschema.exe` 窗口对 8051 最小系统跑了两轮渐进生成演示（17:30 与 17:46）：
sidecar 依次发布 4 个完整、可重新解析的 `.kicad_sch` 快照，每发布一个就用 Win32 消息让已打开的
KiCad 窗口执行“放弃变更（Revert）”从磁盘重载整图；最后一个快照完成后，由 `kicad-cli` 对最终图执行 ERC。

本目录保存这两轮演示留下的**原始事件流**（NDJSON，每行一个事件）和真实窗口截图，便于回放、对比与排错。
它**不是**逐根导线绘制的动画：KiCad 窗口里看到的是 4 次整图快照切换。

## 2. 两次运行与出处

同一天有两份可归档的捕获，均针对同一示例、同一个 `eeschema.exe` 窗口（PID `1564`、HWND `1643982`、窗口类 `wxWindowNR`、标题 `8051_min_system — 原理图编辑器`）：

| 运行 | 本地时间（CST） | 捕获文件（本目录） | `stage_delay_ms` | `elapsed_ms` | 截图 |
| --- | --- | --- | ---: | ---: | --- |
| 17:30 演示 | 17:30:29.055 – 17:31:07.230 | `8051_progressive_demo.stdout.jsonl` | 2500 | 38175.3 | `screenshots/` 全部 6 张图 + `manifest.json` |
| 17:46 演示 | 17:46:13.659 – 17:46:49.789 | `8051_min_system.progress.jsonl` | 6000 | 36130.5 | 未抓截图 |

说明：

- `8051_min_system.progress.jsonl` 是 17:46 那次运行结束后 CLI 自动落盘的进度日志（`<输出名>.progress.jsonl`）。归档副本与本机运行后的 `autoeda-out/8051_min_system.progress.jsonl` **逐字节一致**（17,739 字节，8 行，SHA-256 `56275cd318f339cc9a8df945ba0ead11a98488176fbd34c6eaf329285d3dedfb`）。本文第 4、5 节的时间线来自它。
- `8051_progressive_demo.stdout.jsonl` 是 17:30 那次运行由截图脚本 `autoeda-out/capture_progressive_demo.py` 捕获的 stdout 原始流（17,735 字节，8 行，SHA-256 `fba776bc1ef32ca6a1fea96fecbfc2d75d90eb4ea200c476e44f5be12c9dbbbc`），与 `screenshots/manifest.json` 一一对应。本文第 6 节是它的时间线。
- 因此：**两份时间流原文按运行分别保存，截图只对应 17:30 那次**。两次的四阶段文件大小、图元计数与最终 ERC 结果完全一致，差别在于停顿参数、各阶段实际间隔与 ERC 耗时。
- `screenshots/manifest.json` 里的 `path` 字段保留了运行时的相对路径 `autoeda-out/…`；归档后文件位于 `screenshots/` 下，文件名不变，内容与 `autoeda-out/` 中的原件逐字节一致。

## 3. 文件清单

```text
docs/demo-runs/2026-12-27-8051-progressive/
├── README.md                                    # 本文件
├── 8051_min_system.progress.jsonl               # 17:46 运行：CLI 落盘的 NDJSON 进度日志（17,739 B）
├── 8051_progressive_demo.stdout.jsonl           # 17:30 运行：stdout 原始流（17,735 B）
└── screenshots/                                 # 17:30 运行期间抓取的真实 eeschema 窗口截图
    ├── manifest.json                            # kicad_pid/kicad_hwnd、每阶段 counts/rect、窗口状态
    ├── progressive-stage-1-design_loaded.png    # 63,206 B，1483×912：空图纸
    ├── progressive-stage-2-symbols_placed.png   # 76,116 B：15 个器件已放置、尚未连线
    ├── progressive-stage-3-nets_connected.png   # 82,838 B：网络标签、电源符号与导线出现
    ├── progressive-stage-4-power_flags_added.png # 83,225 B：补齐 PWR_FLAG 的完整图
    ├── 8051_min_system_progressive_final.png    # 83,265 B：最终窗口
    └── progressive-stage-contact-sheet.png      # 254,449 B：四阶段 2×2 对照拼版
```

## 4. NDJSON 格式说明

- 每份文件 8 行，每行一个 UTF-8 JSON 对象，LF 换行、无 BOM；`ok` 均为 `true`。
- 行序固定：`phase: generation_started` → 4 条 `stage` → `phase: erc_started` → `phase: erc_completed` → `completed`。
- `phase` 行的 `timestamp`（只有 `generation_started`、`erc_started`、`erc_completed` 带）是 **epoch 秒**浮点数（UTC 基准）。
- `stage` 行的阶段时刻在 `stage.timestamp`（ISO-8601 UTC 字符串，如 `2026-12-27T09:46:14.134Z`），本次刷新的时刻在 `stage.refresh.timestamp`。
- `stage.elapsed_ms` 是从调用开始到该阶段完成的累计毫秒；`stage.refresh.elapsed_ms` 是这一次整图重载本身的毫秒数。
- `completed` 行没有独立时间戳，只有 `result.elapsed_ms`（整次调用的累计耗时）。
- 本文所有本地时间均为 CST（UTC+8），换算关系为 UTC = CST − 8 小时。
- `stage.counts` 是对当时已落盘的 `.kicad_sch` 重新解析得到的图元统计：`symbols`（普通符号）、`power_symbols`（电源符号）、`wires`、`junctions`、`no_connects`、`labels`、`sheets`、`lib_symbols`（库符号缓存）。
- `stage.refresh` 是这次整图重载的结构化结果；`stage.power_nets` 是该阶段快照里已出现的电源网络名。

## 5. 17:46 运行时间线（`8051_min_system.progress.jsonl`）

调用参数（取自第 1 行）：`schematic=autoeda-out/8051_min_system.kicad_sch`、`stage_delay_ms=6000`、`refresh_kicad=true`、`open_kicad=true`；随后执行 ERC（第 6、7 行）。

| 行 | 事件 | CST | UTC | 距上一条 | 累计 `elapsed_ms` | 快照大小 | 刷新耗时 | `refresh.status` |
| ---: | --- | --- | --- | ---: | ---: | ---: | ---: | --- |
| 1 | `phase: generation_started` | 17:46:13.659 | 09:46:13.659Z | — | 0 | — | — | — |
| 2 | `stage 1: design_loaded` | 17:46:14.134 | 09:46:14.134Z | +0.475 s | 424.5 | 768 B | 404.9 ms | `refreshed` |
| 3 | `stage 2: symbols_placed` | 17:46:26.460 | 09:46:26.460Z | +12.326 s | 12750.3 | 62,472 B | 461.6 ms | `refreshed` |
| 4 | `stage 3: nets_connected` | 17:46:34.729 | 09:46:34.729Z | +8.269 s | 21020.1 | 110,527 B | 410.7 ms | `refreshed` |
| 5 | `stage 4: power_flags_added` | 17:46:41.316 | 09:46:41.316Z | +6.587 s | 27607.0 | 117,944 B | 411.3 ms | `refreshed` |
| 6 | `phase: erc_started` | 17:46:47.669 | 09:46:47.669Z | +6.353 s | — | — | — | — |
| 7 | `phase: erc_completed` | 17:46:49.786 | 09:46:49.786Z | +2.117 s | — | — | — | — |
| 8 | `completed` | 17:46:49.789（推算） | 09:46:49.789Z（推算） | +0.003 s | 36130.5 | — | — | — |

第 8 行本身不带时间戳：17:46:49.789 是用开始时刻 `17:46:13.659` 加 `elapsed_ms=36130.5` 推算的，与 `erc_completed` 相差约 3 ms。开始与 ERC 阶段三条 `phase` 行的原始 epoch 值依次为 `1798364773.6593623`、`1798364807.669357`、`1798364809.7863886`。

### 5.1 四个阶段的快照内容

| 阶段 | `symbols` | `power_symbols` | `wires` | `labels` | `lib_symbols` | `power_nets` |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| 1 `design_loaded` | 0 | 0 | 0 | 0 | 0 | `[]` |
| 2 `symbols_placed` | 15 | 0 | 0 | 0 | 9 | `[]` |
| 3 `nets_connected` | 15 | 13 | 91 | 78 | 11 | `["+5V", "GND"]` |
| 4 `power_flags_added` | 15 | 17 | 93 | 78 | 12 | `["+5V", "GND", "PWR_FLAG"]` |

四个阶段的 `junctions`、`no_connects`、`sheets` 均为 0。最终快照即阶段 4：15 个普通符号、17 个电源符号、93 条导线、78 个标签、12 个库符号缓存。

### 5.2 阶段间隔怎么读

每阶段真正“构造 + 让 KiCad 重载”只占约 0.4–0.46 s（`refresh.elapsed_ms` 依次为 404.9 / 461.6 / 410.7 / 411.3 ms）；相邻阶段之间 6–12 s 的间隔主要来自 `stage_delay_ms=6000` 的停顿以及窗口渲染/前台确认等待。最后一个快照完成后同样先停顿再跑 ERC：阶段 4 完成于 27.607 s，`erc_started` 落在 34.010 s，相差 6.353 s；ERC 本身用了 2.117 s（`erc_started` → `erc_completed`）。

### 5.3 每次整图重载（4 次，字段相同、耗时不同）

- `method`: `windows-wm-command-revert`
- `loaded`: `true`；`refreshed`: `true`；`status`: `refreshed`
- `message`: `eeschema reloaded the complete schematic snapshot from disk`
- `window`: `{"pid": 1564, "hwnd": 1643982, "class_name": "wxWindowNR", "title": "8051_min_system — 原理图编辑器"}`
- `menu_item`: `{"id": 20237, "label": "放弃变更", "matched_by": "label"}`
- `dialog_title`: `确认`；`confirm_button`: `{"id": 5100, "text": "是 (&Y)"}`
- `refresh.timestamp` 与 `stage.timestamp` 相同或早 1 ms（例如阶段 2：refresh `09:46:26.459Z`，stage `09:46:26.460Z`）

即：按本地化**标签**找到“文件 → 放弃变更”，再按按钮文字点击确认框里的“是 (&Y)”，让 `eeschema` 从磁盘整图重载，而不是注入图元。

### 5.4 最终结果（第 8 行 `completed` 的 `result`）

- `title`: `8051 Minimum System`；`paper`: `A3`；`kicad_version`: `10.0.5`（位于 `result.erc.kicad_version`）
- `components`: 15 个——`U1` `MCU_Intel:P8051AH`（P8051AH）、`Y1` `Device:Crystal`（12MHz）、`C1`/`C2` `Device:C`（30pF）、`C3` `Device:C_Polarized`（10uF）、`C4` `Device:C`（100nF）、`R1` `Device:R`（10k）、`SW1` `Switch:SW_Push`（RESET）、`J1` `5V_IN`、`J2` `GND_IN`、`J3`–`J6` 四组 8 位排针 `P1`/`P3`/`P2`/`P0`、`J7` `CTRL`
- `nets`: 39 个，电源网络为 `+5V`、`GND`，其余为 `RST`、`XTAL1`、`XTAL2`、`PSEN`、`ALE` 及 `P0_0`–`P0_7`、`P1_0`–`P1_7`、`P2_0`–`P2_7`、`P3_0`–`P3_7`
- `power_flags`: `#FLG1 → +5V`、`#FLG2 → GND`
- `counts`: `{"symbols": 15, "power_symbols": 17, "wires": 93, "junctions": 0, "no_connects": 0, "labels": 78, "sheets": 0, "lib_symbols": 12}`
- `erc`: `passed=true`，`counts={"error": 0, "warning": 0, "exclusion": 0, "total": 0}`，`violations=[]`，`by_type={}`，`truncated=false`
- `refresh_summary`: `requested=true`、`open_if_missing=true`、`attempts=4`、`refreshed_count=4`、`opened_count=0`、`skipped_dirty_count=0`、`failed_count=0`、`status_counts={"refreshed": 4}`、`final_status="refreshed"`，`timeline` 4 条与四个阶段一一对应
- `progress_log`: `autoeda-out/8051_min_system.progress.jsonl`
- `stage_delay_ms`: `6000`；`elapsed_ms`: `36130.5`；该次运行在终端直接调用，退出码 `0`

`opened_count=0` 说明运行开始前 KiCad 已经打开了目标文件，所以阶段 1 也是 `refreshed`（整图重载），而不是 `opened`（新启动窗口）。

## 6. 17:30 运行时间线（`8051_progressive_demo.stdout.jsonl`，截图对应这次）

调用参数：`stage_delay_ms=2500`、`refresh_kicad=true`、`open_kicad=true`、`verify=true`；`elapsed_ms=38175.3`；退出码 `0`（`screenshots/manifest.json` 的 `exit_code`）。

| 行 | 事件 | CST | UTC | 距上一条 | 累计 `elapsed_ms` | 快照大小 | 刷新耗时 |
| ---: | --- | --- | --- | ---: | ---: | ---: | ---: |
| 1 | `phase: generation_started` | 17:30:29.055 | 09:30:29.055Z | — | 0 | — | — |
| 2 | `stage 1: design_loaded` | 17:30:29.526 | 09:30:29.526Z | +0.470 s | 422.1 | 768 B | 405.5 ms |
| 3 | `stage 2: symbols_placed` | 17:30:38.034 | 09:30:38.034Z | +8.508 s | 8930.7 | 62,472 B | 411.7 ms |
| 4 | `stage 3: nets_connected` | 17:30:42.744 | 09:30:42.744Z | +4.710 s | 13641.0 | 110,527 B | 407.1 ms |
| 5 | `stage 4: power_flags_added` | 17:30:45.842 | 09:30:45.842Z | +3.098 s | 16738.4 | 117,944 B | 415.2 ms |
| 6 | `phase: erc_started` | 17:30:48.682 | 09:30:48.682Z | +2.840 s | — | — | — |
| 7 | `phase: erc_completed` | 17:31:07.227 | 09:31:07.227Z | +18.546 s | — | — | — |
| 8 | `completed` | 17:31:07.230（推算） | 09:31:07.230Z（推算） | — | 38175.3 | — | — |

- 四个阶段的 `refresh.status` 都是 `refreshed`；ERC `passed=true`、0 error / 0 warning。四阶段快照大小与计数和 17:46 那次完全相同（见 5.1）。
- 两次的差别：17:30 用 `stage_delay_ms=2500`，阶段间隔约 3–8.5 s，ERC 用了 18.546 s；17:46 用 `stage_delay_ms=6000`，阶段间隔约 6–12 s，ERC 只用 2.117 s。
- 截图与 `manifest.json`：`kicad_pid=1564`、`kicad_hwnd=1643982`、`stage_delay_ms=2500`、`exit_code=0`、`elapsed_ms=39879.1`（截图脚本自身计时，含逐阶段截图、最终窗口截图与拼版）；四个阶段各记录一次 `refresh_status: "refreshed"`，`window_after` 为前台、非最小化、标题无 `*`。
- 本机文件的写入时间：4 张阶段截图分别在 17:30:30、17:30:38、17:30:43、17:30:46 落盘（紧跟在对应 `stage` 事件之后），最终窗口截图 17:31:08，拼版 17:31:09。

截图里能看到的过程：左上为空图纸 → 右上是已放置但未连线的 15 个器件 → 左下出现网络标签、电源符号与导线 → 右下是补齐 `PWR_FLAG` 的最终图。

## 7. 复现

在仓库根目录（需本机装有 KiCad `eeschema.exe` 与 `kicad-cli`，Windows 下才自动刷新窗口）：

```powershell
$env:PYTHONPATH = (Resolve-Path .\dsh-autoeda\python).Path
$env:PYTHONUTF8 = '1'

$design = Get-Content .\dsh-autoeda\examples\8051_min_system.json -Raw -Encoding UTF8 | ConvertFrom-Json
$request = @{
  workdir        = (Get-Location).Path
  design         = $design
  output         = 'autoeda-out/8051_min_system.kicad_sch'
  verify         = $true
  stage_delay_ms = 6000
  refresh_kicad  = $true
  open_kicad     = $true
} | ConvertTo-Json -Depth 20

$request | python -u -m autoeda generate_progressive
```

stdout 会逐行出现与本文第 5 节同构的 NDJSON，并同步写入 `autoeda-out/8051_min_system.progress.jsonl`。17:30 那次的截图由 `autoeda-out/capture_progressive_demo.py`（运行产物目录内的未跟踪辅助脚本，用 Win32 窗口定位 + PIL `ImageGrab`）在该次 stdout 流上逐阶段抓取；它不在仓库内，复现第 5 节的纯时间流不需要它。

经 DSH 调用时参数一一对应（`progressive: true`、`stage_delay_ms: 6000`、`refresh_kicad: true`、`open_kicad: true`），工具返回的 `stage_log` 是同一份事件时间线。更多细节见
[`progressive-generation-and-auto-refresh.md`](../../progressive-generation-and-auto-refresh.md)。

## 8. 边界与说明

- **整图快照，不是逐线动画**：4 次 Revert 整图重载，窗口呈现 4 个阶段的完整快照。
- **自动刷新仅 Windows**：依赖 `EnumWindows`、菜单/对话框 Win32 API；其它平台可用 `refresh_kicad: false` 只观察事件与快照。
- KiCad 打开生成文件时可能显示“由较旧版本的 KiCad 创建”的提示条；窗口标题无 `*`，不影响 Revert 刷新和 `kicad-cli` ERC。
- 本目录不保存 `.kicad_sch`／`.kicad_pro` 成品与导出文件；它们属于被忽略的运行时产物 `autoeda-out/`，可用第 7 节命令重新生成。
- 这些是直接调用插件 sidecar/CLI 的真实 KiCad 实测，未使用真实 LLM 凭据运行“模型自行发起完整工具调用”的会话。

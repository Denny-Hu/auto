# DeepSeek Harness × KiCad 自动原理图生成总结

- 日期：2026-12-27
- 项目目录：`C:\Users\user1\orca\projects\auto`
- 关联示例：`dsh-autoeda/examples/8051_min_system.json`
- 关联文档：[`progressive-generation-and-auto-refresh.md`](progressive-generation-and-auto-refresh.md)（渐进生成与 KiCad 自动刷新的实现、协议与实测）
- 归档时间流：[`demo-runs/2026-12-27-8051-progressive/README.md`](demo-runs/2026-12-27-8051-progressive/README.md)（17:46 与 17:30 两次渐进演示的原始 NDJSON、逐事件时间线与真实窗口截图）
- 关联提交：`6475f19`（DSH × KiCad 集成）、`539faf1`（8051 示例）、`28d7a79`（初版总结）、本轮「渐进生成 + 自动刷新」

## 1. 核心结论

当前插件有两条生成路径，**都不是在 KiCad 图形界面里逐根导线实时绘制**：

**经典批处理模式（默认，`progressive` 省略或 `false`）**

```text
设计 JSON
  → DSH 工具调用 Python sidecar
  → Python 在内存中完成符号检索、布局、连线、标签和 PWR_FLAG
  → 原子写入完整的 .kicad_sch（及最小 .kicad_pro）
  → kicad-cli 执行 ERC
  → kicad-cli 导出 SVG / PDF / 网表 / BOM / ERC 报告
  → 另行启动 eeschema.exe 打开已完成的原理图供查看或手工编辑
```

**渐进生成 + 自动刷新模式（`progressive: true`，CLI 为 `generate_progressive`）**

```text
设计 JSON
  → generate_schematic 分 4 个阶段构造
  → 每阶段原子发布一个完整、可重新解析的 .kicad_sch 快照
  → 通过 Windows 窗口消息让正在运行的 eeschema 执行「放弃变更（Revert）」重新加载整图
  → sidecar 实时输出 NDJSON 阶段事件并写入 *.progress.jsonl
  → 最后一个快照完成后，由 kicad-cli 执行一次 ERC
  → DSH 工具返回最终结果、stages、stage_log、refresh_summary、progress_log
```

因此，KiCad 窗口里看到的是 **4 次整图快照切换**：

1. `design_loaded`：空图纸（纸张、标题栏）
2. `symbols_placed`：15 个器件已摆放、尚未连线
3. `nets_connected`：网络标签、电源符号、短导线出现
4. `power_flags_added`：`PWR_FLAG` 补齐，得到最终完整原理图

插件仍然**不会**向 KiCad GUI 发送“放置一个符号”“画一根导线”“加一个标签”之类的逐图元命令，因此没有导线逐根出现的动画。

## 2. 各组件职责

| 组件 | 路径 | 职责 |
| --- | --- | --- |
| DSH 插件 | `dsh-autoeda/lib/index.js` | 在 Cordis 中注册 5 个 `kicad_*` 工具；经典模式走 `runSidecar`（stdin 1 个 JSON → stdout 1 个 JSON），`progressive:true` 走 `runSidecarEvents` 增量解析 NDJSON 并汇总 `stage_log` |
| CLI / sidecar | `dsh-autoeda/python/autoeda/cli.py` | 分发 `doctor`、`search_symbols`、`generate`、`generate_progressive`、`validate`、`export`；`generate` 写文件后做 ERC；`generate_progressive` 逐阶段发事件、落盘 `.progress.jsonl`，最后对最终快照做一次 ERC |
| 设计引擎 | `dsh-autoeda/python/autoeda/design.py` | 解析设计 JSON，解析并摆放符号，连接引脚与网络，添加电源符号、网络标签和 `PWR_FLAG`；渐进模式在每个阶段结束时发布快照并调用刷新回调 |
| 原理图写出 | `dsh-autoeda/python/autoeda/schematic.py` | 在内存中构造完整 KiCad S-expression 文档；`save()` 先写临时文件，再用 `os.replace()` 原子替换目标文件 |
| KiCad GUI 自动刷新 | `dsh-autoeda/python/autoeda/kicad_gui.py` | 仅 Windows：按规范化完整路径精确匹配 `eeschema.exe` 窗口，检查未保存修改/模态框，按本地化文字标签找到「放弃变更 / Revert」与确认按钮，返回结构化刷新状态；可选启动 `eeschema.exe` |
| KiCad 命令行 | 本机 `kicad-cli` 10.0.5 | 对已写出的快照执行 ERC、网表、SVG/PDF、BOM 等检查或导出 |
| KiCad 图形界面 | 本机 `eeschema.exe` 10.0.5 | 渐进模式下被插件驱动做整图重载以展示各阶段快照；也可另行打开最终文件供查看或手工编辑 |

## 3. 实际调用顺序

### 3.1 经典模式 `generate`

`cli.py::action_generate()` 的关键顺序为：

1. 校验 `design` 请求与工作目录边界。
2. 调用 `generate_schematic(design, target, workdir=workdir)`。
3. 在内存中组装完整原理图，并原子写入 `.kicad_sch`。
4. 如工程文件不存在，则创建一个最小 `.kicad_pro`。
5. 如 `verify` 未关闭且检测到 `kicad-cli`，对已经写出的 `.kicad_sch` 执行 ERC。
6. 返回一次性的 JSON 结果，包含器件、网络、统计和 ERC 摘要。不启动、不刷新 KiCad GUI。

后续导出由独立工具动作 `kicad_export_schematic` / `export` 执行；它同样只是调用 `kicad-cli` 对既有文件进行处理。

### 3.2 渐进模式 `generate_progressive`

`cli.py::action_generate_progressive()` 的关键顺序为：

1. 校验 `design`、`output`、`stage_delay_ms`（0–10000）、`refresh_kicad`、`open_kicad`。
2. 输出 `phase: generation_started` 事件。
3. 设计引擎依次完成 4 个阶段；每个阶段：
   1. `Schematic.save()` 原子替换 `.kicad_sch`；
   2. 必要时创建最小 `.kicad_pro`；
   3. 用 `Schematic(saved_path)` 从磁盘重新解析，确认快照符合 KiCad 格式；
   4. 调用刷新回调（若 `refresh_kicad:true`）让 KiCad 整图重载；
   5. 发出并落盘一条 `stage` 事件（含文件大小、`counts`、`refresh` 结果）；
   6. 按 `stage_delay_ms` 停顿。
4. 最后一个快照完成后发出 `erc_started`，对最终文件执行一次 `kicad-cli` ERC，再发 `erc_completed`。
5. 输出 `completed` 终止事件（含 `stages`、`refresh_summary`、`progress_log`、`elapsed_ms` 等）；出错则输出 `error` 事件并以退出码 1 结束。

## 4. 为什么 KiCad 里看到的不是“逐线生成动画”

1. **每个阶段是完整快照，不是增量绘制。**
   Python 先在内存中构造某一阶段的完整原理图树，`Schematic.save()` 一次性原子替换 `.kicad_sch`。磁盘上只会出现 4 个完整状态，而不是“符号逐个增加、导线逐根延长”的中间状态。

2. **KiCad 没有原生热重载，插件用 Revert 整图重载。**
   外部覆盖 `.kicad_sch` 后 KiCad 不会自动重绘。渐进模式通过 Win32 窗口消息触发 `eeschema.exe` 的「文件 → 放弃变更（Revert）」，让窗口重新读盘并重绘整张图。它驱动的是“重载整图”这一个动作，而不是逐图元编辑命令。

3. **事件流是阶段级的，不是图元级的。**
   sidecar 的 NDJSON 事件只有 `generation_started`、4 条 `stage`、`erc_started` / `erc_completed` 和 `completed` / `error`，没有 `symbol_placed`、`wire_added`、`label_added` 这类逐项事件，因此 DSH 前端也还无法做逐图元回放。

4. **经典模式仍然只写一次最终文件。**
   不传 `progressive:true` 时行为与之前一致：一次写盘、可选 ERC、返回单个 JSON，不接触 GUI。

## 5. 本机 8051 示例的实际验证

示例输入：`dsh-autoeda/examples/8051_min_system.json`

- 标题：`8051 Minimum System`
- 图纸：A3
- MCU：`MCU_Intel:P8051AH`（DIP-40，MCS-51 兼容）
- 器件：15 个
- 网络：39 个
- 核心电路：12 MHz 晶振与 30 pF 负载电容、上电/按键复位、100 nF 去耦、EA 接 +5V、P0/P1/P2/P3 各 8 路 IO 全部引出、PSEN/ALE/GND 控制排针
- 生成统计：15 个普通符号、17 个电源符号、93 条导线、78 个标签、12 个库符号缓存
- ERC：`0 error / 0 warning / 0 exclusion / total 0`

渐进演示（KiCad 10.0.5，`stage_delay_ms=2500`，`refresh_kicad=true`，`open_kicad=true`，退出码 0）：

| 阶段 | 文件大小 | 普通符号 | 电源符号 | 导线 | 标签 | 刷新状态 |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| 1 `design_loaded` | 768 B | 0 | 0 | 0 | 0 | `refreshed` |
| 2 `symbols_placed` | 62,472 B | 15 | 0 | 0 | 0 | `refreshed` |
| 3 `nets_connected` | 110,527 B | 15 | 13 | 91 | 78 | `refreshed` |
| 4 `power_flags_added` | 117,944 B | 15 | 17 | 93 | 78 | `refreshed` |

- `refresh_summary`：`attempts=4`、`refreshed_count=4`、`failed_count=0`、`status_counts={"refreshed": 4}`、`final_status="refreshed"`
- `kicad-cli` ERC：`erc_passed=true`、`error=0`、`warning=0`、`total=0`
- `elapsed_ms=38175.3`（含 4 次 UI 刷新、4 次阶段停顿与最终 ERC）
- `progress_log=autoeda-out/8051_min_system.progress.jsonl`

生成产物（`autoeda-out/` 是运行时产物目录，已被 `.gitignore` 忽略，不作为仓库源码提交）：

- `8051_min_system.kicad_sch` / `8051_min_system.kicad_pro`
- `8051_min_system.generate-result.json`：经典模式生成结果
- `8051_min_system.progress.jsonl`：渐进模式 CLI 自动保存的 NDJSON 事件流
- `8051_progressive_demo.jsonl`：本次演示捕获的 stdout 原始流
- `8051_progressive_demo_result.json`：`completed` 事件的最终结果
- `8051_progressive_demo_manifest.json`：阶段截图与窗口状态清单
- `exports/8051_min_system.svg`、`.pdf`、`.xml`、`.net`、`-bom.csv`、`-erc.json`（经典模式导出）
- `capture_progressive_demo.py`：本次四阶段截图的复现脚本

## 6. KiCad GUI 实际运行记录

本机已实际运行 KiCad 原理图编辑器，并让插件在渐进演示中驱动它 4 次整图重载：

- 进程：`eeschema.exe`
- PID：`1564`
- HWND：`1643982`
- 窗口类：`wxWindowNR`
- 窗口标题：`8051_min_system — 原理图编辑器`（无 `*`，无残留模态框）
- 四阶段窗口截图：
  - `autoeda-out/progressive-stage-1-design_loaded.png`
  - `autoeda-out/progressive-stage-2-symbols_placed.png`
  - `autoeda-out/progressive-stage-3-nets_connected.png`
  - `autoeda-out/progressive-stage-4-power_flags_added.png`
- 最终窗口截图：`autoeda-out/8051_min_system_progressive_final.png`
- 四阶段 2×2 对照拼版：`autoeda-out/progressive-stage-contact-sheet.png`
- 经典模式打开成品时的截图：`autoeda-out/kicad_gui_running.png`

这些是 **KiCad GUI 真实运行窗口截图**，不是 SVG 预览或重绘图。拼版中左上为空图纸、右上是已摆放未连线的 15 个器件、左下已出现网络标签/电源符号/导线、右下是补齐 `PWR_FLAG` 的最终图，证明窗口经过了 4 次完整快照重载；但仍应理解为“整图快照切换”，而不是“逐线实时生成过程”。

已知现象：KiCad 打开生成文件时会在顶部显示“此文件由较旧版本的 KiCad 创建，保存文件时将转换为新版格式”的提示条。它来自生成文件写入的格式版本号；窗口标题无 `*`，不影响 Revert 刷新与 `kicad-cli` ERC。

归档：本节的 17:30 演示（`stage_delay_ms=2500`，`elapsed_ms=38175.3`）与 17:46 另一次演示（`stage_delay_ms=6000`，`elapsed_ms=36130.5`）的原始事件流、逐事件时间线及上述截图已保存到 [`demo-runs/2026-12-27-8051-progressive/`](demo-runs/2026-12-27-8051-progressive/README.md)。

## 7. 复现命令

在当前仓库根目录执行。

### 7.1 经典模式生成（单次写文件）

```powershell
$env:PYTHONPATH = (Resolve-Path .\dsh-autoeda\python).Path
$env:PYTHONUTF8 = '1'

$design = Get-Content .\dsh-autoeda\examples\8051_min_system.json -Raw -Encoding UTF8 | ConvertFrom-Json
$request = @{
  design  = $design
  workdir = (Get-Location).Path
  output  = 'autoeda-out/8051_min_system.kicad_sch'
  verify  = $true
} | ConvertTo-Json -Depth 20
$request | python -m autoeda generate
```

### 7.2 渐进生成 + KiCad 自动刷新

先确保 `autoeda-out/8051_min_system.kicad_sch` 已在 KiCad 中打开（或用 `open_kicad=true` 让插件在阶段 1 启动）：

```powershell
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

stdout 会实时出现 1 条 `generation_started`、4 条 `stage`、ERC 阶段事件和 1 条 `completed`；同一事件流写入 `autoeda-out/8051_min_system.progress.jsonl`。在 DSH 中则是对 `kicad_generate_schematic` 传同样的 `progressive: true` 等参数。

### 7.3 导出审阅文件

```powershell
$exportRequest = @{
  schematic  = 'autoeda-out/8051_min_system.kicad_sch'
  workdir    = (Get-Location).Path
  output_dir = 'autoeda-out/exports'
  formats    = @('svg', 'pdf', 'netlist_xml', 'netlist_sexpr', 'bom', 'erc')
} | ConvertTo-Json -Depth 10
$exportRequest | python -m autoeda export
```

## 8. 后续可选增强（尚未实现）

1. **DSH Web 实时预览画布 / 更细粒度事件**
   在 sidecar 中增加 `symbol_placed`、`wire_added`、`label_added` 等级别的事件，再由 DSH 前端或独立预览页用 SVG/Canvas 平滑回放。当前只有 4 个阶段级事件，KiCad 窗口只做整图重载。
2. **阶段帧留档**
   为每个阶段额外导出 SVG/PNG 帧或时间线，便于回放、对比与排错（当前已有 `*.progress.jsonl` 与截图脚本 `capture_progressive_demo.py`）。
3. **非 Windows 的查看方式**
   在 macOS/Linux 上可设 `refresh_kicad:false` 使用快照与事件；若要自动刷新，需要另行评估对应平台的窗口自动化或 KiCad IPC 能力。
4. **保留最终 KiCad 校验闭环**
   无论预览层如何实现，最终仍由 `kicad-cli` 对最后一个快照执行 ERC/导出，并用真实 `eeschema.exe` 打开最终 `.kicad_sch` 做人工查看。

## 9. 当前能力边界

已实现并验证：

- DSH 0.4.0-rc.1 原生插件加载与 5 个 `kicad_*` 工具注册（渐进生成没有新增第 6 个工具）
- 设计 JSON → `.kicad_sch` / `.kicad_pro` 自动生成
- 自动布局、网络标签/电源符号/PWR_FLAG、ERC、网表与多格式导出
- 渐进生成：4 个完整快照、NDJSON 阶段事件、`*.progress.jsonl` 进度日志、最终快照后执行一次 ERC
- Windows 上对真实 `eeschema.exe` 窗口的 4 次 Revert 自动刷新（按精确路径与本地化文字标签匹配）
- 本地 KiCad 10.0.5 下 8051 最小系统示例 ERC 0 error / 0 warning
- Python 测试 46 passed、Node 插件测试 11 passed
- 实际启动 KiCad GUI 查看最终原理图，并抓取四阶段真实窗口截图

未实现 / 当前边界：

- KiCad 窗口内导线逐根出现的实时动画（只有 4 次整图快照切换）
- `wire_added` 级别事件与 DSH Web 画布回放
- 非 Windows 平台的 KiCad 自动刷新（非 Windows 请用 `refresh_kicad:false`）
- PCB 自动布局布线及电路仿真
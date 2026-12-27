# DeepSeek Harness × KiCad 自动原理图生成总结

- 日期：2026-12-27
- 项目目录：`C:\Users\user1\orca\projects\auto`
- 关联示例：`dsh-autoeda/examples/8051_min_system.json`
- 关联提交：`539faf1 Add 8051 minimum system schematic example`

## 1. 核心结论

当前插件采用的是**批处理式自动设计**，不是在 KiCad 图形界面里逐根导线实时绘制：

```text
设计 JSON
  → DSH 工具调用 Python sidecar
  → Python 在内存中完成符号检索、布局、连线、标签和 PWR_FLAG
  → 原子写入完整的 .kicad_sch（及最小 .kicad_pro）
  → kicad-cli 执行 ERC
  → kicad-cli 导出 SVG / PDF / 网表 / BOM / ERC 报告
  → 另行启动 eeschema.exe 打开已完成的原理图供查看或手工编辑
```

因此，KiCad 窗口里看到的是**生成后的最终原理图**。生成过程中不会向 KiCad GUI 发送“放置一个符号”“画一根导线”之类的逐步操作，也没有导线逐根出现的动画。

## 2. 各组件职责

| 组件 | 路径 | 职责 |
| --- | --- | --- |
| DSH 插件 | `dsh-autoeda/lib/index.js` | 在 Cordis 中注册 5 个 `kicad_*` 工具；通过 `python -u -m autoeda <action>` 启动 Python sidecar；每次调用读取一个 JSON 结果后返回，不向 GUI 推送中间绘图事件 |
| CLI / sidecar | `dsh-autoeda/python/autoeda/cli.py` | 分发 `doctor`、`search_symbols`、`generate`、`validate`、`export`；`generate` 先调用 `generate_schematic` 写文件，再调用 `kicad-cli` 做 ERC |
| 设计引擎 | `dsh-autoeda/python/autoeda/design.py` | 解析设计 JSON，解析并摆放符号，连接引脚与网络，添加电源符号、网络标签和 `PWR_FLAG`，最后保存原理图与工程文件 |
| 原理图写出 | `dsh-autoeda/python/autoeda/schematic.py` | 在内存中构造完整 KiCad S-expression 文档；`save()` 先写临时文件，再用 `os.replace()` 原子替换目标文件 |
| KiCad 命令行 | 本机 `kicad-cli` 10.0.5 | 在文件已经生成之后执行 ERC、网表、SVG/PDF、BOM 等检查或导出 |
| KiCad 图形界面 | 本机 `eeschema.exe` 10.0.5 | 用于打开并查看已生成文件、手工编辑或交互式查看；当前插件本身不启动它，也不驱动它绘图 |

## 3. 实际调用顺序

`cli.py::action_generate()` 的关键顺序为：

1. 校验 `design` 请求与工作目录边界。
2. 调用 `generate_schematic(design, target, workdir=workdir)`。
3. 在内存中组装完整原理图，并原子写入 `.kicad_sch`。
4. 如工程文件不存在，则创建一个最小 `.kicad_pro`。
5. 如 `verify` 未关闭且检测到 `kicad-cli`，对已经写出的 `.kicad_sch` 执行 ERC。
6. 返回一次性的 JSON 结果，包含器件、网络、统计和 ERC 摘要。

后续导出由独立工具动作 `kicad_export_schematic` / `export` 执行；它同样只是调用 `kicad-cli` 对既有文件进行处理。

## 4. 为什么打开 KiCad 后看不到“生成过程”

主要有三个原因：

1. **写文件是原子提交，不是增量绘制。**  
   Python 先在内存中构造完整的原理图树，`Schematic.save()` 最后一次性写入临时文件并 `os.replace()` 为正式 `.kicad_sch`。磁盘上只会看到完整文件，不会出现“符号逐渐增加”的中间状态。

2. **插件不控制 KiCad GUI。**  
   插件只注册 DSH 工具，并启动 Python sidecar；它既不调用 `eeschema.exe`，也不通过 GUI 发送放置符号、布线、刷新画布等操作。KiCad 窗口是生成完成后另行用 `Start-Process eeschema.exe <file>` 打开的。

3. **DSH 工具返回的是最终 JSON，而非流式进度。**  
   当前 sidecar 协议是“stdin 一个 JSON 请求、stdout 一个 JSON 响应”。虽然子进程使用 `python -u`，但生成期间没有发送 `symbol_placed`、`wire_added` 等阶段事件；因此即使前端想做实时回放，目前也没有事件流可用。

补充：即便在生成前就打开了旧的 `.kicad_sch`，外部覆盖文件后，KiCad GUI 通常也需要重新加载文件才能显示新内容；它不会因为插件写入了同名文件就自动逐项重绘。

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

生成后产物：

- `autoeda-out/8051_min_system.kicad_sch`
- `autoeda-out/8051_min_system.kicad_pro`
- `autoeda-out/exports/8051_min_system.svg`
- `autoeda-out/exports/8051_min_system.pdf`
- `autoeda-out/exports/8051_min_system.xml`
- `autoeda-out/exports/8051_min_system.net`
- `autoeda-out/exports/8051_min_system-bom.csv`
- `autoeda-out/exports/8051_min_system-erc.json`

其中 `autoeda-out/` 是运行时产物目录，已被 `.gitignore` 忽略，不作为仓库源码提交。

## 6. KiCad GUI 实际运行记录

本机已实际启动 KiCad 原理图编辑器，并将生成好的 8051 原理图打开在前台：

- 进程：`eeschema.exe`
- PID：`1564`
- 窗口标题：`8051_min_system — 原理图编辑器`
- 响应状态：`Responding = True`
- 截图：`autoeda-out/kicad_gui_running.png`

这张截图是 **KiCad GUI 真实运行截图**，不是 SVG 预览。它证明 KiCad 程序正在运行且已加载最终原理图；但同时也应理解为“成品查看”，而不是“逐线实时生成过程”。

## 7. 复现命令

在当前仓库根目录执行生成：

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

生成完成后单独启动 KiCad 打开结果：

```powershell
Start-Process 'C:\Program Files\KiCad\10.0\bin\eeschema.exe' `
  -ArgumentList (Resolve-Path '.\autoeda-out\8051_min_system.kicad_sch').Path
```

导出审阅文件：

```powershell
$exportRequest = @{
  schematic  = 'autoeda-out/8051_min_system.kicad_sch'
  workdir    = (Get-Location).Path
  output_dir = 'autoeda-out/exports'
  formats    = @('svg', 'pdf', 'netlist_xml', 'netlist_sexpr', 'bom', 'erc')
} | ConvertTo-Json -Depth 10
$exportRequest | python -m autoeda export
```

## 8. 如果希望看到“逐步生成”，建议的实现方式

以下为后续方案，当前仓库尚未实现：

1. **推荐：DSH Web 实时预览画布**  
   在 DSH 前端或独立预览页中，用 SVG/Canvas 重放 sidecar 发出的阶段事件，例如：
   `design_loaded` → `symbol_resolved` → `symbol_placed` → `wire_added` → `label_added` → `erc_started` → `completed`。  
   这样可以平滑地逐项显示元件、导线、标签和 ERC 过程，最后再让 KiCad 打开最终文件。

2. **生成过程留痕**  
   在 Python 引擎中为布局、连线、ERC 各阶段记录结构化日志，并可导出每次阶段对应的 SVG 帧或日志时间线，用于回放与排错。

3. **KiCad GUI 内渐进刷新（体验较差，需额外评估）**  
   可尝试分阶段写文件后让 `eeschema` 重新加载，但 KiCad 不是为高频外部热更新设计的；需要处理半成品文件、窗口焦点、重新打开/刷新策略和版本兼容性，不建议作为首要方案。

4. **保留最终 KiCad 校验闭环**  
   无论预览层如何实现，最终仍应由 `kicad-cli` 执行 ERC/导出，并用真实 `eeschema.exe` 打开最终 `.kicad_sch` 做人工查看，确保预览与实际结果一致。

## 9. 当前能力边界

已实现并验证：

- DSH 0.4.0-rc.1 原生插件加载与 5 个 `kicad_*` 工具注册
- 设计 JSON → `.kicad_sch` / `.kicad_pro` 自动生成
- 自动布局、网络标签/电源符号/PWR_FLAG、ERC、网表与多格式导出
- 本地 KiCad 10.0.5 下 8051 最小系统示例 ERC 0 error / 0 warning
- Python 测试 26 passed、Node 插件测试 7 passed
- 实际启动 KiCad GUI 查看最终原理图

未实现：

- KiCad 窗口内导线逐根出现的实时动画
- sidecar 到 DSH 前端的流式阶段事件
- 生成过程中的自动热刷新
- PCB 自动布局布线及电路仿真
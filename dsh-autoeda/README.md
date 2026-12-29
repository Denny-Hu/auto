# dsh-autoeda — DeepSeek Harness × KiCad 原理图自动设计

`@auto/dsh-autoeda` 是一个面向 **DeepSeek Harness (DSH) ≥ 0.4** 的原生插件包（bundle）。它把 KiCad 的
`kicad-cli`、符号库和原理图文件格式接到 DSH 的工具系统上，让模型可以按「设计 JSON → 生成 `.kicad_sch` →
ERC 校验 → 导出」的闭环自动设计原理图；并支持「渐进生成 + KiCad 自动刷新」，在已打开的 KiCad 原理图
编辑器里看到 4 个阶段的整图快照切换。

此外，本包还在 DSH Web 中提供一个原生 React slot 工作台：通过 `./client` 注入侧边栏入口与主面板，
并用同源 `/autoeda-wasm` 路由加载包内预构建的 `kicad-wasm` M0（KiCad `libs/sexpr`）与 M1（KiCad
`libs/kimath`）切片，以及 `prebuilt/autoeda-engine/` 的独立 `autoeda_engine.wasm` 与 `versions.json`
声明。工作台通过 Worker 的 `engine.command` 调用 `ae_command_json()`，可实例化并读写真实 KiCad
`TITLE_BLOCK + PAGE_INFO` 文档对象；该界面用于验证 WASM 引擎能力，不是完整的 EDA UI。

- 插件本体：`lib/index.js`（纯 ESM，无 npm 依赖，导出 Cordis 的 `name` / `inject` / `apply`）
- Web 工作台：`lib/client.js`（手写 CJS factory，无构建步骤）+ `lib/autoeda-worker.js` + 同源资源路由
- 硬件引擎：`python/autoeda/`（仅用 Python 标准库）
- 外部依赖：本机安装的 KiCad（`kicad-cli` + 符号库；渐进自动刷新需要 Windows 上的 `eeschema.exe`）

## 工作原理

```
DSH 会话 (Agent)
   │  ctx.tools.register(...)  ── 5 个 kicad_* 工具
   ▼
lib/index.js  (Cordis 插件, 注入 tools + workingDirectory)
   │  spawn: python -u -m autoeda <action>
   │    经典 action：stdin 1 个 JSON → stdout 1 个 JSON
   │    generate_progressive：stdout 逐行 NDJSON（phase / stage / completed）
   ▼
python/autoeda/cli.py  →  design / schematic / symbols / geometry / routing / netlist …
   │  ├─ subprocess → kicad-cli (erc / export / netlist …) + KiCad 符号库 (*.kicad_sym)
   │  └─ 渐进模式 (Windows) → Win32 窗口消息 → eeschema.exe「放弃变更 / Revert」整图重载
   ▼
<工作目录>/autoeda-out/*.kicad_sch | .kicad_pro | .svg | .pdf | .xml | .net | .csv | -erc.json | .progress.jsonl
```

所有文件写入都被限制在 DSH 会话的工作目录（`workingDirectory`）内：相对路径按工作目录解析，`..`
或绝对路径一旦逃出工作目录就会被拒绝（`invalid_request`）。

## 目录

```
dsh-autoeda/
├─ package.json            # name=@auto/dsh-autoeda, dsh.bundle.patch, engines.dsh
├─ cordis.patch.yml        # bundle 配置层：插入 id=autoeda-kicad 的插件行
├─ lib/index.js            # Cordis 插件：注册 5 个 kicad_* 工具，spawn Python sidecar，注册 /autoeda-wasm 路由
├─ lib/client.js           # DSH Web React slot bundle：sidebar.panellist + main 工作台
├─ lib/autoeda-worker.js   # DSH 同源 Worker：M0/M1 命令 + 懒加载 autoeda_engine.js 的 engine.command
├─ prebuilt/kicad-wasm/    # kicad_wasm.js/.wasm、8051 样例与 GPL 文本（由 build.ps1 -Publish 发布）
├─ prebuilt/autoeda-engine/ # autoeda_engine.wasm/.js、versions.json、GPL 与第三方许可（由构建脚本发布）
├─ python/autoeda/         # 无第三方依赖的 Python 引擎（CLI + 设计/原理图/符号库/网表/ERC/导出）
│  └─ kicad_gui.py         # Windows 渐进自动刷新：精确匹配 eeschema 窗口并按标签执行 Revert
├─ examples/led_3v3.json   # 可直接生成并 ERC 通过的示例：3.3V LED 指示灯
├─ examples/8051_min_system.json # 51 单片机最小系统：P8051AH + 12 MHz + 复位 + 32 IO 引出
├─ tests/                  # Python pytest 测试 + Node 插件测试
├─ THIRD_PARTY_NOTICES.md  # 复用代码的来源、commit 与改动
└─ LICENSE                 # MIT（含上游 dsh-kicad 的版权声明）
```

## 环境要求

| 组件 | 要求 | 说明 |
| --- | --- | --- |
| DeepSeek Harness | `>=0.4.0-rc.1 <0.5.0-0` | 见 `package.json` 的 `engines.dsh`；DSH 自身要求 Node `^24.22.3 \|\| >=26.13.1` |
| Node.js | ≥ 20（仅跑插件测试） | 插件运行时由 DSH 的 Node 提供，插件本身无 npm 依赖 |
| Python | ≥ 3.10 | 只使用标准库（`python` 需在 `PATH`，或用 `AUTOEDA_PYTHON` 指定解释器） |
| KiCad | ≥ 8（本机验证 10.0.5） | 需要 `kicad-cli` 与符号库；Windows 默认装在 `C:\Program Files\KiCad\<ver>\` |

可覆盖的环境变量：

| 变量 | 作用 |
| --- | --- |
| `AUTOEDA_PYTHON` / `DSH_AUTOEDA_PYTHON` | 插件启动 sidecar 时使用的 Python 命令（默认 `python`） |
| `AUTOEDA_KICAD_CLI` | 显式指定 `kicad-cli` 可执行文件路径（默认自动探测 `PATH` 与 KiCad 安装目录） |
| `AUTOEDA_EESCHEMA` | 显式指定 `eeschema.exe` 路径（渐进模式自动刷新/打开 KiCad 窗口时使用；默认自动探测） |
| `AUTOEDA_KICAD_REVERT_MENU_ID` | 人工验证过的「放弃变更 / Revert」菜单项 ID 覆盖（默认按本地化文字标签匹配） |
| `AUTOEDA_KICAD_REVERT_YES_ID` | 人工验证过的 Revert 确认按钮 ID 覆盖（默认按按钮文字匹配肯定按钮） |
| `AUTOEDA_WASM_DIR` | DSH Web 同源路由读取 `kicad-wasm` 的根目录（默认包内 `prebuilt/kicad-wasm/`；不存在时回退仓库 `kicad-wasm/`；测试可覆盖） |
| `AUTOEDA_ENGINE_DIR` | DSH Web 同源路由读取 `autoeda_engine` 预构建的根目录（默认包内 `prebuilt/autoeda-engine/`；测试可覆盖） |

## 安装到 DSH profile

在仓库根目录（`dsh-autoeda/` 的上一级）执行：

```powershell
dsh plugin --profile web add ./dsh-autoeda
dsh --profile web --dump-config   # 应出现 "# == @auto/dsh-autoeda" 这一层
```

`dsh plugin` 把剩余参数转发给 profile 目录里的 pnpm：首次使用会初始化 profile（首个 bundle 为
`@deepseek-ai/dsh-base`），然后以 `link:` 方式链接本目录，并把 `@auto/dsh-autoeda` 追加进
`dsh.profile.bundles`。卸载用 `dsh plugin --profile web remove @auto/dsh-autoeda`。

> 本机系统 Node 为 24.18.0，低于 DSH 0.4 的引擎要求；验证时使用了便携版 Node 24.24.0，
> 并把 `DSH_HOME` 指向临时目录，没有改动真实的 `C:\Users\user1\.dsh`。

## DSH Web 工作台（M0/M1 + autoeda_engine WASM）

`@auto/dsh-autoeda` 的 `dsh.client` 声明（`platform: "web"`，注入 `dsh-client-ui-layout` /
`dsh-client-ui-sidebar`）与 `./client` 导出会把 `lib/client.js` 交给 DSH Web 的模块加载器：

- `sidebar.panellist` slot 注册 **EDA 工作台** 入口；
- `main` keyed slot（`key: "autoeda"`）挂载 React 工作台，显示 `SCH → PCB → PKG → Gerber` 阶段条
  （仅 SCH 标 `M0 LIVE`）、可拖拽端点的几何画布、8 项 `kimath` 自测、8051 样例解析统计与
  `autoeda_engine` 文档对象卡片；
- 工作台从同源 `/autoeda-wasm` 加载 `worker.js`、包内预构建的 `kicad_wasm.js`、`kicad_wasm.wasm` 与
  `sample.kicad_sch`。同源路由同时从包内预构建目录提供 `autoeda_engine.js`、`autoeda_engine.wasm` 与
  `versions.json`。路由只服务固定 allowlist，成功响应带 `Cache-Control: no-store` 与
  `X-Content-Type-Options: nosniff`，不提供任意文件；
- 工作台启动时先 `fetch('/autoeda-wasm/versions.json', { cache: 'no-store' })`，核对 Emscripten
  `7.0.5`、KiCad `10.0.9`、engine `0.1.0`、ABI `1`、artifact/loader 名与 GPL 许可声明，再把声明写入
  `window.__autoeda.declaration` 并在页面 `#autoeda-declaration` 中显示；声明不匹配会使启动失败；
- Worker 命令总线保留 `ping`、`sexpr.parse`、`geometry.selftest`、`geometry.segIntersect`、
  `geometry.segDistance`、`geometry.rotate`、`geometry.arcCenter`，并新增 `engine.command`。后者首次调用时
  懒加载 `autoeda_engine.js`，经 `ae_command_json()` 执行 `engine.info`、`document.create`、
  `document.get`、`document.set`；成功与失败都返回统一 JSON 信封；
- 工作台启动流程会创建 A4 横向文档并写入 `8051 最小系统`、日期、版本 `A`、公司与 comments，再
  读取快照并故意发送未知命令验证 `unknown_command` 错误信封；结果写入 `window.__autoeda.engine`、
  `window.__autoeda.document`、`window.__autoeda.errorEnvelope` 并渲染 `#autoeda-document` React 卡片。

`kicad-wasm` 与 `autoeda_engine` 的预构建都已随本包提交，终端用户无需安装 Emscripten 或 KiCad。
需要从源码重建并发布（需要本机 Emscripten 7.0.5 与 `kicad-source/` 子模块）时执行：

```powershell
# 独立 autoeda_engine 预构建（发布到 prebuilt/autoeda-engine/）
node autoeda-engine\build\build.mjs --clean --publish
node autoeda-engine\build\smoke-node.mjs --prebuilt

# kicad-wasm M0/M1 预构建（发布到 prebuilt/kicad-wasm/）
powershell -ExecutionPolicy Bypass -File kicad-wasm\build\build.ps1 -Publish
```

缺少任一预构建产物时，同源路由返回 503 并提示对应构建命令。`npm pack` 解包后的插件不依赖仓库
checkout，即可通过同源路由提供上述全部 WASM、样例与 `versions.json`。

启动 DSH Web（按本机 profile 的 `DSH_HOME` 调整）：

```powershell
$env:DSH_HOME = 'D:\dsh\dsh-data'
dsh --profile web --no-open --port 8780
# 打开终端打印的带 token URL → 点击侧边栏「EDA 工作台」
```

浏览器冒烟脚本会点击真实侧边栏入口、等待 Worker/WASM 就绪、验证 8/8 自测与 8051 解析，再通过
CDP 真实鼠标拖拽端点并检查几何结果；token URL 不会写进 stdout：

```powershell
node tests\dsh-workbench-smoke.mjs $url
```

工作台当前用 Canvas 2D 做 M1 诊断绘制；ADR 0004 的 GAL WebGL2 画布与 three.js 3D 仍是后续工作，
不要把它当作已完成的 KiCad 编辑器 UI。

## 5 个工具

| 工具 | 作用 | 主要参数 |
| --- | --- | --- |
| `kicad_doctor` | 检查工具链：`kicad-cli` 版本/路径、符号库目录与数量、Python sidecar 版本 | 无 |
| `kicad_search_symbols` | 在本机 KiCad 符号库中检索可用的 `Library:Symbol` | `query`（必填）、`library`、`limit`（1–100，默认 15） |
| `kicad_generate_schematic` | 由设计 JSON 生成真实的 `.kicad_sch` + `.kicad_pro`，自动网格布局、网络标签/电源符号连线、为电源轨自动加 `PWR_FLAG`，默认跑 ERC；`progressive:true` 时发布 4 个完整快照并自动刷新 KiCad 窗口 | `design`（必填）、`output`（默认 `autoeda-out/schematic.kicad_sch`）、`verify`（默认 `true`）、`progressive`（默认 `false`）、`stage_delay_ms`（默认 `1000`，0–10000）、`refresh_kicad`（默认 `true`）、`open_kicad`（默认 `true`） |
| `kicad_validate_schematic` | 对已有 `.kicad_sch` 跑 ERC 并导出电气网表，返回违规明细与解析后的网络（哪个脚落在哪个网络） | `schematic`（必填）、`severity`（`all`/`error`/`warning`） |
| `kicad_export_schematic` | 导出评审/制造产物：`svg`、`svg_bw`、`pdf`、`netlist_xml`、`netlist_sexpr`、`bom`（CSV）、`erc`（JSON） | `schematic`（必填）、`output_dir`（默认 `autoeda-out/exports`）、`formats`（默认 `["svg","pdf","netlist_xml"]`） |

渐进生成没有新增第 6 个工具，只是在 `kicad_generate_schematic` 上增加了 4 个可选参数：

| 参数 | 类型 / 默认值 | 说明 |
| --- | --- | --- |
| `progressive` | boolean，`false` | `true` 启用四阶段快照、NDJSON 阶段事件和自动刷新；`false` 走经典单次生成 |
| `stage_delay_ms` | integer，`1000` | 渐进模式每个快照发布后的停顿，CLI 限制 `0..10000` ms；为 0 时切换太快可能看不清 |
| `refresh_kicad` | boolean，`true` | 渐进模式下每阶段是否驱动已打开目标文件的 `eeschema` 重新加载（仅 Windows 生效） |
| `open_kicad` | boolean，`true` | `refresh_kicad:true` 且没有匹配窗口时，是否用第一阶段快照启动 `eeschema.exe` |

工具的 `execute(args, exec)` 会把 `exec.signal` 透传给 Python 子进程（取消时 kill），并通过
`ctx.workingDirectory.ensure(exec.agent, exec.signal)` 解析会话工作目录。经典模式调用
`runSidecar('generate', …)`；`progressive:true` 调用 `runSidecarEvents('generate_progressive', …)`
增量解析 NDJSON，并把非终止事件收集为返回值的 `stage_log`。

## 渐进生成与 KiCad 自动刷新

`progressive: true`（CLI 对应 `generate_progressive`）时，设计引擎按 4 个阶段依次发布**完整、可重新
解析**的 `.kicad_sch` 快照，并在 Windows 上让已打开该文件的 `eeschema.exe` 执行「放弃变更
（Revert）」整图重载：

| 阶段 | 已写入的内容 |
| --- | --- |
| 1 `design_loaded` | 空图纸、纸张尺寸、标题栏与最小 `.kicad_pro` |
| 2 `symbols_placed` | 全部普通器件已按网格/给定坐标放置，尚未连线 |
| 3 `nets_connected` | 网络标签、电源符号、短导线已生成 |
| 4 `power_flags_added` | 每个电源轨的 `PWR_FLAG` 补齐，得到最终完整原理图 |

- **不是逐导线动画**：窗口里看到的是 4 次整图快照切换，不是对 GUI 发送“放一个符号 / 画一根线”的
  逐图元命令；没有 `wire_added` 级别的事件。
- 每阶段固定顺序：原子写盘 → 从磁盘重新解析校验 → 刷新 KiCad → 发送 `stage` 事件 → 停顿
  `stage_delay_ms`。`kicad-cli` ERC 只在最后一个快照之后执行一次。
- 返回值在经典 `generate` 字段之外增加：`stages`（4 个阶段事件）、`stage_log`（Node 侧收集的 NDJSON
  时间线）、`refresh_summary`（`attempts` / `refreshed_count` / `failed_count` / `status_counts` /
  `timeline`）、`progress_log`、`stage_delay_ms`、`elapsed_ms`。
- 与 stdout 相同的完整事件流同时逐行写入 `<输出文件名>.progress.jsonl`。
- Windows 自动刷新：按规范化**完整路径**精确匹配 `eeschema.exe` 窗口，按本地化**文字标签**找
  「放弃变更 / Revert」菜单与确认按钮。标题带 `*`（未保存修改）→ `skipped_dirty`；已有模态框 →
  `blocked_modal`；多个匹配窗口 → `ambiguous`；标签不认识 → `failed`（不按数字 ID 盲点）。刷新失败
  不删除已原子发布的快照，也不阻断后续阶段与最终 ERC。
- `refresh_kicad: false` 时只写快照与事件、不碰 GUI；`open_kicad: true` 且无匹配窗口时，阶段 1 用
  `eeschema.exe` 打开首个快照（`opened`），阶段 2–4 再 `refreshed`。
- 经典模式（`progressive` 省略或 `false`）保持原行为：单次写入最终文件，不启动、不刷新 KiCad GUI。

全部刷新状态、NDJSON 样例、安全策略与真实 8051 四阶段演示记录见
[`../docs/progressive-generation-and-auto-refresh.md`](../docs/progressive-generation-and-auto-refresh.md)。

## 设计文档 JSON

`kicad_generate_schematic` 的 `design` 参数是一个小 JSON 对象，模型可以直接可靠地写出：

```json
{
  "title": "3.3V LED indicator",
  "rev": "A",
  "company": "autoeda demo",
  "paper": "A4",
  "components": [
    { "reference": "J1", "lib_id": "Connector_Generic:Conn_01x02", "value": "PWR_3V3",
      "footprint": "Connector_PinHeader_2.54mm:PinHeader_1x02_P2.54mm_Vertical" },
    { "reference": "R1", "lib_id": "Device:R", "value": "1k",
      "footprint": "Resistor_SMD:R_0603_1608Metric" },
    { "reference": "D1", "lib_id": "Device:LED", "value": "Red",
      "footprint": "LED_SMD:LED_0603_1608Metric" }
  ],
  "nets": [
    { "name": "+3V3", "power": true, "connections": ["J1:1", "R1:1"] },
    { "name": "LED_A", "connections": ["R1:2", "D1:2"] },
    { "name": "GND", "power": true, "connections": ["J1:2", "D1:1"] }
  ]
}
```

LED 最小示例见 `examples/led_3v3.json`；复杂示例见 `examples/8051_min_system.json`（P8051AH，15 器件、39 网络）。

**顶层字段**（未知字段会报 `design_error`）：

| 字段 | 说明 |
| --- | --- |
| `components` | 必填，至少 1 个元件 |
| `nets` | 必填，网络列表 |
| `title` / `rev` / `company` / `date` / `comments` | 写入原理图标题栏；`date` 默认当天，`comments` 为字符串数组 |
| `paper` | `A5` `A4` `A3` `A2` `A1` `A0`（默认 `A4`）。未显式指定时，自动布局装不下会自动换更大图纸；显式指定则溢出时报错 |

**component 字段**：

| 字段 | 说明 |
| --- | --- |
| `reference` | 位号（如 `R1`），省略则自动分配 |
| `lib_id` | 必填，`库名:符号名`，须存在于本机 KiCad 符号库（可用 `kicad_search_symbols` 查） |
| `value` | 标称值，如 `1k`、`Red` |
| `footprint` | 封装（`库:封装`），写入符号属性，供后续 PCB 使用 |
| `position` | `{ "x": mm, "y": mm }`，省略则自动网格布局 |
| `rotation` / `mirror` / `dnp` | 旋转角、镜像、是否 DNP |
| `properties` | 附加属性键值对 |

**net 字段**：

| 字段 | 说明 |
| --- | --- |
| `name` | 网络名。标准电源轨（`+3V3`、`+5V`、`GND`、`VCC`…）自动识别为电源网络并使用 `power:` 符号 |
| `connections` | `["REF:PIN", ...]`，引脚号来自符号定义；同一引脚不能出现在两个网络里 |
| `power` | `true` 强制按电源网络处理（KiCad 符号库中必须有对应的 `power:<name>` 符号，否则报错）；`false` 强制按普通网络标签 |

生成行为：每个引脚用短导线接到同名网络标签（电源网络接电源符号）；每个电源轨自动放置一个
`power:PWR_FLAG`，让 KiCad ERC 认可外部供电；同时在输出文件旁生成最小 `.kicad_pro`。
默认（`verify: true`）会在生成后立即跑一次 `kicad-cli` ERC，并把结果摘要放在返回值的
`erc` / `erc_passed` 中。

## CLI sidecar（可单独使用）

不需要 DSH 也能直接驱动：

```powershell
$py = "C:\Users\user1\orca\projects\auto\dsh-autoeda\python"
$env:PYTHONPATH = $py
'{}' | python -m autoeda doctor
```

协议：除 `generate_progressive` 外，每个 action 从 **stdin 读 1 个 JSON 对象**，向 **stdout 写恰好 1 个
JSON 对象**；成功退出码 0，失败退出码 1。`generate_progressive` 是唯一的流式 action：stdout 逐行输出
NDJSON（`phase` / `stage` / `completed` / `error`），终止行之后以退出码 0 或 1 结束。

```jsonc
// 成功（经典 action）
{ "ok": true, "result": { /* action 相关 */ } }
// 失败（经典 action）
{ "ok": false, "error": { "type": "design_error", "message": "…" } }
```

`generate_progressive` 的 NDJSON 事件（每行一个 JSON 对象）：

```jsonc
{"ok":true,"event":"phase","phase":"generation_started","schematic":"autoeda-out/8051_min_system.kicad_sch","stage_delay_ms":2500,"refresh_kicad":true,"open_kicad":true}
{"ok":true,"event":"stage","stage":{"name":"design_loaded","index":1,"total":4,"file_size":768,"counts":{"symbols":0,"power_symbols":0,"wires":0,"labels":0},"refresh":{"status":"refreshed","refreshed":true}}}
{"ok":true,"event":"phase","phase":"erc_started"}
{"ok":true,"event":"phase","phase":"erc_completed","passed":true,"counts":{"error":0,"warning":0,"exclusion":0,"total":0}}
{"ok":true,"event":"completed","result":{"schematic":"autoeda-out/8051_min_system.kicad_sch","stages":["…"],"refresh_summary":{"refreshed_count":4},"progress_log":"autoeda-out/8051_min_system.progress.jsonl"}}
// 出错时：{"ok":false,"event":"error","error":{"type":"design_error","message":"…"}}
```

同一份事件流也会写入输出文件旁的 `<输出文件名>.progress.jsonl`。

| action | 请求字段 | 说明 |
| --- | --- | --- |
| `doctor` | — | 工具链自检 |
| `search_symbols` | `query`, `library?`, `limit?` | 检索符号 |
| `generate` | `design`, `workdir?`, `output?`, `verify?` | 生成原理图（+ ERC），单 JSON 响应 |
| `generate_progressive` | `design`, `workdir?`, `output?`, `verify?`, `stage_delay_ms?`, `refresh_kicad?`, `open_kicad?` | 四阶段快照 + KiCad 自动刷新，NDJSON 事件流 |
| `validate` | `schematic`, `workdir?`, `severity?` | ERC + 网表 |
| `export` | `schematic`, `workdir?`, `output_dir?`, `formats?` | 导出产物 |

`workdir` 省略时为当前目录；`schematic`、`output`、`output_dir` 等路径都必须落在 `workdir` 内。
错误 `type` 取值：`invalid_request`、`design_error`、`library_error`、`kicad_error`、`schematic_error`、
`internal_error`。

`generate` 成功返回的关键字段：`schematic`、`project`（相对 `workdir` 的路径）、`paper`、`title`、
`components`（位号/`lib_id`/值/封装/坐标）、`placements`（`placed_by`: `given` 或 `grid`）、`nets`、
`power_flags`、`counts`、`power_nets`，以及 `erc`、`erc_passed`（或 `erc_skipped`）。

`generate_progressive` 的 `completed` 结果在此基础上增加 `stages`、`refresh_summary`、`progress_log`、
`stage_delay_ms`、`elapsed_ms`。

`validate` 返回：`passed`、`erc`（`counts`、`by_type`、`violations`…）、`netlist`（`components` 与
`nets: [{name, nodes: ["R1.1", …]}]`）。

`export` 返回：`output_dir` 与 `files`（按 `formats` 键给出相对路径；`netlist_xml` / `bom` / `erc`
附带 `nets` / `components` / `rows` / `passed` 等摘要）。

## 已验证的事实（本机 Windows 11）

- Python 侧：`python -m pytest dsh-autoeda/tests/test_autoeda.py -q` → **46 passed**。覆盖设计校验、
  生成、KiCad 10.0.5 ERC（`+3V3` / `GND` / `LED_A` 零 error 零 warning）、网表核对
  （`+3V3: J1.1,R1.1`；`/LED_A: D1.2,R1.2`；`GND: D1.1,J1.2`）、SVG/PDF/XML 网表/BOM 导出、
  CLI 成功与错误协议、路径穿越拒绝、自动换大图纸/显式 A4 溢出报错，以及渐进模式的阶段顺序与统计、
  每阶段磁盘文件可重新解析、NDJSON 与进度日志、ERC 在最终快照之后执行、刷新回调失败不阻断生成、
  精确命令行路径匹配与「不认识菜单/按钮标签时不点击」的安全断言。
- Node 侧：`node --test tests/plugin.test.mjs` → **19 passed**。覆盖 Cordis 导出形状、5 个工具的
  DSH 兼容 JSON Schema、经注册工具走通 search → generate → validate → export、非法路径/非法符号/
  非法引脚报错、`runSidecarEvents` 的 NDJSON 分片解析/错误/取消、`progressive:true` 经注册工具
  返回 `stage_log`、经典模式结构保持兼容，以及 Web client bundle manifest、`engine.command` 与
  `autoeda-document` 接入、`wasmAssetFor` allowlist、`webServer` 注入下的 `/autoeda-wasm` 路由注册、
  `prebuilt/kicad-wasm` 自包含资源与 `AUTOEDA_WASM_DIR` 覆盖、`autoeda_engine` 预构建 allowlist、
  缺失时 503 提示、元数据响应、工作台对 `engine 0.1.0` 的严格声明校验，以及 `npm pack` 解包后
  （无 `kicad-wasm/` checkout）仍能通过同源路由返回全部 WASM/样例/声明。
- 真实 KiCad 10.0.5 渐进演示（8051 最小系统，`stage_delay_ms=2500`）：`eeschema.exe` PID `1564`、
  HWND `1643982`；4 个阶段全部 `refreshed`（`refreshed_count=4`、`failed_count=0`），最终
  `kicad-cli` ERC `0 error / 0 warning`，`elapsed_ms=38175.3`。四阶段真实窗口截图拼版见
  `autoeda-out/progressive-stage-contact-sheet.png`（运行产物，已忽略）。
- 真实 DSH Web 0.4.0-rc.1（`127.0.0.1:8780`，profile `web`）+ 便携版 Node 24.24.0 + 无头 Chrome：
  `dsh-workbench-smoke.mjs` **PASS（exit 0）**。侧边栏 `EDA 工作台` slot 挂载、同源 Worker/WASM
  加载、`kimath` 8/8 自测、8051 样例 `root=kicad_sch / nodes=15893` 解析、真实指针拖拽后
  `SEG::Intersect` 从 `[85,72]` / 距离 0 变为 `null` / 距离 53，全部断言通过；原始输出与截图见
  [`docs/wasm-milestones/2026-12-28-dsh-slot/`](../docs/wasm-milestones/2026-12-28-dsh-slot/README.md)。
- Issue #2 预构建交付：`autoeda-engine` preflight **3 passed**、`build.mjs --clean --publish` PASS、
  `smoke-node.mjs` / `smoke-node.mjs --prebuilt` PASS（WASM 17,023 B、ABI 1、KiCad `SEG::Distance`
  25/25、Emscripten `7.0.5` 不嵌入二进制、GPL/KiCad/Emscripten 许可随包）；真实 DSH Web 工作台冒烟
  **PASS（exit 0）** 并显示 `Emscripten 7.0.5 / KiCad 10.0.5 / engine 0.1.0 / ABI 1`；`kicad-wasm`
  预构建同样随包提交（`build.ps1 -Publish` PASS），`npm pack` 解包后无 checkout 仍可服务
  `kicad_wasm.js/.wasm` 与 8051 样例。证据见
  [`docs/wasm-milestones/2026-12-28-wasm-build/`](../docs/wasm-milestones/2026-12-28-wasm-build/README.md)。
- Issue #3 独立引擎命令总线：`build.mjs --clean --publish` PASS（`autoeda_engine.js` 10,451 B /
  `autoeda_engine.wasm` 160,645 B）；preflight **3 passed**；dist 与 prebuilt 冒烟均 PASS；
  `kicad-wasm` M0/M1 回归 PASS；真实 DSH Web + Worker + 无头 Chrome 冒烟 **PASS（exit 0）**，验证
  `TITLE_BLOCK + PAGE_INFO` 读写、统一错误信封、React 文档卡片及原有拖拽链路。证据见
  [`docs/wasm-milestones/2026-12-28-autoeda-engine/`](../docs/wasm-milestones/2026-12-28-autoeda-engine/README.md)。
- 真实 DSH 0.4.0-rc.1 + 便携版 Node 24.24.0（临时 `DSH_HOME`）：
  - `dsh plugin --profile demo add ./dsh-autoeda` 成功，profile 的 `dsh.profile.bundles` 追加了
    `@auto/dsh-autoeda`；
  - `dsh --profile demo --dump-config` 输出中出现 `# == @auto/dsh-autoeda` 层与 `autoeda-kicad` 行；
  - 用真实 `@deepseek-ai/cordis@4.3.0`（随 dsh 0.4.0-rc.1 安装）挂载本插件：5 个工具全部注册，
    通过已注册工具调用 `kicad_doctor` 得到 `kicad-cli 10.0.5`、223 个符号库；fiber dispose 后
    5 → 0 个工具被注销。
- 已用 PyMuPDF 把导出的 PDF 渲染为图片目视确认：3 个器件、2 个 `PWR_FLAG`、标题栏、电源符号与
  网络标签均正常。

> `lib/index.js` 里的 `apply` 必须是**箭头函数**（没有 `prototype`）：Cordis 会把带 `prototype` 的普通
> `function` 当作类构造函数用 `new` 调用，从而丢弃它返回的清理函数。`tests/plugin.test.mjs` 里有对应断言。

## 边界（当前版本不做什么）

- 只做**原理图**自动设计：元件网格摆位 + 网络标签/电源符号连接 + ERC + 导出；**不做** PCB 布局布线、
  仿真、元件选型/采购与成本优化。
- 不会自己"发明"符号：`lib_id` 必须存在于本机 KiCad 符号库。
- 布局是规则化的网格摆放（非人工审美的排版）；大规模电路建议分块或多张图。
- 渐进模式是 **4 个粗粒度整图快照**，不是逐图元/逐导线动画，也没有 `wire_added` 级别事件或 DSH Web
  画布回放。
- 浏览器 DSH Web 工作台承载包内预构建的 `kicad-wasm` M0 解析器、M1 `kimath` 几何诊断，以及
  `autoeda_engine` 的真实 KiCad `TITLE_BLOCK + PAGE_INFO` 文档对象读写与统一命令信封。当前文档对象
  不是完整 Eeschema `SCHEMATIC` / `SCH_SCREEN`；Canvas 2D 不是 GAL WebGL2，尚未接入原理图序列化、
  Eeschema/ERC、Pcbnew/DRC、布线、封装包、Gerber 或 three.js 3D。
- KiCad 没有原生热重载：自动刷新依赖 Windows 上对 `eeschema.exe` 的「放弃变更 / Revert」窗口消息与
  本地化菜单/按钮标签；非 Windows 平台请用 `refresh_kicad:false`。窗口有未保存修改、模态框、多窗口
  歧义或标签不认识时安全跳过，不强制刷新。
- `svg_to_png`（上游辅助函数）需要 `inkscape` / `rsvg-convert` / `magick` / `resvg` 之一；本机未安装，
  所以预览走 PDF 渲染，不影响插件与 CLI 功能。
- 未用真实 LLM 凭据跑"模型自动调用本插件"的完整会话（需要凭据，本仓库不包含也不读取）；已验证的
  是插件加载、工具注册、工具执行链路，以及真实 `eeschema.exe` 窗口上的四阶段刷新。

## 测试

```powershell
# Python 引擎（需要本机 KiCad 才能跑 ERC/导出相关断言）
python -m pytest dsh-autoeda/tests/test_autoeda.py -q

# DSH 插件（需要 python + 本机 KiCad 符号库）
cd dsh-autoeda
node --test tests/plugin.test.mjs

# 独立 autoeda_engine WASM 的声明、构建、预构建与冒烟（在仓库根执行）
node --test autoeda-engine\tests\preflight.test.mjs
node autoeda-engine\build\build.mjs --clean --publish
node autoeda-engine\build\smoke-node.mjs --prebuilt

# kicad-wasm M0/M1 预构建发布（同步 dsh-autoeda/prebuilt/kicad-wasm/）
powershell -ExecutionPolicy Bypass -File kicad-wasm\build\build.ps1 -Publish

# DSH Web React slot 冒烟（需运行中的 DSH Web 与带 token URL；不要把 token 写进仓库）
node tests/dsh-workbench-smoke.mjs $url
```

## 第三方代码

`python/autoeda/` 中 `sexpr.py`、`geometry.py`、`symbols.py`、`routing.py`、`simmodels.py`、
`schematic.py`、`kicad_cli.py`、`netlist.py` 复用自 MIT 许可的
[LuYanFCP/dsh-kicad](https://github.com/LuYanFCP/dsh-kicad)（commit
`e0f1d21a5de694eed1a9571f6440692543dc5970`）；`kicad_cli.py` 做了少量改动。`kicad_gui.py`、`design.py`
的渐进阶段扩展与 `cli.py` 的 NDJSON 事件流为本仓库新增。详见
`THIRD_PARTY_NOTICES.md` 与 `LICENSE`。DeepSeek Harness（MIT）与 KiCad（GPL-3.0-or-later）以
git 子模块形式引用，本包不复制它们的源码；运行期调用本机安装的 `kicad-cli` 与符号库。

`prebuilt/autoeda-engine/autoeda_engine.wasm` 与 `autoeda_engine.js` 是由 KiCad 10.0.9 C++ 源码编译的
预构建衍生品，按 **GPL-3.0-or-later** 随包分发。对应 GPL 原文、KiCad 第三方许可声明与 Emscripten 许可
分别位于 `prebuilt/autoeda-engine/LICENSE-GPL-3.0-or-later`、`THIRD_PARTY_LICENSES.md` 与
`LICENSE-EMSCRIPTEN`；详见 `THIRD_PARTY_NOTICES.md`。

`prebuilt/kicad-wasm/dist/kicad_wasm.js` 与 `kicad_wasm.wasm` 同样是由 KiCad 10.0.9 C++ 源码
（`libs/sexpr`、`libs/kimath`）编译的预构建衍生品，按 **GPL-3.0-or-later** 随包分发；GPL 原文位于
`prebuilt/kicad-wasm/LICENSE-GPL-3.0-or-later`，对应源码为 `kicad-wasm/` 与 `kicad-source/` 子模块。

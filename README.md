# auto — DeepSeek Harness × KiCad 自动原理图设计

本仓库把 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）与
[KiCad](https://github.com/KiCad/kicad-source-mirror) 固定到可复现版本，并通过原生 DSH 插件
`@auto/dsh-autoeda` 把 KiCad 原理图能力接入 DSH 工具系统。模型可以按下面的闭环自动设计原理图：

```text
设计 JSON → 生成真实 .kicad_sch + .kicad_pro → KiCad ERC → 网表 / SVG / PDF / BOM 导出
```

在此基础上，插件还提供**渐进生成 + KiCad 自动刷新**：对 `kicad_generate_schematic` 传入
`progressive: true`，插件会依次发布 4 个完整快照，并在 Windows 上驱动已打开的 KiCad 原理图编辑器
重新加载，窗口里能看到「空图纸 → 器件摆放 → 连线/标签 → PWR_FLAG」的 4 次整图切换。
它**不是**导线逐根绘制的实时动画：每个阶段先原子写入完整合法的 `.kicad_sch`，再让 KiCad
执行「放弃变更（Revert）」重载整张图。

现有 `dsh-autoeda` 可用版本的范围是**原理图自动设计**，不包括 PCB 布局布线与电路仿真；浏览器内 KiCad 路线已进入 M0 实跑验证（见下文）。

## 固定版本

| 组件 | 位置 | 版本 / 提交 |
| --- | --- | --- |
| DeepSeek Harness | `deepseek-harness/`（git 子模块） | `dsh-v0.4.0-rc.1`，`a27af8b2726eccfcbdbffc1c79b5100248bb81bc` |
| KiCad 源码镜像 | `kicad-source/`（git 子模块） | `10.0.9`，`dbb37d93a26b6d60541c95be4c5ef2bf992c1ab3` |
| DSH × KiCad 插件 | `dsh-autoeda/` | `@auto/dsh-autoeda` 0.1.0 |
| WASM 诊断切片（M1） | `kicad-wasm/` | 0.2.0 / M1（KiCad `libs/sexpr` + `libs/kimath`） |
| 独立 WASM 引擎（文档对象命令总线） | `autoeda-engine/` | engine 0.1.0 / ABI 1；Emscripten `7.0.5`；KiCad `10.0.5` |

两个上游都以子模块引用，不改写其源码。现有 `dsh-autoeda` 插件运行期调用本机已安装的 `kicad-cli`
和 KiCad 符号库；`kicad-wasm/` 用 Emscripten 把选定的 KiCad C++ 源文件编译为浏览器 WASM
（当前 M1：`libs/sexpr` + `libs/kimath`），并用 headless `wxshim` 替代 wx GUI。新的
`autoeda-engine/` 是独立的 WASM 引擎模块与预构建交付包，`versions.json` 是声明式版本事实源，
`dsh-autoeda/prebuilt/autoeda-engine/` 随 DSH 插件直接交付，终端用户无需安装 Emscripten 或 KiCad。

> 2026-12-29（issue #53）：`kicad-source/` 子模块已从 10.0.5 升级到上游稳定版 10.0.9
> （`dbb37d93a26b6d60541c95be4c5ef2bf992c1ab3`）。表中 `autoeda-engine`、`kicad-wasm` 与
> `dsh-autoeda/prebuilt/` 的预构建 WASM、`autoeda-engine/versions.json` 声明以及本机
> `kicad-cli 10.0.5` 的实测记录仍是 10.0.5 构建产物，未随子模块重新编译；
> `autoeda-engine/build/build.mjs` 会校验 `versions.json` 与子模块 `KiCadVersion.cmake` 一致，
> 因此在按 10.0.9 重新编译发布前，该构建检查会报版本不一致。

## 目录

```text
auto/
├─ deepseek-harness/   # DeepSeek Harness 上游源码（子模块）
├─ kicad-source/       # KiCad 10.0.9 源码镜像（子模块）
├─ dsh-autoeda/        # 原生 DSH 插件 + Python 硬件引擎 + 预构建 WASM + 测试
├─ kicad-wasm/         # KiCad C++ 逻辑层 → Emscripten WASM 诊断切片（M1）
├─ autoeda-engine/     # 独立 autoeda_engine WASM 构建、版本声明与预构建发布
├─ docs/               # 生成链路、渐进生成、ADR、WASM 里程碑与时间流
├─ .gitmodules
├─ .gitignore
└─ README.md
```

详细架构、设计 JSON 字段、工具参数、CLI 协议和验证记录见
[`dsh-autoeda/README.md`](dsh-autoeda/README.md)；生成链路与非逐线动画的边界见
[`docs/schematic-generation-summary.md`](docs/schematic-generation-summary.md)；渐进生成、NDJSON
事件流与 KiCad 自动刷新的实现和实测见
[`docs/progressive-generation-and-auto-refresh.md`](docs/progressive-generation-and-auto-refresh.md)。

## 设计记录：浏览器内 KiCad

正在把 KiCad 的功能整体搬进浏览器（KiCad C++ → Emscripten WASM 引擎、React 的 DSH 原生 slot 插件 UI、three.js 3D）。已定案的架构决策见 [`docs/adr/`](docs/adr/)，领域词汇见 [`GLOSSARY.md`](GLOSSARY.md)。完整的 `kicad-cli` 插件仍是当前可用的端到端版本。

**M0 已实跑（2026-12-28）**：`kicad-wasm/` 已把 KiCad 10.0.5 自己的 `libs/sexpr` 用 Emscripten 7.0.5
编成单线程 WASM，在浏览器 Web Worker 中解析 8051 最小系统的真实 `.kicad_sch`（117,944 字符 →
15,893 个节点），并用 KiCad 自己的 `SEXPR::AsString()` 做格式化再解析往返。Node 与真实无头 Chrome
均 PASS；细节与原始输出见 [`docs/wasm-milestones/2026-12-28-m0-sexpr/`](docs/wasm-milestones/2026-12-28-m0-sexpr/README.md)。

**M1 已实跑（2026-12-28）**：又把 `libs/kimath` 的 `VECTOR2`、`EDA_ANGLE`、`SEG`、`LINE`、
`RotatePoint` / `CalcArcCenter` 等几何内核编进同一个 WASM（291,866 字节）。浏览器页面里用鼠标拖动两条线段，
交点与距离由 Worker 里的 KiCad `SEG::Intersect` / `SEG::Distance` 实时计算；8/8 `kimath` 自测、Node 几何烟测与
真实无头 Chrome 指针拖动全部 PASS，M0 解析器回归保持 PASS。细节见
[`docs/wasm-milestones/2026-12-28-m1-kimath/`](docs/wasm-milestones/2026-12-28-m1-kimath/README.md)。

**DSH React slot 工作台已实跑（2026-12-28）**：`@auto/dsh-autoeda` 已以 DSH 原生 React slot 接入 Web
客户端，侧边栏出现 **EDA 工作台**；同源 `/autoeda-wasm` 路由提供 Worker、WASM 与 8051 样例。真实 DSH Web
0.4.0-rc.1 + 无头 Chrome 冒烟 PASS：8/8 `kimath` 自测、8051 解析 15,893 节点、拖拽端点后
`SEG::Intersect` 从 `[85,72]` / 距离 0 变为无交点 / 距离 53。截图见
[`workbench.png`](docs/wasm-milestones/2026-12-28-dsh-slot/workbench.png)，完整记录见
[`docs/wasm-milestones/2026-12-28-dsh-slot/`](docs/wasm-milestones/2026-12-28-dsh-slot/README.md)。

**Issue #2：WASM 构建与预构建交付骨架（2026-12-28）**：新增独立 `autoeda-engine/` 模块与
`autoeda_engine.wasm` 预构建。Emscripten 固定 `7.0.5`、KiCad 固定 `10.0.5`，两者由
`autoeda-engine/versions.json` 声明并在 preflight 中与真实工具链/子模块核对；Emscripten 版本号只作声明，
不编入 WASM 二进制。`node autoeda-engine\build\build.mjs --clean --publish` 一条命令重建并发布到
`dsh-autoeda/prebuilt/autoeda-engine/`，DSH 同源路由提供 `autoeda_engine.js` / `.wasm` / `versions.json`，
React 工作台启动时读取并严格核对 `engine 0.1.0` 等声明。原有 `kicad-wasm` M0/M1 预构建也已随包提交到
`dsh-autoeda/prebuilt/kicad-wasm/`（用 `powershell -ExecutionPolicy Bypass -File kicad-wasm\build\build.ps1 -Publish`
刷新），因此 `npm pack` 解包后的插件不依赖仓库 checkout 即可加载 Worker/WASM。GPL-3.0-or-later 文本、
KiCad 第三方许可声明与 Emscripten 许可随包交付。
证据见 [`docs/wasm-milestones/2026-12-28-wasm-build/`](docs/wasm-milestones/2026-12-28-wasm-build/README.md)。

**Issue #3：真实 KiCad 文档对象与统一命令总线（2026-12-28）**：`autoeda_engine.wasm`（160,645 B）新增
`ae_command_json()` 统一 JSON 命令信封与 `engine.info` / `document.create` / `document.get` /
`document.set` 命令。Worker 懒加载引擎，在 Web Worker 中实例化 KiCad `TITLE_BLOCK` + `PAGE_INFO`，
完成标题、日期、版本、公司、注释、纸张与方向读写；非法更新返回统一 `error` 信封并保持原有状态。
`kicad_wasm.wasm` 保持 M0/M1 诊断用途不变；`kicad-source/` 上游零改动，新代码仅位于
`autoeda-engine/src/api/` 与 `autoeda-engine/src/compat/`。真实 DSH `0.4.0-rc.1` Web profile +
无头 Chrome 冒烟 **PASS（exit 0）**，证据见
[`docs/wasm-milestones/2026-12-28-autoeda-engine/`](docs/wasm-milestones/2026-12-28-autoeda-engine/README.md)。

本机查看：

```powershell
# 1) DSH Web 工作台：插件包已含 kicad-wasm 预构建，直接启动 Web profile
$env:DSH_HOME = 'D:\dsh\dsh-data'
dsh plugin --profile web add .\dsh-autoeda   # 已接入可跳过
dsh --profile web --no-open --port 8780
# 打开终端打印的带 token URL → 点击侧边栏「EDA 工作台」

# 2) 独立的 M1 诊断页（不经 DSH）
node kicad-wasm\build\serve.mjs 8765
# 浏览器打开 http://localhost:8765/kicad-wasm/web/?auto=1
```

DSH 工作台目前也只承载 M0 解析器与 M1 几何切片（尚无原理图绘制、ERC/DRC、PCB/封装/Gerber 或
three.js 3D）；后续里程碑索引见
[`docs/wasm-milestones/`](docs/wasm-milestones/README.md)，构建细节见 [`kicad-wasm/README.md`](kicad-wasm/README.md)。

## 已接入的 5 个 DSH 工具

| 工具 | 能力 |
| --- | --- |
| `kicad_doctor` | 检查 `kicad-cli`、符号库目录和 Python sidecar |
| `kicad_search_symbols` | 在本地 KiCad 符号库检索可用的 `Library:Symbol` |
| `kicad_generate_schematic` | 由设计 JSON 生成 `.kicad_sch` + `.kicad_pro`，自动布局、添加电源符号/网络标签/`PWR_FLAG`，并默认执行 ERC；`progressive:true` 时四阶段快照并自动刷新 KiCad 窗口 |
| `kicad_validate_schematic` | 对已有原理图执行 ERC，并返回解析后的电气网表 |
| `kicad_export_schematic` | 导出 SVG/PDF、KiCad 网表、BOM CSV 与 ERC JSON |

渐进生成没有新增第 6 个工具，而是 `kicad_generate_schematic` 的可选参数：

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `progressive` | `false` | `true` 启用四阶段完整快照、NDJSON 阶段事件和自动刷新；`false` 为经典单次写文件 |
| `stage_delay_ms` | `1000` | 每个快照发布后的停顿（`0..10000` ms），给观察者看清当前阶段的时间 |
| `refresh_kicad` | `true` | 渐进模式下每阶段让已打开目标文件的 `eeschema` 重新加载（仅 Windows 可用） |
| `open_kicad` | `true` | 尚无匹配窗口时，是否用第一阶段快照启动 `eeschema.exe` |

插件入口是 `dsh-autoeda/lib/index.js`（纯 ESM、无 npm 依赖）。它通过
`python -u -m autoeda <action>` 启动仅依赖 Python 标准库的 sidecar，与 KiCad 的 `kicad-cli`
和符号库交互。所有文件写入都限制在 DSH 会话工作目录内。

## 快速开始

### 环境要求

- KiCad 8 或更高（本仓库在 KiCad 10.0.5 上验证），且本机有 `kicad-cli` 与符号库
- Python 3.10+
- DeepSeek Harness `>= 0.4.0-rc.1 < 0.5.0`，以及 DSH 要求的 Node 版本
  （`^24.22.3 || >=26.13.1`）
- 跑测试时另需 pytest 与 Node 20+

### 获取仓库

```powershell
git clone --recurse-submodules https://github.com/Denny-Hu/auto.git
cd auto
```

如果已克隆但未初始化子模块：

```powershell
git submodule update --init --recursive
```

### 安装到 DSH profile

在仓库根目录执行（下面以 `web` profile 为例）：

```powershell
dsh plugin --profile web add ./dsh-autoeda
dsh --profile web --dump-config
```

`--dump-config` 中应出现 `# == @auto/dsh-autoeda` 层和 `autoeda-kicad` 插件行。之后在 DSH 会话中
可让 Agent 先调用 `kicad_doctor`，再按需求调用符号检索、生成、ERC 校验和导出工具。

### 直接运行 Python sidecar

```powershell
$env:PYTHONPATH = (Resolve-Path .\dsh-autoeda\python).Path
'{}' | python -m autoeda doctor
```

`dsh-autoeda/examples/led_3v3.json` 是可直接生成并通过 ERC 的 3.3V LED 指示灯示例；
`dsh-autoeda/examples/8051_min_system.json` 是 15 器件、39 网络的 51 单片机（P8051AH）最小系统示例。

## 渐进生成 + KiCad 自动刷新

用 `kicad_generate_schematic`（或 CLI 的 `generate_progressive`）对 8051 最小系统演示：

```json
{
  "design": { "…": "见 dsh-autoeda/examples/8051_min_system.json" },
  "output": "autoeda-out/8051_min_system.kicad_sch",
  "verify": true,
  "progressive": true,
  "stage_delay_ms": 2500,
  "refresh_kicad": true,
  "open_kicad": true
}
```

| 阶段 | 快照内容 |
| --- | --- |
| 1 `design_loaded` | 空图纸、纸张尺寸与标题栏 |
| 2 `symbols_placed` | 全部普通器件已摆放，尚未连线 |
| 3 `nets_connected` | 网络标签、电源符号与短导线已生成 |
| 4 `power_flags_added` | `PWR_FLAG` 补齐，得到最终完整原理图 |

- 每个阶段固定顺序：原子写入完整 `.kicad_sch` → 重新解析验证 → KiCad「放弃变更」重载 → 输出 `stage`
  事件 → 按 `stage_delay_ms` 停顿。
- `kicad-cli` ERC 只对最后一个快照执行一次。
- sidecar 的 `generate_progressive` 是唯一的流式 action：stdout 为 NDJSON（`phase` / `stage` /
  `completed` / `error`）；其余 action 仍是「stdin 一个 JSON、stdout 一个 JSON」。
- 与 stdout 相同的完整事件流自动保存到 `<输出文件名>.progress.jsonl`。
- Windows 下按**规范化完整路径**精确匹配 `eeschema.exe` 窗口，并按本地化菜单/按钮**文字标签**找到
  「放弃变更 / Revert」与确认按钮；窗口有未保存修改（标题带 `*`）、已有模态框、多个匹配窗口或标签
  不认识时安全跳过并返回结构化状态，不会强制刷新或丢失手工改动。
- 刷新是否真的发生要看返回值中的 `refresh_summary`（`refreshed_count`、`failed_count`、`timeline`）
  或各阶段 `refresh.status`；单个阶段刷新失败不会阻止后续快照与最终 ERC。
- 自动刷新目前仅 Windows。非 Windows 或不需要接触 GUI 时设 `refresh_kicad:false`，仍可使用渐进
  快照与 NDJSON 事件。

## 测试

```powershell
# Python 引擎（ERC/导出断言需要本机 KiCad）
python -m pytest dsh-autoeda/tests/test_autoeda.py -q

# DSH 插件与工具注册/调用
Push-Location dsh-autoeda
node --test tests/plugin.test.mjs
Pop-Location

# 浏览器内 KiCad WASM（M0/M1；需 Emscripten 与 kicad-source 子模块）
powershell -ExecutionPolicy Bypass -File kicad-wasm\build\build.ps1 -Clean
powershell -ExecutionPolicy Bypass -File kicad-wasm\build\build.ps1 -Publish   # 同步 dsh-autoeda/prebuilt/kicad-wasm/
node kicad-wasm\build\smoke-node.mjs
node kicad-wasm\build\smoke-geometry.mjs
node kicad-wasm\build\serve.mjs 8765   # 另开终端保持运行
node kicad-wasm\build\browser-smoke-m1.mjs

# 独立 autoeda_engine WASM：版本 preflight、干净构建/发布、产物冒烟
node --test autoeda-engine\tests\preflight.test.mjs
node autoeda-engine\build\build.mjs --clean --publish
node autoeda-engine\build\smoke-node.mjs
node autoeda-engine\build\smoke-node.mjs --prebuilt

# DSH Web React slot 冒烟（需运行中的 DSH Web 与带 token URL；不要把 token 写进仓库）
node dsh-autoeda\tests\dsh-workbench-smoke.mjs $url
```

提交前的本机验证结果：

- Python：**46 passed**
- Node 插件：**19 passed**（新增 `prebuilt/kicad-wasm` 自包含资源、`AUTOEDA_WASM_DIR` 覆盖、路由
  503/headers、`engine 0.1.0` 严格核对，以及 `npm pack` 解包后无 checkout 的端到端路由测试）
- `autoeda-engine` preflight：**3 passed**；`build.mjs --clean --publish` PASS；`smoke-node.mjs` 与
  `smoke-node.mjs --prebuilt` 均 PASS（WASM 160,645 B、ABI 1、KiCad `SEG::Distance` 25/25、
  `engine.info` 与 `document.create/set/get` 信封、失败原子性、Emscripten `7.0.5` 字符串不在 WASM
  中、三份许可文件随包）
- `kicad-wasm` 预构建交付：`build.ps1 -Publish` 实测 PASS（`kicad_wasm.js` 13,022 B /
  `kicad_wasm.wasm` 291,866 B 与 8051 样例再发布后哈希不变）；`npm pack` 解包的插件在无
  `kicad-wasm/` checkout 时仍可通过同源路由返回 `kicad_wasm.js/.wasm`、`sample.kicad_sch`、
  `autoeda_engine.wasm` 与 `versions.json`
- 真实 DSH `0.4.0-rc.1` + 临时 `DSH_HOME` + 便携 Node `24.24.0`：`dsh plugin add` 与
  `--dump-config` 成功；真实 Cordis 挂载后 5 个工具全部注册，`kicad_doctor` 返回
  `kicad-cli 10.0.5` 和 223 个符号库，卸载后注册工具数从 5 降为 0
- 示例电路 `led_3v3.json`：KiCad ERC 0 error / 0 warning
- 示例电路 `8051_min_system.json`：15 器件、39 网络，KiCad ERC 0 error / 0 warning
- `kicad-wasm` M0（Emscripten 7.0.5）：`kicad_wasm.js` 12,614 B + `kicad_wasm.wasm` 251,060 B；
  Node 解析往返 `roundtrip: PASS`（约 25 ms）；无头 Chrome + Web Worker `browser smoke: PASS`
- `kicad-wasm` M1：`kicad_wasm.js` 13,022 B + `kicad_wasm.wasm` 291,866 B；8/8 `kimath` 自测 PASS；
  Node 几何烟测与真实无头 Chrome 指针拖动 PASS（`hit [85,72] → null`、`distance 0 → 53`）
- DSH Web 原生 React slot（2026-12-28）：真实 DSH `0.4.0-rc.1` Web profile（`127.0.0.1:8780`）+
  无头 Chrome 冒烟 **PASS（exit 0）**；侧边栏 `EDA 工作台` 挂载、同源 Worker/WASM 加载、8/8
  `kimath` 自测、8051 样例 15,893 节点解析、拖拽几何变化全部通过；原始输出与截图见
  [`docs/wasm-milestones/2026-12-28-dsh-slot/`](docs/wasm-milestones/2026-12-28-dsh-slot/README.md)
- Issue #2 DSH Web 工作台声明核对（2026-12-28）：真实 DSH `0.4.0-rc.1` Web profile + 无头 Chrome
  冒烟 **PASS（exit 0）**；工作台读取 `/autoeda-wasm/versions.json`，页面显示
  `Emscripten 7.0.5 / KiCad 10.0.5 / engine 0.1.0 / ABI 1`，M0/M1 回归保持通过；原始输出与截图见
  [`docs/wasm-milestones/2026-12-28-wasm-build/`](docs/wasm-milestones/2026-12-28-wasm-build/README.md)
- Issue #3 DSH Web + Worker + `autoeda_engine.wasm`（2026-12-28）：真实 DSH `0.4.0-rc.1` Web
  profile + 无头 Chrome 冒烟 **PASS（exit 0）**；Worker 懒加载独立引擎并读写真实 KiCad
  `TITLE_BLOCK + PAGE_INFO`（`8051 最小系统`、A4 横向、两个 comments），未知命令返回统一
  `unknown_command` 失败信封，React 文档卡片与 M0/M1 拖拽回归均通过；原始输出与截图见
  [`docs/wasm-milestones/2026-12-28-autoeda-engine/`](docs/wasm-milestones/2026-12-28-autoeda-engine/README.md)
- 渐进生成真实演示（KiCad 10.0.5，`eeschema.exe` PID `1564`，HWND `1643982`）：8051 最小系统
  4 个阶段全部 `refreshed`（4 次 Revert 整图重载），最终 ERC 0 error / 0 warning，耗时约 38.2 s；
  四阶段真实窗口截图拼版见 `autoeda-out/progressive-stage-contact-sheet.png`（运行产物，已忽略）；
  原始事件流、逐事件时间线与截图归档在 [`docs/demo-runs/2026-12-27-8051-progressive/`](docs/demo-runs/2026-12-27-8051-progressive/README.md)

验证边界：已验证插件加载、工具注册、真实 KiCad 工具执行，以及 Windows 上对真实 `eeschema.exe`
窗口的四阶段刷新；浏览器端已验证 M0 解析器、M1 几何切片、DSH React slot/Worker/双 WASM 链路，
以及 `autoeda_engine` 对真实 KiCad `TITLE_BLOCK + PAGE_INFO` 的读写与错误信封。当前文档对象不等于
完整 Eeschema `SCHEMATIC` / `SCH_SCREEN`，尚未接入原理图序列化、ERC/DRC、PCB/封装/Gerber 或
three.js 3D。未使用真实 LLM 凭据运行“模型自行发起完整工具调用”的会话，未实现逐导线动画、
PCB 自动布局布线或电路仿真。

## 许可与第三方代码

- `dsh-autoeda/` 采用 MIT 许可，部分 Python 模块复用自 MIT 许可的
  [`LuYanFCP/dsh-kicad`](https://github.com/LuYanFCP/dsh-kicad)，来源与改动见
  `dsh-autoeda/THIRD_PARTY_NOTICES.md`。
- DeepSeek Harness：MIT；KiCad：GPL-3.0-or-later。二者通过 git 子模块引用，许可文本保留在各自目录中。
- `dsh-autoeda/prebuilt/autoeda-engine/autoeda_engine.wasm` / `autoeda_engine.js` 是由 KiCad 10.0.5 C++
  编译的预构建产物，按 **GPL-3.0-or-later** 分发；包内同时附带
  `LICENSE-GPL-3.0-or-later`、`THIRD_PARTY_LICENSES.md` 与 `LICENSE-EMSCRIPTEN`。
- `dsh-autoeda/prebuilt/kicad-wasm/dist/kicad_wasm.js` 与 `kicad_wasm.wasm` 同样是由 KiCad 10.0.5 C++
  源码（`libs/sexpr`、`libs/kimath`）编译的预构建衍生品，按 **GPL-3.0-or-later** 分发；包内附带
  `prebuilt/kicad-wasm/LICENSE-GPL-3.0-or-later`，对应源码为 `kicad-wasm/` 与 `kicad-source/` 子模块。

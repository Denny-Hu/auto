# dsh-autoeda — DeepSeek Harness × KiCad 原理图自动设计

`@auto/dsh-autoeda` 是一个面向 **DeepSeek Harness (DSH) ≥ 0.4** 的原生插件包（bundle）。它把 KiCad 的
`kicad-cli`、符号库和原理图文件格式接到 DSH 的工具系统上，让模型可以按「设计 JSON → 生成 `.kicad_sch` →
ERC 校验 → 导出」的闭环自动设计原理图。

- 插件本体：`lib/index.js`（纯 ESM，无 npm 依赖，导出 Cordis 的 `name` / `inject` / `apply`）
- 硬件引擎：`python/autoeda/`（仅用 Python 标准库）
- 外部依赖：本机安装的 KiCad（`kicad-cli` + 符号库）

## 工作原理

```
DSH 会话 (Agent)
   │  ctx.tools.register(...)  ── 5 个 kicad_* 工具
   ▼
lib/index.js  (Cordis 插件, 注入 tools + workingDirectory)
   │  spawn: python -u -m autoeda <action>   (stdin: 1 个 JSON, stdout: 1 个 JSON)
   ▼
python/autoeda/cli.py  →  design / schematic / symbols / geometry / routing / netlist …
   │  subprocess
   ▼
kicad-cli (erc / export / netlist …)  +  KiCad 符号库 (*.kicad_sym)
   ▼
<工作目录>/autoeda-out/*.kicad_sch | .kicad_pro | .svg | .pdf | .xml | .net | .csv | -erc.json
```

所有文件写入都被限制在 DSH 会话的工作目录（`workingDirectory`）内：相对路径按工作目录解析，`..`
或绝对路径一旦逃出工作目录就会被拒绝（`invalid_request`）。

## 目录

```
dsh-autoeda/
├─ package.json            # name=@auto/dsh-autoeda, dsh.bundle.patch, engines.dsh
├─ cordis.patch.yml        # bundle 配置层：插入 id=autoeda-kicad 的插件行
├─ lib/index.js            # Cordis 插件：注册 5 个 kicad_* 工具，spawn Python sidecar
├─ python/autoeda/         # 无第三方依赖的 Python 引擎（CLI + 设计/原理图/符号库/网表/ERC/导出）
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

## 5 个工具

| 工具 | 作用 | 主要参数 |
| --- | --- | --- |
| `kicad_doctor` | 检查工具链：`kicad-cli` 版本/路径、符号库目录与数量、Python sidecar 版本 | 无 |
| `kicad_search_symbols` | 在本机 KiCad 符号库中检索可用的 `Library:Symbol` | `query`（必填）、`library`、`limit`（1–100，默认 15） |
| `kicad_generate_schematic` | 由设计 JSON 生成真实的 `.kicad_sch` + `.kicad_pro`，自动网格布局、网络标签/电源符号连线、为电源轨自动加 `PWR_FLAG`，默认跑 ERC | `design`（必填）、`output`（默认 `autoeda-out/schematic.kicad_sch`）、`verify`（默认 `true`） |
| `kicad_validate_schematic` | 对已有 `.kicad_sch` 跑 ERC 并导出电气网表，返回违规明细与解析后的网络（哪个脚落在哪个网络） | `schematic`（必填）、`severity`（`all`/`error`/`warning`） |
| `kicad_export_schematic` | 导出评审/制造产物：`svg`、`svg_bw`、`pdf`、`netlist_xml`、`netlist_sexpr`、`bom`（CSV）、`erc`（JSON） | `schematic`（必填）、`output_dir`（默认 `autoeda-out/exports`）、`formats`（默认 `["svg","pdf","netlist_xml"]`） |

工具的 `execute(args, exec)` 会把 `exec.signal` 透传给 Python 子进程（取消时 kill），并通过
`ctx.workingDirectory.ensure(exec.agent, exec.signal)` 解析会话工作目录。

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

协议：每个 action 从 **stdin 读 1 个 JSON 对象**，向 **stdout 写恰好 1 个 JSON 对象**；成功退出码 0，
失败退出码 1。

```jsonc
// 成功
{ "ok": true, "result": { /* action 相关 */ } }
// 失败
{ "ok": false, "error": { "type": "design_error", "message": "…" } }
```

| action | 请求字段 | 说明 |
| --- | --- | --- |
| `doctor` | — | 工具链自检 |
| `search_symbols` | `query`, `library?`, `limit?` | 检索符号 |
| `generate` | `design`, `workdir?`, `output?`, `verify?` | 生成原理图（+ ERC） |
| `validate` | `schematic`, `workdir?`, `severity?` | ERC + 网表 |
| `export` | `schematic`, `workdir?`, `output_dir?`, `formats?` | 导出产物 |

`workdir` 省略时为当前目录；`schematic`、`output`、`output_dir` 等路径都必须落在 `workdir` 内。
错误 `type` 取值：`invalid_request`、`design_error`、`library_error`、`kicad_error`、`schematic_error`、
`internal_error`。

`generate` 成功返回的关键字段：`schematic`、`project`（相对 `workdir` 的路径）、`paper`、`title`、
`components`（位号/`lib_id`/值/封装/坐标）、`placements`（`placed_by`: `given` 或 `grid`）、`nets`、
`power_flags`、`counts`、`power_nets`，以及 `erc`、`erc_passed`（或 `erc_skipped`）。

`validate` 返回：`passed`、`erc`（`counts`、`by_type`、`violations`…）、`netlist`（`components` 与
`nets: [{name, nodes: ["R1.1", …]}]`）。

`export` 返回：`output_dir` 与 `files`（按 `formats` 键给出相对路径；`netlist_xml` / `bom` / `erc`
附带 `nets` / `components` / `rows` / `passed` 等摘要）。

## 已验证的事实（本机 Windows 11）

- Python 侧：`python -m pytest dsh-autoeda/tests/test_autoeda.py -q` → **26 passed**。覆盖设计校验、
  生成、KiCad 10.0.5 ERC（`+3V3` / `GND` / `LED_A` 零 error 零 warning）、网表核对
  （`+3V3: J1.1,R1.1`；`/LED_A: D1.2,R1.2`；`GND: D1.1,J1.2`）、SVG/PDF/XML 网表/BOM 导出、
  CLI 成功与错误协议、路径穿越拒绝、自动换大图纸/显式 A4 溢出报错。
- Node 侧：`node --test tests/plugin.test.mjs` → **7 passed**。覆盖 Cordis 导出形状、5 个工具的
  DSH 兼容 JSON Schema、经注册工具走通 search → generate → validate → export、非法路径/非法符号/
  非法引脚报错。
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
- `svg_to_png`（上游辅助函数）需要 `inkscape` / `rsvg-convert` / `magick` / `resvg` 之一；本机未安装，
  所以预览走 PDF 渲染，不影响插件与 CLI 功能。
- 未用真实 LLM 凭据跑"模型自动调用本插件"的完整会话（需要凭据，本仓库不包含也不读取）；已验证的
  是插件加载、工具注册与工具执行链路。

## 测试

```powershell
# Python 引擎（需要本机 KiCad 才能跑 ERC/导出相关断言）
python -m pytest dsh-autoeda/tests/test_autoeda.py -q

# DSH 插件（需要 python + 本机 KiCad 符号库）
cd dsh-autoeda
node --test tests/plugin.test.mjs
```

## 第三方代码

`python/autoeda/` 中 `sexpr.py`、`geometry.py`、`symbols.py`、`routing.py`、`simmodels.py`、
`schematic.py`、`kicad_cli.py`、`netlist.py` 复用自 MIT 许可的
[LuYanFCP/dsh-kicad](https://github.com/LuYanFCP/dsh-kicad)（commit
`e0f1d21a5de694eed1a9571f6440692543dc5970`）；`kicad_cli.py` 做了少量改动。详见
`THIRD_PARTY_NOTICES.md` 与 `LICENSE`。DeepSeek Harness（MIT）与 KiCad（GPL-3.0-or-later）以
git 子模块形式引用，本包不复制它们的源码；运行期调用本机安装的 `kicad-cli` 与符号库。

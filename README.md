# auto — DeepSeek Harness × KiCad 自动原理图设计

本仓库把 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）与
[KiCad](https://github.com/KiCad/kicad-source-mirror) 固定到可复现版本，并通过原生 DSH 插件
`@auto/dsh-autoeda` 把 KiCad 原理图能力接入 DSH 工具系统。模型可以按下面的闭环自动设计原理图：

```text
设计 JSON → 生成真实 .kicad_sch + .kicad_pro → KiCad ERC → 网表 / SVG / PDF / BOM 导出
```

当前范围是**原理图自动设计**，不包括 PCB 布局布线与电路仿真。

## 固定版本

| 组件 | 位置 | 版本 / 提交 |
| --- | --- | --- |
| DeepSeek Harness | `deepseek-harness/`（git 子模块） | `dsh-v0.4.0-rc.1`，`a27af8b2726eccfcbdbffc1c79b5100248bb81bc` |
| KiCad 源码镜像 | `kicad-source/`（git 子模块） | `10.0.5`，`18fb9289ff0efdca53c0352ed81a0973f0a6b58c` |
| DSH × KiCad 插件 | `dsh-autoeda/` | `@auto/dsh-autoeda` 0.1.0 |

两个上游都以子模块引用，不改写其源码。插件运行期调用本机已安装的 `kicad-cli` 和 KiCad 符号库，
不会从 `kicad-source/` 重新编译 KiCad。

## 目录

```text
auto/
├─ deepseek-harness/   # DeepSeek Harness 上游源码（子模块）
├─ kicad-source/       # KiCad 10.0.5 源码镜像（子模块）
├─ dsh-autoeda/        # 原生 DSH 插件 + Python 硬件引擎 + 测试 + 详细文档
├─ docs/               # 生成链路与实时预览边界总结
├─ .gitmodules
├─ .gitignore
└─ README.md
```

详细架构、设计 JSON 字段、工具参数、CLI 协议和验证记录见
[`dsh-autoeda/README.md`](dsh-autoeda/README.md)；批处理生成链路与非实时预览边界见
[`docs/schematic-generation-summary.md`](docs/schematic-generation-summary.md)。

## 已接入的 5 个 DSH 工具

| 工具 | 能力 |
| --- | --- |
| `kicad_doctor` | 检查 `kicad-cli`、符号库目录和 Python sidecar |
| `kicad_search_symbols` | 在本地 KiCad 符号库检索可用的 `Library:Symbol` |
| `kicad_generate_schematic` | 由设计 JSON 生成 `.kicad_sch` + `.kicad_pro`，自动布局、添加电源符号/网络标签/`PWR_FLAG`，并默认执行 ERC |
| `kicad_validate_schematic` | 对已有原理图执行 ERC，并返回解析后的电气网表 |
| `kicad_export_schematic` | 导出 SVG/PDF、KiCad 网表、BOM CSV 与 ERC JSON |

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

## 测试

```powershell
# Python 引擎（ERC/导出断言需要本机 KiCad）
python -m pytest dsh-autoeda/tests/test_autoeda.py -q

# DSH 插件与工具注册/调用
Push-Location dsh-autoeda
node --test tests/plugin.test.mjs
Pop-Location
```

提交前的本机验证结果：

- Python：**26 passed**
- Node 插件：**7 passed**
- 真实 DSH `0.4.0-rc.1` + 临时 `DSH_HOME` + 便携 Node `24.24.0`：`dsh plugin add` 与
  `--dump-config` 成功；真实 Cordis 挂载后 5 个工具全部注册，`kicad_doctor` 返回
  `kicad-cli 10.0.5` 和 223 个符号库，卸载后注册工具数从 5 降为 0
- 示例电路 `led_3v3.json`：KiCad ERC 0 error / 0 warning
- 示例电路 `8051_min_system.json`：15 器件、39 网络，KiCad ERC 0 error / 0 warning

验证边界：已验证插件加载、工具注册和真实 KiCad 工具执行；未使用真实 LLM 凭据运行“模型自行发起
完整工具调用”的会话，也未实现 PCB 自动布局布线。

## 许可与第三方代码

- `dsh-autoeda/` 采用 MIT 许可，部分 Python 模块复用自 MIT 许可的
  [`LuYanFCP/dsh-kicad`](https://github.com/LuYanFCP/dsh-kicad)，来源与改动见
  `dsh-autoeda/THIRD_PARTY_NOTICES.md`。
- DeepSeek Harness：MIT；KiCad：GPL-3.0-or-later。二者通过 git 子模块引用，许可文本保留在各自目录中。

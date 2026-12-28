# Issue #3：独立 WASM 引擎模块 autoeda_engine

日期：2026-12-28  
状态：**PASS（已实跑）**  
Issue：[#3 独立 WASM 引擎模块 autoeda_engine](https://github.com/Denny-Hu/auto/issues/3)  
前序里程碑：[Issue #2 WASM 构建与预构建交付骨架](../2026-12-28-wasm-build/README.md)

## 目标与验收映射

本里程碑把 `autoeda_engine.wasm` 从“可构建的探针骨架”推进到“浏览器 Worker 可调用的真实 KiCad 文档对象命令总线”。`kicad_wasm.wasm` 保持原有 M0/M1 诊断用途，不扩展；`kicad-source/` 上游源码保持零改动。

| 验收项 | 实现与证据 |
| --- | --- |
| `autoeda_engine.wasm` + loader 是独立构建目标/产物，`kicad_wasm.wasm` 不扩展，M0/M1 回归通过 | `autoeda-engine/CMakeLists.txt` 独立目标 `autoeda_engine`；预构建 160,645 B；[`kicad-wasm-m0-node.txt`](kicad-wasm-m0-node.txt) 与 [`kicad-wasm-m1-node.txt`](kicad-wasm-m1-node.txt) 均 PASS |
| KiCad 子模块零改动，新代码只在适配层/命令接口层，兼容改动集中在 `src/compat/` | `git diff -- kicad-source kicad-wasm` 为空（两个目录均保持只读）；新增代码位于 `autoeda-engine/src/api/`、`autoeda-engine/src/compat/`；`autoeda_engine` 只把自有的 `src/compat/` 加入 include path，不引用 `kicad-wasm/src/wxshim` |
| 浏览器 Worker 用 `autoeda_engine.wasm` 实例化真实 KiCad 文档对象并读写属性 | Worker `engine.command` 懒加载 `autoeda_engine.js` → `ae_command_json` → KiCad `TITLE_BLOCK` + `PAGE_INFO`；真实 Chrome 冒烟读取到 `8051 最小系统`、A4 横向页面与两个 comments |
| 统一 JSON 命令信封支持错误返回，真实浏览器冒烟通过 | 成功/失败信封形状一致；`no.such.command` 返回 `unknown_command`，`NO_SUCH_PAPER` 返回 `invalid_field`；[`dsh-workbench-smoke.txt`](dsh-workbench-smoke.txt) 为 **PASS** |

## 架构

```text
DSH Web React main slot (lib/client.js)
  └─ Worker RPC: { id, cmd: "engine.command", request: { id, cmd, ...payload } }
      └─ lib/autoeda-worker.js  (lazy getEngineModule)
          └─ autoeda_engine.js + autoeda_engine.wasm
              └─ ae_command_json()  (src/api/command_bus.cpp)
                  ├─ TITLE_BLOCK  ← kicad-source/include/title_block.h
                  └─ PAGE_INFO    ← kicad-source/common/page_info.cpp
```

- `autoeda_engine.wasm` 与 `kicad_wasm.wasm` 并存。后者的 M0（S-expression 解析）与 M1（kimath 几何）仍由 Worker 的既有处理器执行；`autoeda_engine` 只在第一次收到 `engine.command` 时加载。
- 新 C++ 逻辑没有写进 KiCad 上游任何 `.cpp`。wxBase/stream 的最小 headless 兼容层集中在 `autoeda-engine/src/compat/`：`wx/defs.h`、`wx/debug.h`、`wx/log.h`、`wx/filename.h`、`wx/file.h`、`wx/ffile.h`、`wx/string.h`、`config.h` 从 `kicad-wasm/src/wxshim` 只读 fork（逐字复制，仅改头部注释与日志组件名），`wx/arrstr.h` 增加 `TITLE_BLOCK` 需要的 `Add(str, count)` 重载，`wx/stream.h`/`ae_wx_prelude.h`/`compat.cpp` 为引擎自有；`autoeda_engine` 构建不再引用 `kicad-wasm/`，两个模块的兼容层各自独立演进。详见 `autoeda-engine/src/compat/README.md`。
- `autoeda-engine/src/compat/compat.cpp` 提供 `TITLE_BLOCK::Format` 的链接占位与 `Mm2mils` / `Mils2mm` 实现；`src/api/command_bus.cpp` 负责 JSON 校验、命令分派、原子更新和对象快照。

## 统一 JSON 命令信封

请求：

```json
{
  "id": "doc-set",
  "cmd": "document.set",
  "title": "8051 最小系统",
  "date": "2026-12-28",
  "revision": "A",
  "company": "AutoEDA x DSH",
  "comments": ["generated in browser", "KiCad TITLE_BLOCK / PAGE_INFO"],
  "paper": "A4",
  "portrait": false
}
```

成功响应：

```json
{
  "id": "doc-set",
  "cmd": "document.set",
  "ok": true,
  "result": {
    "object": "KICAD_TITLE_BLOCK",
    "title": "8051 最小系统",
    "date": "2026-12-28",
    "revision": "A",
    "company": "AutoEDA x DSH",
    "comments": ["generated in browser", "KiCad TITLE_BLOCK / PAGE_INFO"],
    "page": {
      "object": "KICAD_PAGE_INFO",
      "paper": "A4",
      "portrait": false,
      "widthMm": 297.0022,
      "heightMm": 210.0072
    }
  }
}
```

失败响应（实测）：

```json
{
  "id": "boot-unknown-command",
  "cmd": "no.such.command",
  "ok": false,
  "error": {
    "code": "unknown_command",
    "message": "unknown command: no.such.command"
  }
}
```

当前命令：

| 命令 | 行为 |
| --- | --- |
| `engine.info` | 返回 ABI、核心标识、文档对象类别与支持的命令列表 |
| `document.create` | 新建空的真实 `TITLE_BLOCK` 与 A4 横向 `PAGE_INFO`，重置旧 state |
| `document.get` | 读取当前对象快照；未创建时返回 `document_not_created` |
| `document.set` | 校验并写入 title/date/revision/company/comments/paper/portrait，返回更新后的快照 |

错误码包括 `invalid_json`、`invalid_request`、`document_not_created`、`invalid_field`、`unknown_command` 与 `internal_error`。`document.set` 在副本上完成全部校验后再提交，因此非法纸张等失败不会污染已有 state；仅更新 comments 时会保留 title/date/revision/company 与页面设置。

说明：KiCad `PAGE_INFO` 内部以 mil 存储纸张尺寸，命令总线转换为毫米输出，因此 A4 的数值为 KiCad 原生换算结果 `297.0022 × 210.0072 mm`（四舍五入后即 297 × 210 mm），而非硬编码的整数常量。

## 实跑结果

所有证据均由真实 WASM、真实 Worker、真实 DSH Web `0.4.0-rc.1` 与真实无头 Chrome 生成，没有使用 mock 引擎。

| 验证 | 命令 | 结果 | 原始记录 |
| --- | --- | --- | --- |
| 干净构建并发布预构建 | `node autoeda-engine\build\build.mjs --clean --publish` | **PASS**；`autoeda_engine.js` 10,451 B，`autoeda_engine.wasm` 160,645 B；两次干净构建 SHA-256 相同（`B5282F600C838E21C694DC263B0F67F11877C0A40DADA9D4845DB5C3212485FF`） | [`build-clean-publish.txt`](build-clean-publish.txt) |
| `dist/` WASM 烟测 | `node autoeda-engine\build\smoke-node.mjs` | **PASS**；声明、许可、ABI、真实 C++ 探针、命令信封、文档读写、错误返回与原子性全通过 | [`smoke-dist.txt`](smoke-dist.txt) |
| 预构建 WASM 烟测 | `node autoeda-engine\build\smoke-node.mjs --prebuilt` | **PASS**；与 `dist/` 相同的 160,645 B 产物 | [`smoke-prebuilt.txt`](smoke-prebuilt.txt) |
| 版本 preflight | `node --test autoeda-engine\tests\preflight.test.mjs` | **PASS**；3/3 | [`preflight-test.txt`](preflight-test.txt) |
| DSH 插件测试 | `node --test dsh-autoeda\tests\plugin.test.mjs` | **PASS**；19/19 | [`plugin-test.txt`](plugin-test.txt) |
| 旧 `kicad-wasm` M0 回归 | `node kicad-wasm\build\smoke-node.mjs` | **PASS**；8051 样例 15,893 节点，roundtrip PASS | [`kicad-wasm-m0-node.txt`](kicad-wasm-m0-node.txt) |
| 旧 `kicad-wasm` M1 回归 | `node kicad-wasm\build\smoke-geometry.mjs` | **PASS**；8/8 selfchecks 与 dynamic ABI PASS | [`kicad-wasm-m1-node.txt`](kicad-wasm-m1-node.txt) |
| Python 引擎回归 | `python -m pytest dsh-autoeda\tests\test_autoeda.py -q` | **PASS**；46 passed，1 个 `anyio` 弃用警告 | [`pytest.txt`](pytest.txt) |
| 真实 DSH Web + 无头 Chrome | `node dsh-autoeda\tests\dsh-workbench-smoke.mjs <dsh-token-url>` | **PASS**；exit 0 | [`dsh-workbench-smoke.txt`](dsh-workbench-smoke.txt)、[`workbench.png`](workbench.png) |

真实 Chrome 冒烟的页面证据：

- Worker 中 `engine.command` 依次执行 `engine.info`、`document.create`、`document.set`、`document.get`，返回 `object: KICAD_TITLE_BLOCK`、`page.object: KICAD_PAGE_INFO`、标题 `8051 最小系统`、A4 横向 `297 × 210 mm`；
- 故意发送 `no.such.command`，页面保留 `ok: false`、`error.code: unknown_command` 的失败信封并渲染为 `error envelope OK`；
- React 卡片 `#autoeda-document` 显示出引擎 ABI、文档标题、版本、公司、纸张、页面尺寸、错误码与 comments；
- 原有 M0/M1 回归同时通过：`kimath` 8/8、8051 解析 15,893 节点、鼠标拖拽后 `SEG::Intersect` 从 `[85,72]` 变为无交点、距离从 0 变为 53；
- 截图 [`workbench.png`](workbench.png)（512,625 B）中可见状态 `Worker / WASM / autoeda_engine / React slot 已连通` 与 KiCad 文档对象卡片。

## 代码审查与收尾（2026-12-28）

Issue #3 的实现先提交为 `631ad53`，随后按两轴（Standards / Spec）做了一次对照审查，修正提交叠加在其上：

- **Spec 轴**：0 项发现；四条验收标准逐条判定为满足（独立目标与产物、上游只读、Worker 读写真实 `TITLE_BLOCK + PAGE_INFO`、统一错误信封 + 真实浏览器冒烟）。
- **Standards 轴**：1 项硬性违规 + 2 项判断项，均已处理：
  1. 兼容层此前被拆成两半：`src/compat/` 只有 `wx/arrstr.h` 与 `wx/stream.h`，其余 wxBase 头文件仍从 `kicad-wasm/src/wxshim` 解析，与“兼容替身集中在 `src/compat/`”的文档约定不符。修正：把实际用到的 `config.h`、`wx/defs.h`、`wx/debug.h`、`wx/log.h`、`wx/filename.h`、`wx/file.h`、`wx/ffile.h`、`wx/string.h` 只读 fork 到 `autoeda-engine/src/compat/`（逐字复制，仅改头部注释与日志组件名），`CMakeLists.txt` 删除 `../kicad-wasm/src/wxshim` include path；`autoeda_engine` 构建不再读取 `kicad-wasm/`，`kicad-wasm/src/wxshim` 本身零改动。分工与来源见 `autoeda-engine/src/compat/README.md`。
  2. `document.get` / `document.set` 的 `document_not_created` 前置检查重复：抽出 `requireDocument()` 帮助函数，错误码与消息格式只保留一处。
  3. React 客户端对 `engineDocument.page` 的空值判断重复：提取局部变量 `enginePage`。
- 修正后重新执行干净构建与下表全部验证：`autoeda_engine.wasm` 160,645 B、`autoeda_engine.js` 10,451 B，WASM SHA-256 `B5282F600C838E21C694DC263B0F67F11877C0A40DADA9D4845DB5C3212485FF`，两次干净构建哈希一致；原有 M0/M1 回归、插件测试与真实 DSH Web + 无头 Chrome 冒烟继续通过。

## 边界与后续

- 当前“真实 KiCad 文档对象”准确指 KiCad `TITLE_BLOCK` 与 `PAGE_INFO`（标题栏与纸张信息），**不是**完整的 Eeschema `SCHEMATIC` / `SCH_SCREEN`，也不包含符号、导线、网络或 ERC 执行。
- `autoeda_engine` 目前每个 Worker 实例维护一个内存中的文档元数据对象，尚未实现 `.kicad_sch` 序列化/反序列化。
- DSH Web 工作台仍由 `kicad_wasm.wasm` 承载既有 M0/M1 诊断；`autoeda_engine.wasm` 已作为独立第二模块懒加载并接通文档命令，两者边界清楚。后续再把图元/原理图模型迁入该引擎。
- 本轮未提供 PCB/DRC/封装/Gerber 或 three.js 3D；这些能力仍属于后续里程碑。
- 构建时 CMake `4.2.0-rc1` 会输出一条不支持 Emscripten shared libraries 的警告；本目标是普通 JS/WASM 可执行产物，不依赖 shared library，构建实际 exit 0。

## 复现入口

```powershell
# 1. 干净构建、核对版本并发布预构建
node autoeda-engine\build\build.mjs --clean --publish

# 2. Node 烟测与回归
node autoeda-engine\build\smoke-node.mjs
node autoeda-engine\build\smoke-node.mjs --prebuilt
node --test autoeda-engine\tests\preflight.test.mjs
node --test dsh-autoeda\tests\plugin.test.mjs
node kicad-wasm\build\smoke-node.mjs
node kicad-wasm\build\smoke-geometry.mjs
python -m pytest dsh-autoeda\tests\test_autoeda.py -q

# 3. 启动真实 DSH Web（终端会打印一次性 token URL；不要写入仓库）
$env:DSH_HOME = 'D:\dsh\dsh-data'
dsh --profile web --no-open --port 8780

# 4. 无头 Chrome 端到端冒烟
node dsh-autoeda\tests\dsh-workbench-smoke.mjs $url
```
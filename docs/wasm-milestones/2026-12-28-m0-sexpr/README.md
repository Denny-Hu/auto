# M0：KiCad `libs/sexpr` 在 WASM 中解析并往返真实 `.kicad_sch`

日期：2026-12-28
状态：**PASS（已实跑）**
对应决策：[ADR 0001](../../adr/0001-kicad-cpp-wasm-in-browser.md)、[ADR 0003](../../adr/0003-headless-kicad-core-wxbase-wasm.md)、[ADR 0005](../../adr/0005-browser-worker-single-engine-truth.md)

## 目标

把 KiCad 10.0.5 自己的 C++ S-expression 解析器经 Emscripten 编进 WASM，放进浏览器 Web Worker，
用它解析 8051 最小系统的真实 `.kicad_sch`，再调用 KiCad 自己的 `SEXPR::AsString()` 做一次
“解析 → 格式化 → 再解析”往返。通过这个最小切片验证四件事：

1. 上游 KiCad C++ 能不改源码地进入 Emscripten/WASM 工具链；
2. 无 GUI 的 wxBase 替身（`wxshim`）足以支撑第一批 KiCad 源文件；
3. 浏览器 Web Worker 里能真实加载并执行 WASM；
4. C ABI + JSON 命令总线可以作为后续引擎的稳定接缝。

## 实现内容

- 构建：`kicad-wasm/CMakeLists.txt` + `kicad-wasm/build/build.ps1`
  - 编译器：Emscripten 7.0.5（`C:\work\emsdk`）
  - 源文件：`kicad-source/libs/sexpr/sexpr.cpp`、`sexpr_parser.cpp`（上游原样）
  - 单线程 WASM（无 `-pthread`），Worker 为唯一引擎实例（ADR 0005）
- wxshim：`kicad-wasm/src/wxshim/wx/`
  - 只用 `std::string`（UTF-8）实现 `wxString`，以及本切片路径触及的 `wxFile` / `wxFFile` /
    `wxFileName` / `wxArrayString` / `wxASSERT` 最小替身
  - 无 wx GUI 代码
- C ABI：`kicad-wasm/src/api/sexpr_api.cpp`
  - `kw_sexpr_parse` / `kw_sexpr_stats_json` / `kw_sexpr_dump` / `kw_sexpr_release`
- Web Worker 总线：`kicad-wasm/web/worker.js`
  - 命令：`ping`、`sexpr.parse`
  - 消息：`{ id, cmd, ...payload }` → `{ id, ok, result | error }`
  - Emscripten glue 在 `dist/`、Worker 在 `web/`，显式 `locateFile` 到 `../dist/`
- 输入夹具：`kicad-wasm/samples/8051_min_system.kicad_sch`（117,944 字符）
- 演示页：`kicad-wasm/web/index.html`（`?auto=1` 自动加载并解析）

## 构建与实测

```powershell
powershell -ExecutionPolicy Bypass -File kicad-wasm\build\build.ps1 -Clean
node kicad-wasm\build\smoke-node.mjs
node kicad-wasm\build\browser-smoke.mjs   # 需先运行 serve.mjs
```

构建结果：

- `kicad-wasm/dist/kicad_wasm.js`：12,614 字节
- `kicad-wasm/dist/kicad_wasm.wasm`：251,060 字节

Node 实测（原始输出见 [`smoke-node.txt`](smoke-node.txt)）：

- root：`kicad_sch`
- nodes：15,893；lists：5,108；symbols：6,501；maxDepth：9
- `AsString()` dump：132,387 字符
- 再解析后统计一致：`roundtrip: PASS`

真实无头 Chrome + Web Worker 实测（原始输出见 [`browser-smoke.txt`](browser-smoke.txt)）：

- 页面状态：`解析成功`
- nodes：15,893；maxDepth：9；dump：132,387 字符
- `browser smoke: PASS`

## 怎么在本机看到

```powershell
node kicad-wasm\build\serve.mjs 8765
```

打开 <http://localhost:8765/kicad-wasm/web/?auto=1>。页面会显示 WASM 就绪、解析统计与 KiCad 自己的
格式化输出。

## 验证边界（没做什么）

- 还没有原理图/PCB 的画布渲染、ERC/DRC、自动布线或 Gerber/BOM 导出。
- `wxshim` 仅覆盖 M0 所需的 wxBase 最小子集，不是完整 wxWidgets 替代品。
- `kicad-source` 未改动；补丁队列机制（`patches/*.patch` + 构建副本）留到编译下一批源文件时引入。
- CMake 4.2.0-rc1 对 Emscripten 的 shared library 警告是工具链自身提示；当前无 shared target。

## 下一里程碑

M1：把 KiCad 的几何/通用基础层（`libs/kimath`、`libs/core`、`common` 的无 GUI 子集）编进第二版
WASM，并为后续源码兼容补丁建立可复现的 patch 队列；构建仍不修改 `kicad-source/` 子模块。

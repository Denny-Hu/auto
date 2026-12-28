# kicad-wasm

把 **KiCad 自己的 C++ 逻辑层** 经 Emscripten 编译为 WebAssembly，运行在浏览器 Web Worker 中。
本目录是 ADR 0001 / 0003 / 0005 的工程落地；`kicad-source/` 子模块保持上游原样。

## 当前状态：M0（可验证）

M0 已把 KiCad 10.0.5 的 `libs/sexpr` 编译成单线程 WASM：

- 直接编译上游 `libs/sexpr/sexpr.cpp` 与 `sexpr_parser.cpp`，不复制、不改写源码；
- `src/wxshim/` 提供本切片需要的最小非 GUI 替身（UTF-8 `std::string` 版 `wxString` 等）；
- `src/api/sexpr_api.cpp` 提供 `extern "C"` + `EMSCRIPTEN_KEEPALIVE` 的 C ABI；
- 浏览器 `web/worker.js` 提供第一段 JSON 命令总线：`ping`、`sexpr.parse`；
- 用 KiCad 自己的 `SEXPR::AsString()` 对 8051 最小系统 `.kicad_sch` 做解析 → 格式化 → 再解析往返。

实测（2026-12-28，KiCad 10.0.5、Emscripten 7.0.5）：

- 输入 `samples/8051_min_system.kicad_sch`：117,944 字符；
- 解析得到 15,893 个节点、5,108 个列表、最大深度 9；
- KiCad `AsString()` 输出 132,387 字符，再解析后节点统计完全一致；
- Node 与真实无头 Chrome（Web Worker）两条路径均 PASS。

> 这是引擎地基验证，不是最终工作台：目前还没有原理图绘制、ERC、PCB/DRC、布线或导出 UI。
> 后续里程碑按 `docs/wasm-milestones/` 逐片推进。

## 依赖

- `kicad-source/` 子模块（固定 10.0.5）已初始化；
- Emscripten SDK（本机 `C:\work\emsdk`，默认路径；可用 `-Emsdk` 覆盖）；
- Node.js 20+（运行烟测与静态服务器）；
- Chrome 或 Edge（运行浏览器烟测）。

## 构建

```powershell
git submodule update --init kicad-source
powershell -ExecutionPolicy Bypass -File kicad-wasm\build\build.ps1 -Clean
```

产物写入 `kicad-wasm/dist/`（已忽略，不提交）：

- `kicad_wasm.js`：Emscripten glue（MODULARIZE，`createKicadWasm`）；
- `kicad_wasm.wasm`：KiCad `libs/sexpr` + wxshim + C ABI。

## 烟测

```powershell
node kicad-wasm\build\smoke-node.mjs

# 另开一个终端保持静态服务器运行
node kicad-wasm\build\serve.mjs 8765
node kicad-wasm\build\browser-smoke.mjs
```

预期：Node 输出 `roundtrip: PASS`；浏览器烟测输出 `browser smoke: PASS`。

## 在本机浏览器里看

```powershell
node kicad-wasm\build\serve.mjs 8765
```

打开 <http://localhost:8765/kicad-wasm/web/?auto=1>：页面会加载 8051 示例并显示 WASM 解析统计与
KiCad `AsString()` 输出。也可以去掉 `?auto=1` 后手工选文件、点击「用 WASM 解析」。

## 目录

| 路径 | 作用 |
| --- | --- |
| `src/wxshim/wx/` | 最小 headless wxBase 替身（只实现当前编译切片用到的类型） |
| `src/api/sexpr_api.cpp` | S-expression 解析 / 统计 / 往返的 C ABI |
| `build/build.ps1` | 配置并调用 Ninja/Emscripten 构建 |
| `build/smoke-node.mjs` | Node 端解析与往返烟测 |
| `build/serve.mjs` | 仓库根静态服务器（开发演示用） |
| `build/browser-smoke.mjs` | CDP 驱动真实 Chrome 的浏览器烟测 |
| `web/index.html`、`web/worker.js` | M0 页面 + Worker 命令总线雏形 |
| `samples/8051_min_system.kicad_sch` | 已提交的 8051 最小系统输入夹具 |

## C ABI（M0）

| 符号 | 说明 |
| --- | --- |
| `kw_wasm_version()` | 返回版本字符串 |
| `kw_sexpr_parse(text)` | 解析文本，成功返回 1-based 句柄，失败返回 0 |
| `kw_sexpr_last_error()` | 最近一次解析失败原因 |
| `kw_sexpr_stats_json(handle)` | 返回 `{ok, root, nodes, lists, symbols, strings, integers, doubles, maxDepth}` |
| `kw_sexpr_dump(handle)` | 用 KiCad 自己的 `SEXPR::AsString()` 输出 |
| `kw_sexpr_release(handle)` | 释放句柄 |

返回的 `const char*` 指向模块内部缓冲区，只在下次 ABI 调用前有效；Worker 每次调用后立即转成 JS 字符串。

## 已知边界与下一步

- `src/wxshim/` 目前只覆盖 M0 用到的 `wxString`、`wxFile`、`wxFFile`、`wxFileName`、
  `wxArrayString`、断言/调试最小子集，不是完整 wxBase。
- 目前只编译了 `libs/sexpr`；`kimath`、`common`、Eeschema/ERC、Pcbnew/DRC/导出器、PNS 路由与
  wx GUI 剪枝尚未开始。
- Emscripten 7.0.5 的 CMake 工具链会对 CMake 4.2.0-rc1 打印一条“不支持 shared library”的警告；
  当前只产出静态/exe 目标，不受影响。
- `dist/` 与 `build/out/` 是本地产物；`samples/` 与源码会提交。
- KiCad 代码及由其编译的 WASM 产物遵循 **GPL-3.0-or-later**；`kicad-source/LICENSE` 为上游许可文本。
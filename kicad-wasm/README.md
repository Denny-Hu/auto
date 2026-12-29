# kicad-wasm

把 **KiCad 自己的 C++ 逻辑层** 经 Emscripten 编译为 WebAssembly，运行在浏览器 Web Worker 中。
本目录是 ADR 0001 / 0003 / 0005 的工程落地；`kicad-source/` 子模块保持上游原样。

本目录的 WASM 还可由 DSH Web 的 **EDA 工作台**（`@auto/dsh-autoeda` 的原生 React slot）通过同源
`/autoeda-wasm` 路由加载，在 DeepSeek Harness 侧边栏里直接跑同一套 M0/M1 引擎切片；见
[`docs/wasm-milestones/2026-12-28-dsh-slot/`](../docs/wasm-milestones/2026-12-28-dsh-slot/README.md)。

## 当前状态：M1（可验证）

M0 已把 KiCad 10.0.9 的 `libs/sexpr` 编译成单线程 WASM：直接用 KiCad 自己的 `SEXPR::AsString()`
对 8051 最小系统 `.kicad_sch` 做解析 → 格式化 → 再解析往返。M1 又把 `libs/kimath` 的几何内核编进
同一个 WASM，并由浏览器页面实时驱动：

- 直接编译上游源码，不复制、不改写：`libs/sexpr` + `libs/kimath` 的 `vector2`、`util`、
  `eda_angle`、`seg`、`line`、`trigo`；
- `src/wxshim/` 提供这些切片需要的最小非 GUI 替身（UTF-8 `wxString`、`wxString::Format`、
  无操作日志 / 配置桩等）；
- `src/api/sexpr_api.cpp`、`src/api/geometry_api.cpp` 提供 `extern "C"` + `EMSCRIPTEN_KEEPALIVE`
  的 C ABI；
- 浏览器 `web/worker.js` 提供 JSON 命令总线：`ping`、`sexpr.parse`、`geometry.selftest`、
  `geometry.segIntersect`、`geometry.segDistance`、`geometry.rotate`、`geometry.arcCenter`；
- `web/index.html` 是 M1 诊断工作台：拖动两条线段，交点 / 距离由 Worker 里的 KiCad
  `SEG::Intersect` / `SEG::Distance` 实时计算。

实测（2026-12-28，KiCad 10.0.5、Emscripten 7.0.5）：

- M0 往返：输入 117,944 字符 → 15,893 节点 / 5,108 列表 / 最大深度 9 → `AsString()` 132,387 字符 →
  再解析统计一致；
- M1 几何：8/8 内建 `kimath` 检查 PASS（线段相交 / 点距离 / 最近点 / 线段距离 / `LINE::Intersect(SEG)` /
  90° 旋转 / 三点圆弧圆心 / `EDA_ANGLE::Normalize180`），动态 ABI 检查 PASS；
- Node 与真实无头 Chrome（Web Worker + CDP 真实指针拖动，`hit [85,72] → null`、`distance 0 → 53`）
  两条路径均 PASS；M0 解析器回归仍 PASS。

2026-12-30 按 KiCad 10.0.9 重编后复测：`kicad_wasm.js` 13,022 字节、`kicad_wasm.wasm` 291,866 字节；
`ping` 上报 `kicad-wasm 0.2.0 / M1 sexpr+kimath (KiCad 10.0.9, Emscripten 7.0.5)`；M0 往返统计一致
（117,944 字符 → 15,893 节点 / 5,108 列表 / 最大深度 9 → 132,387 字符），M1 8/8 检查与动态 ABI 检查 PASS。

> 这是引擎地基验证，不是最终工作台：目前还没有原理图绘制、ERC、PCB/DRC、布线或导出 UI。
> 后续里程碑按 `docs/wasm-milestones/` 逐片推进。

## 依赖

- `kicad-source/` 子模块已初始化并固定检出 10.0.9（`dbb37d93a26b6d60541c95be4c5ef2bf992c1ab3`）；M0/M1 产物已按 10.0.9 重编；
- Emscripten SDK（本机 `C:\work\emsdk`，默认路径；可用 `-Emsdk` 覆盖）；
- Node.js 20+（运行烟测与静态服务器）；
- Chrome 或 Edge（运行浏览器烟测）。

## 构建

```powershell
git submodule update --init kicad-source
powershell -ExecutionPolicy Bypass -File kicad-wasm\build\build.ps1 -Clean
```

产物写入 `kicad-wasm/dist/`（已忽略，不提交）：

- `kicad_wasm.js`：Emscripten glue（MODULARIZE，`createKicadWasm`），13,022 字节；
- `kicad_wasm.wasm`：KiCad `libs/sexpr` + `libs/kimath` 切片 + wxshim + C ABI，291,866 字节。

## 烟测

```powershell
node kicad-wasm\build\smoke-node.mjs
node kicad-wasm\build\smoke-geometry.mjs

# 另开一个终端保持静态服务器运行
node kicad-wasm\build\serve.mjs 8765
node kicad-wasm\build\browser-smoke.mjs
node kicad-wasm\build\browser-smoke-m1.mjs
```

预期：Node 输出 `roundtrip: PASS` 与 `geometry smoke: PASS`；浏览器烟测输出
`browser smoke: PASS`、`geometric pointer roundtrip: PASS`、`browser smoke M1: PASS`。

## 在本机浏览器里看

```powershell
node kicad-wasm\build\serve.mjs 8765
```

打开 <http://localhost:8765/kicad-wasm/web/?auto=1>：M1 工作台会加载 WASM，显示 8 项 `kimath`
自测；用鼠标拖动红色 / 蓝色线段即可看到交点与距离实时变化。页面下半部分保留 M0 的 8051
`.kicad_sch` 解析面板（`?auto=1` 自动解析，也可手工选文件）。

也可以在 DSH Web 中查看同源工作台：先构建本目录的 WASM，再启动 DSH Web profile，打开终端打印的
带 token URL 并点击侧边栏 **EDA 工作台**：

```powershell
powershell -ExecutionPolicy Bypass -File kicad-wasm\build\build.ps1
$env:DSH_HOME = 'D:\dsh\dsh-data'
dsh --profile web --no-open --port 8780
```

## 目录

| 路径 | 作用 |
| --- | --- |
| `src/wxshim/wx/` | 最小 headless wxBase 替身（只实现当前编译切片用到的类型） |
| `src/api/sexpr_api.cpp` | S-expression 解析 / 统计 / 往返的 C ABI |
| `src/api/geometry_api.cpp` | `kimath` 几何自测与动态 ABI |
| `build/build.ps1` | 配置并调用 Ninja/Emscripten 构建 |
| `build/smoke-node.mjs` | Node 端解析与往返烟测 |
| `build/smoke-geometry.mjs` | Node 端 `kimath` 自测 + 动态 ABI 烟测 |
| `build/serve.mjs` | 仓库根静态服务器（开发演示用） |
| `build/browser-smoke.mjs` | CDP 驱动真实 Chrome 的 M0 解析烟测 |
| `build/browser-smoke-m1.mjs` | CDP 驱动真实 Chrome 的 M1 几何 + 指针拖动烟测 |
| `web/index.html`、`web/worker.js` | M1 诊断工作台 + Worker 命令总线 |
| `samples/8051_min_system.kicad_sch` | 已提交的 8051 最小系统输入夹具 |

## C ABI

返回的 `const char*` 指向模块内部缓冲区，只在下次 ABI 调用前有效；Worker 每次调用后立即转成 JS 字符串。

### M0：S-expression

| 符号 | 说明 |
| --- | --- |
| `kw_wasm_version()` | 返回版本字符串 |
| `kw_sexpr_parse(text)` | 解析文本，成功返回 1-based 句柄，失败返回 0 |
| `kw_sexpr_last_error()` | 最近一次解析失败原因 |
| `kw_sexpr_stats_json(handle)` | 返回 `{ok, root, nodes, lists, symbols, strings, integers, doubles, maxDepth}` |
| `kw_sexpr_dump(handle)` | 用 KiCad 自己的 `SEXPR::AsString()` 输出 |
| `kw_sexpr_release(handle)` | 释放句柄 |

### M1：`libs/kimath` 几何

| 符号 | 说明 |
| --- | --- |
| `kw_geometry_selftest_json()` | 8 项真实 `kimath` 检查，返回 `{tests:[...],...}` |
| `kw_geometry_seg_intersect_json(ax,ay,bx,by,cx,cy,dx,dy)` | `SEG::Intersect` + `SEG::Distance` → `{ok,intersects,hit,distance}` |
| `kw_geometry_seg_distance_json(ax,ay,bx,by,cx,cy,dx,dy)` | 线段到线段距离 → `{ok,distance,distanceSquared}` |
| `kw_geometry_rotate_json(x,y,degrees)` | `RotatePoint` + `EDA_ANGLE` → `{ok,input,degrees,point}` |
| `kw_geometry_arc_center_json(sx,sy,mx,my,ex,ey)` | 三点圆弧圆心 `CalcArcCenter` → `{ok,center}` |

坐标为 KiCad 内部单位（IU，整数），角度为度。

## 已知边界与下一步

- `src/wxshim/` 目前只覆盖 M0/M1 用到的 `wxString`、`wxFile`、`wxFFile`、`wxFileName`、
  `wxArrayString`、日志 / 配置桩与断言 / 调试最小子集，不是完整 wxBase。
- 目前只编译了 `libs/sexpr` 与 `libs/kimath` 的几何切片；`libs/core`、`common`、Eeschema/ERC、
  Pcbnew/DRC/导出器、PNS 路由与 wx GUI 剪枝尚未开始。
- 兼容性补丁队列（`patches/*.patch` + 构建副本）尚未启用：当前切片所需源码可原样编译，`kicad-source/`
  保持干净。
- Emscripten 7.0.5 的 CMake 工具链会对 CMake 4.2.0-rc1 打印一条“不支持 shared library”的警告；
  当前只产出静态 / exe 目标，不受影响。
- `dist/` 与 `build/out/` 是本地产物；`samples/` 与源码会提交。
- KiCad 代码及由其编译的 WASM 产物遵循 **GPL-3.0-or-later**；`kicad-source/LICENSE` 为上游许可文本。

## 里程碑记录

- [M0：sexpr 解析往返](../docs/wasm-milestones/2026-12-28-m0-sexpr/README.md)
- [M1：kimath 几何内核 + 浏览器拖拽诊断](../docs/wasm-milestones/2026-12-28-m1-kimath/README.md)
- [DSH Web React slot 工作台：同源 Worker / WASM 接入](../docs/wasm-milestones/2026-12-28-dsh-slot/README.md)

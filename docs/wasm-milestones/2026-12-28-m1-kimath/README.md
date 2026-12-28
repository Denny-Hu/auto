# M1：KiCad `libs/kimath` 几何内核进 WASM，浏览器里拖拽实测

日期：2026-12-28
状态：**PASS（已实跑）**
对应决策：[ADR 0001](../../adr/0001-kicad-cpp-wasm-in-browser.md)、[ADR 0003](../../adr/0003-headless-kicad-core-wxbase-wasm.md)、[ADR 0005](../../adr/0005-browser-worker-single-engine-truth.md)

## 目标

M0 证明了 KiCad 自己的 S-expression 解析器可以不改源码进入 WASM。M1 再往前推一层：把 KiCad
编辑器 / DRC / 布线器共用的几何基础层 `libs/kimath` 的一部分编进同一个 WASM，并让浏览器页面
通过 Worker 实时调用它——拖动两条线段时，交点与距离由 KiCad 自己的 `SEG::Intersect`、
`SEG::Distance` 现算，而不是用 JS 重写一遍几何。

## 实现内容

### 编进 WASM 的上游 KiCad 源码（原样编译，未改 `kicad-source/`）

| 文件 | 提供 |
| --- | --- |
| `libs/kimath/src/math/vector2.cpp` | `VECTOR2<T>` 基础运算 |
| `libs/kimath/src/math/util.cpp` | 数值工具（`KiROUND` 等） |
| `libs/kimath/src/geometry/eda_angle.cpp` | `EDA_ANGLE`（角度归一化等） |
| `libs/kimath/src/geometry/seg.cpp` | `SEG`（线段相交、点到线段 / 线段到线段距离、最近点） |
| `libs/kimath/src/geometry/line.cpp` | `LINE`（直线与线段求交） |
| `libs/kimath/src/trigo.cpp` | 旋转 / 三角函数辅助（`RotatePoint`、`CalcArcCenter` 依赖） |

### wxshim 扩充（仍无 GUI）

- `wx/string.h`：新增 `wxString::FromAscii`、`wxString::Format` 与变参格式化辅助
- `wx/debug.h`：修正 `wxASSERT_MSG` / `wxFAIL_MSG` 的返回值处理
- `wx/config.h`：最小无头配置桩
- `wx/log.h`：无操作的 `wxLog::IsLevelEnabled`、`wxVLogWarning`、`wxLogWarning`

### C ABI（`src/api/geometry_api.cpp`）

| 符号 | 说明 |
| --- | --- |
| `kw_geometry_selftest_json()` | 运行 8 项真实 `kimath` 检查，返回 `{tests:[{name,pass,expected,actual,detail}],...}` |
| `kw_geometry_seg_intersect_json(ax,ay,bx,by,cx,cy,dx,dy)` | `SEG::Intersect` + `SEG::Distance`，返回 `{ok,intersects,hit,distance}` |
| `kw_geometry_seg_distance_json(ax,ay,bx,by,cx,cy,dx,dy)` | 线段到线段距离，返回 `{ok,distance,distanceSquared}` |
| `kw_geometry_rotate_json(x,y,degrees)` | `RotatePoint` + `EDA_ANGLE`，返回 `{ok,input,degrees,point}` |
| `kw_geometry_arc_center_json(sx,sy,mx,my,ex,ey)` | 三点圆弧圆心 `CalcArcCenter`，返回 `{ok,center}` |

坐标是 KiCad 内部单位（IU，整数），角度是度。和 M0 一样，返回的 `const char*` 指向模块内部
缓冲区，Worker 调用后立即 `JSON.parse`。

### Worker 命令（`web/worker.js`）

在 M0 的 `ping`、`sexpr.parse` 之外新增：

- `geometry.selftest`
- `geometry.segIntersect`
- `geometry.segDistance`
- `geometry.rotate`
- `geometry.arcCenter`

### 浏览器演示页（`web/index.html`）

深色 M1 工作台：鼠标拖动两条线段，拖动过程实时经 Worker 调用 WASM 的 `SEG::Intersect` /
`SEG::Distance`，显示交点、距离与 8 项 `kimath` 自测状态；页面下半部分保留 M0 的 8051
S-expression 解析面板（`?auto=1` 自动加载示例）。

## 构建与实测

```powershell
powershell -ExecutionPolicy Bypass -File kicad-wasm\build\build.ps1 -Clean
node kicad-wasm\build\smoke-node.mjs
node kicad-wasm\build\smoke-geometry.mjs
node kicad-wasm\build\serve.mjs 8765          # 另开终端保持运行
node kicad-wasm\build\browser-smoke-m1.mjs
```

构建产物：

- `kicad-wasm/dist/kicad_wasm.js`：13,022 字节
- `kicad-wasm/dist/kicad_wasm.wasm`：291,866 字节
- 版本串：`kicad-wasm 0.2.0 / M1 sexpr+kimath (KiCad 10.0.5, Emscripten 7.0.5)`

### Node 回归：M0 解析器未被破坏

原始输出见 [`smoke-node.txt`](smoke-node.txt)：`roundtrip: PASS`，节点 15,893、最大深度 9，
与 M0 完全一致。

### Node 几何自测

原始输出见 [`smoke-geometry.txt`](smoke-geometry.txt)：**8/8** 内建 `kimath` 检查 PASS，动态
ABI 检查 PASS。

| # | 检查 | 结果 |
| --- | --- | --- |
| 1 | `seg.intersection`：两条对角线求交 | `[50,50]` |
| 2 | `seg.point_distance`：点 `(40,30)` 到水平线段 | `30` |
| 3 | `seg.nearest_point`：线段上的最近点 | `[40,0]` |
| 4 | `seg.segment_distance`：平行线段间距 | `30` |
| 5 | `line.segment_intersection`：`LINE::Intersect(SEG)` 超出原跨度 | `[25,0]` |
| 6 | `rotate.90deg`：`(100,0)` 旋转 90° | `[0,-100]` |
| 7 | `arc.center_through_3_points`：三点圆弧圆心 | `[0,0]` |
| 8 | `angle.normalize180`：`EDA_ANGLE::Normalize180` | `-90` |

动态 ABI：相交 `hit:[50,50]`、分离 `distance:40`、旋转 `[0,-100]`、圆弧圆心 `[0,0]` 全部符合预期。

### 真实无头 Chrome + Web Worker + 指针拖动

原始输出见 [`browser-smoke-m1.txt`](browser-smoke-m1.txt)：

- 页面状态：`解析成功 · M1 几何自测 PASS`，`8 / 8 PASS`
- M0 解析器仍在线：root `kicad_sch`、nodes 15,893
- 初始（相交）：`hit [85,72]`，`distance=0`
- 经 CDP 真实鼠标按下 / 移动 / 释放拖动后：`hit null`，`distance=53`
- `geometric pointer roundtrip: PASS`、`browser smoke M1: PASS`

## 怎么在本机看到

```powershell
node kicad-wasm\build\serve.mjs 8765
```

打开 <http://localhost:8765/kicad-wasm/web/?auto=1>，拖动画面中的红色 / 蓝色线段。

## 验证边界（没做什么）

- 仍只是几何切片：没有原理图 / PCB 文档模型、ERC / DRC、画布渲染、自动布线或导出器。
- `wxshim` 仍未实现完整 wxBase；`libs/core`、`common` 的无 GUI 子集尚未接入。
- 兼容性补丁队列（`kicad-wasm/patches/*.patch` + 构建副本）仍未启用：本切片所需源码可原样编译。
- 页面是 M1 诊断工作台，不是最终 React / DSH slot 插件 UI。

## 下一里程碑

M2：继续下沉 KiCad 文档模型与导出器——`shape_poly_set` / Clipper2、Eeschema 与 ERC、Pcbnew 与
DRC、网表 / SVG / Gerber 导出；同时把工作台做成 DSH 原生 React slot 插件。

# DSH Web 原生 React slot 工作台：KiCad WASM 进入 DeepSeek Harness 侧边栏

日期：2026-12-28
状态：**PASS（已实跑）**
对应决策：[ADR 0001](../../adr/0001-kicad-cpp-wasm-in-browser.md)、[ADR 0002](../../adr/0002-react-dsh-slot-ui-threejs-3d.md)、[ADR 0003](../../adr/0003-headless-kicad-core-wxbase-wasm.md)、[ADR 0005](../../adr/0005-browser-worker-single-engine-truth.md)

## 目标

把前面已经跑通的 `kicad-wasm` M0（KiCad `libs/sexpr` 解析器）与 M1（KiCad `libs/kimath`
几何内核）真正接进 DeepSeek Harness Web：

1. 用 DSH 原生 **React slot 插件**注册侧边栏入口与主工作区，而不是独立页面或 iframe；
2. 由 DSH Web 同源提供 Worker / WASM / 8051 样例，页面内直接加载浏览器端 KiCad WASM；
3. 在工作台里用真实指针事件验证几何计算链：**Pointer → React Canvas → Worker → C ABI → KiCad `kimath`**；
4. 保留 M0 解析器回归与 M1 的 8 项 `kimath` 自测结果可见。

本里程碑只打通「DSH 宿主 → React slot → 同源 Worker/WASM」这条链路，**不是**完整的
`sch → pcb → pkg → gerber` 工作台；阶段条中的 PCB / PKG / Gerber 仍标为“后续”。

## 实现内容

### 1. DSH React slot 客户端（`@auto/dsh-autoeda`）

- `package.json` 新增 `./client` 导出与 `dsh.client = { platform: "web", inject: [...] }`，
  注入 `@deepseek-ai/dsh-client-ui-layout` 与 `@deepseek-ai/dsh-client-ui-sidebar`；
- `lib/client.js` 是手写的 CJS factory（无 JSX、无构建步骤），通过
  `window.__ModuleLoader__.load({ id: '@auto/dsh-autoeda', factory })` 注册；
- 两个原生 slot：
  - `sidebar.panellist` → `EDA 工作台` 入口（list item，`order: 5`）；
  - `main`（keyed `{ key: 'autoeda' }`）→ `AutoedaWorkbench` 主面板；
- 工作台界面包含：
  - 四阶段条 `SCH → PCB → PKG → Gerber`，仅 `SCH` 标 `M0 LIVE`；
  - 180×140 IU 的实时几何画布（当前用 Canvas 2D 做诊断绘制；ADR 0004 的 GAL WebGL2
    画布仍属后续），可拖拽两条线段的端点；
  - `kimath` 自测 8/8 列表、交点 / 距离 / 状态读数；
  - 8051 最小系统 `.kicad_sch` 的解析统计卡片（节点、列表、符号、最大深度）。

### 2. 同源 `/autoeda-wasm` 资源路由

- `lib/index.js` 在 DSH Web 注入 `webServer` 时注册 `kind: 'prefix'`、`path: '/autoeda-wasm'`、
  `auth: 'anonymous'` 的路由；
- 路由只服务固定 allowlist，不做目录映射：
  - `/autoeda-wasm/worker.js` → 插件内置 Worker
  - `/autoeda-wasm/kicad_wasm.js` → `kicad-wasm/dist/kicad_wasm.js`
  - `/autoeda-wasm/kicad_wasm.wasm` → `kicad-wasm/dist/kicad_wasm.wasm`
  - `/autoeda-wasm/sample.kicad_sch`（及带 `samples/` 前缀的别名）→ 8051 样例原理图
- 响应带 `Content-Type`、`Content-Length`、`Cache-Control: no-store` 与
  `X-Content-Type-Options: nosniff`；不在 allowlist 内返回 404；`dist` 未构建返回 503 并提示
  运行 `kicad-wasm/build/build.ps1`；
- `AUTOEDA_WASM_DIR` 可覆盖 `kicad-wasm` 根目录（测试与自定义部署使用）。

### 3. 浏览器 Worker + WASM

- `lib/autoeda-worker.js` 是 `kicad-wasm/web/worker.js` 的 DSH 同源版本：
  `importScripts('./kicad_wasm.js')`，`locateFile` 以 `self.location` 为基准加载同目录 WASM；
- 命令总线沿用 `{ id, cmd, ...payload } → { id, ok, result | error }`，已接通：
  `ping`、`sexpr.parse`、`geometry.selftest`、`geometry.segIntersect`、`geometry.segDistance`、
  `geometry.rotate`、`geometry.arcCenter`；
- 工作台加载时先 `ping`，再执行 `geometry.selftest` 与 `sexpr.parse`，随后对初始线段调用
  `geometry.segIntersect`。拖拽端点时每次指针移动都会经 Worker 重算。

## 本机启动

前置：先构建 `kicad-wasm` 产物（`dist/` 被 `.gitignore` 忽略，不会提交）：

```powershell
powershell -ExecutionPolicy Bypass -File kicad-wasm\build\build.ps1
```

本机 DSH 0.4.0-rc.1、便携 Node 24.24.0、`DSH_HOME=D:\dsh\dsh-data` 的启动方式：

```powershell
$env:DSH_HOME = 'D:\dsh\dsh-data'
dsh --profile web --no-open --port 8780
```

首次接入时执行一次：

```powershell
dsh plugin --profile web add .\dsh-autoeda
```

终端会打印带一次性 token 的 URL（本记录不保存 token）。在浏览器打开该 URL，点击左侧
**EDA 工作台**，即可看到 React slot 工作台；页面右上角状态应为
`运行中 · Worker / WASM / React slot 已连通`。

无头浏览器自动化冒烟（把 URL 作为第一个参数；日志不会打印 token）：

```powershell
node dsh-autoeda\tests\dsh-workbench-smoke.mjs $url
```

## 真实验证结果

以下均在 2026-12-28 的本机环境实际执行：

- 插件单元测试：`node --test dsh-autoeda/tests/plugin.test.mjs` → **14 pass / 0 fail**；
  新增覆盖 manifest 的 client bundle、`wasmAssetFor` allowlist、`webServer` 注入下的
  `/autoeda-wasm` 路由注册；
- 真实 DSH Web（`127.0.0.1:8780`，profile `web`，20+ 秒启动）：路由检查通过；
- 真实无头 Chrome + CDP 冒烟：**PASS，exit 0**，原始输出见 [`smoke-dsh.txt`](smoke-dsh.txt)；
  关键断言：
  - 侧边栏出现 `EDA 工作台`，点击后 `main` 面板挂载；
  - 状态 `运行中 · Worker / WASM / React slot 已连通`；
  - `ping` 返回 `kicad-wasm 0.2.0 / M1 sexpr+kimath (KiCad 10.0.5, Emscripten 7.0.5)`；
  - `kimath` 自测 **8 / 8 PASS**；
  - 8051 样例解析 `root=kicad_sch nodes=15893 lists=5108 symbols=6501 maxDepth=9`；
  - 初始两条线段相交：`{"ok":true,"intersects":true,"hit":[85,72],"distance":0}`；
  - 真实鼠标拖拽 A 端点 `(20,30) → (95,130)` 后：
    `{"ok":true,"intersects":false,"hit":null,"distance":53}`；
- 截图：[`workbench.png`](workbench.png)（485,774 字节，真实无头 Chrome 整页截图，含侧边栏入口、
  几何画布、8/8 自测与 8051 解析统计）。

## 验证边界

- 浏览器内目前只有 M0 解析器与 M1 `kimath` 几何切片；没有 Eeschema / Pcbnew 文档模型、ERC、DRC、
  布局布线、封装包或 Gerber 导出。
- 阶段条是工作台结构占位，只有 SCH 的 M0/M1 实际在线；PCB / PKG / Gerber 尚未实现。
- 2D 画布当前是 Canvas 2D 诊断渲染，不是 ADR 0004 的 GAL WebGL2 交互画布；three.js 3D 视图尚未接入。
- DSH 的 Node host 仍运行现有 Python + `kicad-cli` 工具；浏览器里的 WASM 是独立切片，
  ADR 0005 规划的 Host↔Worker Remote 工具桥尚未打通。
- `kicad-wasm/dist/` 未提交；没有构建产物时工作台会显示 503 提示，而不是使用仓库外的文件。

## 下一步

1. 把 KiCad 文档模型与导出器切片继续编译进 WASM（`shape_poly_set` / Clipper2、Eeschema + ERC、
   Pcbnew + DRC、网表 / SVG / Gerber 导出）；
2. 建立 DSH Host 到浏览器 Worker 的 Remote 命令通道，让 Agent 工具与人类工作台共享同一个引擎实例；
3. 把 2D 诊断画布升级为 KiCad GAL WebGL2 + 原生 PNS 工具状态机，接入 three.js 3D 与离线 glTF 模型；
4. 按 ADR 0006 在 Worker 内接 tscircuit-autorouter，以 KiCad DRC 为裁判；
5. 用 8051 最小系统贯通 `sch → pcb → pkg → gerber` 全链路，并以阶段快照呈现渐进生成。
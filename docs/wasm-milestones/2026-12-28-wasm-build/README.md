# Issue #2：WASM 构建与预构建交付骨架

日期：2026-12-28
状态：**PASS（已实跑）**
Issues：[#2 WASM 构建与预构建交付骨架](https://github.com/Denny-Hu/auto/issues/2)
前序里程碑：[M0 S-expression](../2026-12-28-m0-sexpr/README.md)、[M1 Kimath](../2026-12-28-m1-kimath/README.md)、[DSH React slot 工作台](../2026-12-28-dsh-slot/README.md)

## 目标

为浏览器内 KiCad 路线建立独立、可复现的 WASM 构建与交付骨架：

1. 从干净构建目录出发，以固定版本 Emscripten `7.0.5` 一条命令构建 `autoeda_engine.wasm` 与 loader；
2. 用可读的声明文件给出 Emscripten、KiCad、引擎与 ABI 版本，构建前核对真实工具链和 KiCad 源码版本，且不把 Emscripten 版本号编进 WASM 二进制；
3. 把同版本预构建随 `@auto/dsh-autoeda` 插件交付，由 DSH 同源路由提供，终端用户不需要安装 Emscripten 或 KiCad；
4. 让 DSH React 工作台、README 与 Node 烟测共同读取并核对版本声明；
5. 随产物交付 GPL-3.0-or-later、KiCad 第三方许可声明与 Emscripten 许可，并保持 M0/M1 与 DSH 工作台回归通过。

本里程碑交付的是**构建、声明、许可与交付骨架**。`autoeda-engine` 的 ABI 目前只暴露最小 Kimath 探针；完整文档对象与统一命令信封属于后续 Issue #3。

## 固定版本声明

唯一声明源是 [`autoeda-engine/versions.json`](../../../autoeda-engine/versions.json)，构建、冒烟与工作台都读取它：

| 字段 | 值 | 含义 |
| --- | --- | --- |
| `schemaVersion` | `1` | 声明文件格式版本 |
| `engine` | `0.1.0` | 独立引擎模块版本 |
| `api` | `1` | C ABI 版本，`ae_engine_abi()` 返回 `1` |
| `emscripten` | `7.0.5` | 固定构建工具链，仅作声明，不写入 WASM |
| `kicad` | `10.0.5` | `kicad-source/` 子模块的版本 |
| `artifact` | `autoeda_engine.wasm` | WASM 产物名 |
| `loader` | `autoeda_engine.js` | Emscripten loader 名 |
| `license` | `GPL-3.0-or-later` | 由 KiCad C++ 衍生出的产物许可 |

Emscripten 版本号只存在于声明文件、README、构建脚本检查与工作台显示中；C++ 适配层不包含它。构建后脚本会扫描 WASM 字节流，确认字符串 `7.0.5` 不存在。

## 实现内容

### 1. 独立 `autoeda-engine/` 模块

新增目录与边界：

```text
autoeda-engine/
├─ CMakeLists.txt          # 独立可执行目标 autoeda_engine；只读引用 kicad-source 与旧 wxshim
├─ versions.json           # 声明式版本事实源
├─ src/api/engine_api.cpp  # 新 C ABI 与探针，全部新 C++ 代码集中在此
├─ build/build.mjs         # preflight、构建、版本不嵌入检查、发布预构建
├─ build/smoke-node.mjs    # 验证 dist 或 DSH prebuilt
└─ tests/preflight.test.mjs
```

`kicad-source/` 保持只读，零改动；没有向 KiCad 上游的各个 `.cpp` 文件写入业务代码。`autoeda_engine.wasm` 复用真实 KiCad `libs/kimath` 的 `SEG::Distance` 作为最小可执行证据，返回：

```json
{"ok":true,"abi":1,"core":"kicad-cpp","selftest":{"name":"seg.point_distance","expected":25,"actual":25,"pass":true}}
```

### 2. preflight 与一条命令构建发布

[`build/build.mjs`](../../../autoeda-engine/build/build.mjs) 在编译前执行：

- 从 `emsdk/upstream/emscripten/emscripten-version.txt` 读取真实 Emscripten 版本，必须严格等于声明值 `7.0.5`；
- 从 `kicad-source/cmake/KiCadVersion.cmake` 读取 `KICAD_SEMANTIC_VERSION`，必须严格等于 `10.0.5`；
- `kicad-source/` 缺失时自动执行 `git submodule update --init kicad-source`；
- CMake 配置阶段再次核对 `EMSCRIPTEN_VERSION` 与 KiCad 源码版本。

构建与发布命令：

```powershell
node autoeda-engine\build\build.mjs --clean --publish
```

`--clean` 安全清理 `autoeda-engine/build/out/`；构建完成后校验 loader 与 WASM 存在、WASM 中不含 `7.0.5`，复制 `versions.json`、许可文件与 CommonJS 边界文件；`--publish` 再发布到 `dsh-autoeda/prebuilt/autoeda-engine/`。

本轮实际构建产出：

```text
autoeda_engine.js     10,392 bytes
autoeda_engine.wasm   17,023 bytes
```

`autoeda-engine/dist/` 与 `autoeda-engine/build/out/` 已由根 `.gitignore` 忽略；预构建交付目录受版本控制。

### 3. DSH 插件预构建交付

[`dsh-autoeda/prebuilt/autoeda-engine/`](../../../dsh-autoeda/prebuilt/autoeda-engine/) 随插件包提交，包含：

```text
autoeda_engine.js                 10,392 B
autoeda_engine.wasm               17,023 B
versions.json                     # 版本声明副本
package.json                      # {"type":"commonjs"}
LICENSE-GPL-3.0-or-later          # KiCad LICENSE.GPLv3 原文
THIRD_PARTY_LICENSES.md           # KiCad LICENSE.README 第三方声明原文
LICENSE-EMSCRIPTEN                # Emscripten MIT / NCSA 许可原文
```

`dsh-autoeda/package.json` 的 `files` 已包含 `prebuilt`。其中 `prebuilt/autoeda-engine/package.json` 必须保留：父包声明了 `"type": "module"`，而 Emscripten 生成的 `autoeda_engine.js` 是 UMD/CommonJS loader；局部 `"type": "commonjs"` 让 Node 烟测中的 `require()` 按正确模块边界加载它，同时不影响浏览器按脚本加载。

DSH Web 的同源 `/autoeda-wasm` 固定 allowlist 新增：

- `/autoeda-wasm/autoeda_engine.js`
- `/autoeda-wasm/autoeda_engine.wasm`
- `/autoeda-wasm/versions.json`

默认从包内 `prebuilt/autoeda-engine/` 读取，支持 `AUTOEDA_ENGINE_DIR` 覆盖。缺失时返回 `503` 并提示执行上面的构建发布命令；成功响应带 `Cache-Control: no-store` 与 `X-Content-Type-Options: nosniff`。

同一插件包的 `dsh-autoeda/prebuilt/kicad-wasm/` 也随包提交，使安装或 `npm pack` 解包后的插件无需仓库
checkout、Emscripten 或本地构建即可运行 M0/M1 工作台：

```text
dist/kicad_wasm.js                  13,022 B
dist/kicad_wasm.wasm                291,866 B
samples/8051_min_system.kicad_sch   117,944 B
LICENSE-GPL-3.0-or-later            # KiCad LICENSE.GPLv3 原文
```

`lib/index.js` 的 `wasmRoot()` 解析顺序是：`AUTOEDA_WASM_DIR` → 包内 `prebuilt/kicad-wasm/` →
仓库 `kicad-wasm/`（仅 checkout 开发回退）。更新预构建执行
`powershell -ExecutionPolicy Bypass -File kicad-wasm\build\build.ps1 -Publish`，再跑
`node --test dsh-autoeda\tests\plugin.test.mjs` 中的 `npm pack` 解包自包含测试。

React 工作台启动时先请求 `versions.json`，核对 Emscripten `7.0.5`、KiCad `10.0.5`、engine `0.1.0`、ABI `1`、artifact/loader 名和 GPL 声明；核对通过后写入 `window.__autoeda.declaration`，并在页面 `#autoeda-declaration` 显示：

```text
Emscripten 7.0.5 / KiCad 10.0.5 / engine 0.1.0 / ABI 1
```

### 4. 许可与第三方声明

- `autoeda_engine.wasm` / `.js` 是 KiCad 10.0.5 C++ 的衍生构建产物，按 **GPL-3.0-or-later** 分发；
- `kicad-wasm` 的 `kicad_wasm.js` / `kicad_wasm.wasm` 同样是由 KiCad 10.0.5 C++（`libs/sexpr`、
  `libs/kimath`）编译的衍生预构建，按 **GPL-3.0-or-later** 分发，GPL 原文随
  `dsh-autoeda/prebuilt/kicad-wasm/LICENSE-GPL-3.0-or-later` 交付；
- GPL 原文、KiCad 第三方许可声明与 Emscripten 许可均随预构建交付；
- `dsh-autoeda/THIRD_PARTY_NOTICES.md` 说明源码对应关系、产物许可与预构建位置。

## 真实验证结果

以下均在 2026-12-28 本机实际执行（Windows PowerShell，仓库根目录）。原始日志均位于本目录。

| 验证 | 命令 / 环境 | 结果 | 证据 |
| --- | --- | --- | --- |
| 版本声明与 preflight | `node --test autoeda-engine\tests\preflight.test.mjs` | **3 passed / 0 fail**，exit 0；不匹配 `7.0.4` 被拒绝，`7.0.5` 通过 | [`preflight-test.txt`](preflight-test.txt) |
| 干净构建与发布 | `node autoeda-engine\build\build.mjs --clean --publish` | **PASS**，exit 0；8/8 编译链接步骤，WASM `17,023 B`、loader `10,392 B` | [`build-clean-publish.txt`](build-clean-publish.txt) |
| 本地 `dist` 烟测 | `node autoeda-engine\build\smoke-node.mjs` | **PASS**，exit 0；ABI `1`、`kicad-cpp`、`SEG::Distance` 25/25、无 `7.0.5` 嵌入、三份许可存在 | [`smoke-dist.txt`](smoke-dist.txt) |
| DSH 预构建烟测 | `node autoeda-engine\build\smoke-node.mjs --prebuilt` | **PASS**，exit 0；同一产物与声明完整，CommonJS 边界可加载 | [`smoke-prebuilt.txt`](smoke-prebuilt.txt) |
| DSH 插件单测 | `node --test dsh-autoeda\tests\plugin.test.mjs` | **19 passed / 0 fail**，exit 0；覆盖预构建 allowlist、路由 503/元数据、`engine 0.1.0` 严格声明校验，以及 `npm pack` 解包后无 checkout 的自包含路由 | [`plugin-test.txt`](plugin-test.txt) |
| `kicad-wasm` 预构建发布 | `powershell -ExecutionPolicy Bypass -File kicad-wasm\build\build.ps1 -Publish` | **PASS**，exit 0；复制 `kicad_wasm.js`（13,022 B）、`kicad_wasm.wasm`（291,866 B）、8051 样例与 GPL 原文到 `dsh-autoeda/prebuilt/kicad-wasm/` | [`kicad-wasm-publish.txt`](kicad-wasm-publish.txt) |
| Python 引擎回归 | `python -m pytest dsh-autoeda/tests/test_autoeda.py -q` | **46 passed / 1 warning**，exit 0（警告来自本机 `anyio` 插件弃用提示） | [`pytest.txt`](pytest.txt) |
| 旧 `kicad-wasm` M0 回归 | `node kicad-wasm\build\smoke-node.mjs` | **PASS**，exit 0；8051 解析 15,893 节点、往返 PASS | [`kicad-wasm-m0-node.txt`](kicad-wasm-m0-node.txt) |
| 旧 `kicad-wasm` M1 回归 | `node kicad-wasm\build\smoke-geometry.mjs` | **PASS**，exit 0；8/8 `kimath` 自测与动态 ABI PASS | [`kicad-wasm-m1-node.txt`](kicad-wasm-m1-node.txt) |
| 旧浏览器 M0/M1 回归 | 8765 服务 + `browser-smoke.mjs` / `browser-smoke-m1.mjs` | 均 **PASS**，exit 0 | [`browser-smoke-m0.txt`](browser-smoke-m0.txt)、[`browser-smoke-m1.txt`](browser-smoke-m1.txt) |
| 真实 DSH Web 工作台 | DSH `0.4.0-rc.1` Web profile `127.0.0.1:8780` + 便携 Node `24.24.0` + 无头 Chrome | **PASS**，exit 0；声明显示、8/8 自测、8051 解析 15,893 节点、拖拽后距离 `0 → 53` | [`dsh-workbench-smoke.txt`](dsh-workbench-smoke.txt)、[`workbench.png`](workbench.png) |

真实 DSH Web 冒烟额外断言了：

- 侧边栏出现 `EDA 工作台`，工作台进入 ready；
- 读取并保存的声明为 `Emscripten 7.0.5 / KiCad 10.0.5 / engine 0.1.0 / ABI 1`；
- 页面 `#autoeda-declaration` 实际渲染同一行声明；
- 原有 `kimath` 8/8、8051 解析与真实鼠标拖拽回归全部通过。

截图 [`workbench.png`](workbench.png) 为无头 Chrome 整页截图（489,349 字节），右上角可见声明，侧边栏可见 `EDA 工作台`，主面板保留 M0/M1 诊断结果。

## 已知边界与说明

- 构建日志中 CMake `4.2.0-rc1` 警告其不支持 Emscripten shared libraries。本目标构建普通可执行文件为 JS/WASM，不使用 shared library；构建实际成功并 exit 0，该警告非致命。
- 浏览器工作台当前仍通过包内预构建的 `kicad_wasm.wasm` 执行 M0/M1 诊断；本轮它读取并严格核对 `autoeda_engine` 的版本声明，但尚未把 Worker 的几何/解析命令切到 `autoeda_engine.wasm`。完整文档对象、读写属性与统一 JSON 命令信封在 Issue #3 完成。
- `autoeda_engine` 的 ABI 1 目前只包含 `ae_engine_abi()` 与真实 Kimath `SEG::Distance` 探针，不能当作完整 Eeschema/Pcbnew 引擎。
- `kicad-wasm/dist/` 仍不提交，但同版本预构建已复制到 `dsh-autoeda/prebuilt/kicad-wasm/` 并随 npm 包分发：安装或解包后的插件不再需要仓库 checkout 或本地构建即可运行 M0/M1 工作台；需要更新预构建时用 `build.ps1 -Publish` 同步。`kicad-wasm/dist/` 与 `autoeda-engine/dist/` 仍是本地构建输出（已忽略）。
- 本轮实际验证的是 `--clean` 删除 `build/out/` 后的重建；`kicad-source/` 缺失时自动执行 `git submodule update --init` 的分支已实现，但本轮未清空已初始化的子模块单独重测。生成目录与 `kicad-source/` 均未带入提交。

## 下一步

按 Issue #3《独立 WASM 引擎模块 autoeda_engine》继续：让浏览器 Worker 加载 `autoeda_engine.wasm`，实例化并读写真实 KiCad 文档对象，提供统一 JSON 命令信封与错误返回，并在真实无头 Chrome 中完成端到端冒烟。

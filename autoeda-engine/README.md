# autoeda-engine — 独立 WASM 引擎模块

`autoeda-engine/` 是浏览器内 KiCad 路线的独立 C++/Emscripten 引擎模块。它把 Kimath 等 KiCad 10.0.5
逻辑内核编译成 `autoeda_engine.wasm` 与 `autoeda_engine.js`，并提供一个只做声明、不参与编译的
[`versions.json`](versions.json) 作为版本事实源。旧的 `kicad-wasm/` 保持原位，继续承载 M0/M1 诊断与
DSH 工作台现有链路；两者并存，便于逐步迁移。

## 固定声明

| 字段 | 值 | 说明 |
| --- | --- | --- |
| `engine` | `0.1.0` | 本模块引擎版本 |
| `api` | `1` | C ABI 版本（`ae_engine_abi()` 返回 `1`） |
| `emscripten` | `7.0.5` | 固定构建工具链，仅声明，不写入 WASM 二进制 |
| `kicad` | `10.0.5` | `kicad-source/` 子模块的固定版本 |
| `artifact` | `autoeda_engine.wasm` | WASM 产物名 |
| `loader` | `autoeda_engine.js` | Emscripten loader 名 |
| `license` | `GPL-3.0-or-later` | 衍生自 KiCad C++ 的产物许可 |

`build.mjs` 在构建前核对两处真实版本：`emsdk/upstream/emscripten/emscripten-version.txt` 必须严格等于
`7.0.5`，`kicad-source/cmake/KiCadVersion.cmake` 中的 `KICAD_SEMANTIC_VERSION` 必须严格等于 `10.0.5`。
任一不一致都会直接失败；`tests/preflight.test.mjs` 用假的 Emscripten SDK 覆盖不匹配与匹配两种路径。

Emscripten 版本号是**声明性元数据**：C++ 源码不包含也不引用它，构建后还会检查 `autoeda_engine.wasm`
字节中不存在 `7.0.5` 字符串。版本声明由 `versions.json` 随产物一起交付。

## 一条命令构建与发布

前置：本机 `PATH` 中有 CMake 与 Ninja，Emscripten SDK 默认位于 `C:\work\emsdk`（可用 `--emsdk <path>`
或 `EMSDK` 覆盖），`kicad-source/` 子模块已初始化（缺失时脚本会自动 `git submodule update --init`）。

```powershell
# 干净构建到 autoeda-engine/dist/
node autoeda-engine\build\build.mjs --clean

# 干净构建并发布到 DSH 插件的预构建目录
node autoeda-engine\build\build.mjs --clean --publish
```

发布目录为：

```text
dsh-autoeda/prebuilt/autoeda-engine/
├─ autoeda_engine.js
├─ autoeda_engine.wasm
├─ versions.json
├─ package.json                    # {"type":"commonjs"}，标明 UMD loader 的 Node 模块边界
├─ LICENSE-GPL-3.0-or-later        # KiCad LICENSE.GPLv3 原文
├─ THIRD_PARTY_LICENSES.md         # KiCad LICENSE.README 第三方声明原文
└─ LICENSE-EMSCRIPTEN              # Emscripten MIT/NCSA 许可原文
```

`autoeda-engine/dist/` 与 `autoeda-engine/build/out/` 是本地生成目录，已由根 `.gitignore` 忽略；
`dsh-autoeda/prebuilt/autoeda-engine/` 是交付物，随 DSH 插件包提交。终端用户安装 DSH 插件后无需安装
Emscripten 或 KiCad 即可使用该预构建 WASM。

## 产物自检

```powershell
# 检查本地 dist/
node autoeda-engine\build\smoke-node.mjs

# 检查 DSH 插件内随包交付的 prebuilt/
node autoeda-engine\build\smoke-node.mjs --prebuilt

# 构建前版本声明与 Emscripten 不匹配测试
node --test autoeda-engine\tests\preflight.test.mjs
```

冒烟脚本会核对 `versions.json` 的固定字段、loader 导出、WASM 非空、Emscripten 版本字符串不存在、
GPL 与第三方许可文件存在、CommonJS 边界文件，并实例化真实 WASM 调用：

- `ae_engine_abi()` → `1`
- `ae_engine_probe_json()` → 调用 KiCad `SEG::Distance` 的自测，预期 25 / 实际 25 / PASS

## 源码布局

```text
autoeda-engine/
├─ CMakeLists.txt          # 独立目标 autoeda_engine；只读引用 kicad-source 与旧 wxshim
├─ versions.json           # 声明式版本事实源
├─ src/api/engine_api.cpp  # 新 ABI 适配层，不散落到 KiCad 的 C++ 文件
├─ build/build.mjs         # preflight、构建、WASM 版本字符串检查与 --publish
├─ build/smoke-node.mjs    # dist / prebuilt 冒烟
└─ tests/preflight.test.mjs
```

`kicad-source/` 始终保持只读，不把业务代码写进 KiCad 的任何 C++ 文件；新增入口统一放在
`autoeda-engine/src/api/`。当前 ABI 仅暴露最小探针（ABI 与 Kimath 自测），完整文档对象与 JSON 命令信封
属于后续 Issue #3。

## 许可

`autoeda_engine.wasm` 与 `autoeda_engine.js` 是 KiCad 10.0.5 C++ 源码的衍生构建产物，按
**GPL-3.0-or-later** 分发。构建与发布时会把 KiCad 的 GPL 文本、KiCad 第三方许可声明和 Emscripten
许可文本一并复制到产物目录；DSH 插件包的 `THIRD_PARTY_NOTICES.md` 也记录这些交付物。

# autoeda-engine — 独立 WASM 引擎模块

`autoeda-engine/` 是浏览器内 KiCad 路线的独立 C++/Emscripten 引擎模块。它把 KiCad 10.0.5 的
`libs/kimath` 几何内核、`TITLE_BLOCK` 文档对象与 `PAGE_INFO` 纸张对象编译成
`autoeda_engine.wasm` + `autoeda_engine.js`，并以 [`versions.json`](versions.json) 作为声明式版本事实源。
旧的 `kicad-wasm/` 保持原位，继续承载 M0/M1 诊断与既有工作台链路；两者并存。

## 固定声明

| 字段 | 值 | 说明 |
| --- | --- | --- |
| `engine` | `0.1.0` | 本模块引擎版本 |
| `api` | `1` | C ABI 版本（`ae_engine_abi()` 返回 `1`） |
| `emscripten` | `7.0.5` | 固定构建工具链，仅声明，不写入 WASM 二进制 |
| `kicad` | `10.0.5` | `versions.json` 声明的构建版本（`kicad-source/` 子模块已于 2026-12-29 升至 10.0.9，尚未按 10.0.9 重编） |
| `artifact` | `autoeda_engine.wasm` | WASM 产物名 |
| `loader` | `autoeda_engine.js` | Emscripten loader 名 |
| `license` | `GPL-3.0-or-later` | 衍生自 KiCad C++ 的产物许可 |

`build.mjs` 在构建前核对 `emsdk/upstream/emscripten/emscripten-version.txt` 与
`kicad-source/cmake/KiCadVersion.cmake` 的真实版本，任何不一致都会直接失败。Emscripten 版本号只作为
声明性元数据存在，构建后还会扫描 WASM 字节流确认 `7.0.5` 不存在。

## 命令总线与真实 KiCad 文档对象

C ABI 新增：

```cpp
extern "C" const char* ae_command_json( const char* aRequest );
```

统一 JSON 信封：

```json
{"id":"info-1","cmd":"engine.info"}
{"id":"info-1","cmd":"engine.info","ok":true,"result":{"abi":1,"core":"kicad-cpp","documentClass":"KICAD_TITLE_BLOCK+PAGE_INFO","commands":["engine.info","document.create","document.get","document.set"]}}
{"id":"doc-set","cmd":"document.set","title":"8051 最小系统","paper":"A4","portrait":false}
{"id":"bad","cmd":"document.set","paper":"NO_SUCH_PAPER"}
{"id":"bad","cmd":"document.set","ok":false,"error":{"code":"invalid_field","message":"unknown paper size: NO_SUCH_PAPER"}}
```

命令：

| 命令 | 行为 |
| --- | --- |
| `engine.info` | 返回 ABI、核心标识、文档对象类别与支持命令 |
| `document.create` | 按值创建一个新的 `TITLE_BLOCK` 与 A4 横向 `PAGE_INFO` |
| `document.get` | 返回当前对象的 JSON 快照；未创建时返回 `document_not_created` |
| `document.set` | 校验并写入 `title`、`date`、`revision`、`company`、`comments`、`paper`、`portrait` |

`document.set` 先在 `TITLE_BLOCK` / `PAGE_INFO` 副本上执行全部校验，再一次性提交，因此非法输入不会改变
已有 state。仅更新 `comments` 时会保留其他标题栏字段。`PAGE_INFO` 内部以 mil 存储纸张大小，快照输出毫米值
（例如 A4 为 `297.0022 × 210.0072 mm`）。

当前对象快照：

```json
{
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
```

**边界**：当前真实文档对象准确指 `TITLE_BLOCK` + `PAGE_INFO`（标题栏与纸张信息），不是完整 Eeschema
`SCHEMATIC` / `SCH_SCREEN`，尚未包含符号、导线、网络或 `.kicad_sch` 序列化。`kicad-wasm` 与
`kicad-source` 保持只读，新代码仅位于 `autoeda-engine/src/api/` 与 `autoeda-engine/src/compat/`；
headless wxBase/stream 兼容替身集中在 `src/compat/`（引擎自有、自包含：由 `kicad-wasm/src/wxshim`
只读 fork 后独立演进，`autoeda_engine` 的 include path 不再引用 `kicad-wasm/`，详见
[`src/compat/README.md`](src/compat/README.md)）。

## 构建与发布

前置：本机 `PATH` 有 CMake 与 Ninja，Emscripten SDK 默认位于 `C:\work\emsdk`（可用 `--emsdk <path>`
或 `EMSDK` 覆盖），`kicad-source/` 子模块已初始化。

```powershell
# 干净构建到 autoeda-engine/dist/
node autoeda-engine\build\build.mjs --clean

# 干净构建并发布到 DSH 插件的预构建目录
node autoeda-engine\build\build.mjs --clean --publish
```

发布目录 `dsh-autoeda/prebuilt/autoeda-engine/` 包含 `autoeda_engine.js`、`autoeda_engine.wasm`、
`versions.json`、`package.json`（`{"type":"commonjs"}`）、GPL/第三方/Emscripten 许可原文。
`autoeda-engine/dist/` 与 `autoeda-engine/build/out/` 为本地生成目录（已忽略）。

## 产物自检

```powershell
node autoeda-engine\build\smoke-node.mjs
node autoeda-engine\build\smoke-node.mjs --prebuilt
node --test autoeda-engine\tests\preflight.test.mjs
```

烟测核对声明字段、loader/WASM、许可、ABI、真实 KiCad `SEG::Distance` 探针、`engine.info` JSON 信封、
`document.create` / `set` / `get`、comments-only 保留、失败信封与原子性，并实时实例化真实 WASM。

Issue #3 的端到端实测与截图记录见
[`docs/wasm-milestones/2026-12-28-autoeda-engine/README.md`](../docs/wasm-milestones/2026-12-28-autoeda-engine/README.md)。

## 源码布局

```text
autoeda-engine/
├─ CMakeLists.txt              # 独立目标 autoeda_engine；只读引用 kicad-source，不引用 kicad-wasm
├─ versions.json               # 声明式版本事实源
├─ src/api/engine_api.cpp      # ABI、版本探针与 Kimath 自测探针
├─ src/api/command_bus.cpp     # ae_command_json 命令总线与 KiCad 文档对象桥接
├─ src/compat/                 # 集中式 headless wxBase/stream 兼容层
├─ build/build.mjs             # preflight、构建、版本字符检查与 --publish
├─ build/smoke-node.mjs        # dist / prebuilt 烟测
└─ tests/preflight.test.mjs
```

## 许可

`autoeda_engine.wasm` 与 `autoeda_engine.js` 是 KiCad 10.0.5 C++ 源码的衍生构建产物，按
**GPL-3.0-or-later** 分发。构建与发布时会复制 KiCad GPL 文本、KiCad 第三方许可声明与 Emscripten
许可到产物目录；DSH 插件包的 `THIRD_PARTY_NOTICES.md` 也记录这些交付物。

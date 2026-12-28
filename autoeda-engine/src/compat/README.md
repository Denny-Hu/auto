# autoeda-engine compat — 引擎自有的 headless wxBase 兼容层

本目录是 `autoeda_engine.wasm` 自己的兼容层（集中式），构建时**只**把
`autoeda-engine/src/compat` 加入 include path，不再引用 `kicad-wasm/src/wxshim`。
`kicad-wasm` 模块保留自己的 `wxshim`，两者互不依赖。

## 文件来源与分工

- `wx/defs.h`、`wx/debug.h`、`wx/log.h`、`wx/filename.h`、`wx/file.h`、`wx/ffile.h`、
  `wx/string.h`、`config.h`：从 `kicad-wasm/src/wxshim` 只读 fork 而来（逐字复制，仅改头部
  注释与日志组件名 `kicad-wasm` → `autoeda-engine`）。引擎需要它们时由本目录独立演进，
  不再回头修改 `kicad-wasm`。
- `wx/arrstr.h`：fork 后新增 `wxArrayString::Add( const wxString&, size_t )`，供 KiCad
  `TITLE_BLOCK::SetComment` 补齐空行时使用（`kicad-source/include/title_block.h`）。
- `wx/stream.h`：`richio.h` 声明解析所需的最小 stream 占位。
- `ae_wx_prelude.h`：通过 `-include` 强制包含到编译 `common/page_info.cpp`、
  `src/api/command_bus.cpp`、`src/compat/compat.cpp`，提供 KiCad 期望的 wx 常量
  （`wxEmptyString`、`wxPrintOrientation`、`wxPaperSize`）。
- `compat.cpp`：`TITLE_BLOCK::Format` 的链接占位与 `Mm2mils` / `Mils2mm` 实现。

## 约定

- KiCad 上游（`kicad-source/`）与 `kicad-wasm/` 保持零改动；新编译切片若需要额外的
  headless wxBase 符号，只在 `autoeda-engine/src/compat/` 内补齐。
- 本目录中的替身只覆盖已编译 KiCad 切片实际用到的符号，不是完整 wxWidgets。

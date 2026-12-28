# 逻辑层无 UI：wxBase 进 WASM，wx GUI 全部剪掉

KiCad 与 wxWidgets 深度耦合（含 `#include <wx/…>` 的文件：common 406/863、pcbnew 466/1403、eeschema 303/833），且 wxWidgets 没有官方 Emscripten/WASM 目标。决定只把非 GUI 的 wxBase 编进 WASM，所有 wx GUI（对话框、进度条、报告窗口）剪掉、以 headless 等价物替换；WASM 逻辑层不携带任何 UI，界面一律由 React 工作台重建。

## Consequences

- 逻辑层只通过命令与对象接口同工作台对话。
- EDA 计算全部在浏览器内完成；DSH 的 Node host 只做会话、编排、模型代理与导出落盘，不再起本地 Python / `kicad-cli` 子进程。

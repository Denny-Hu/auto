# 把 KiCad 自身的 C++ 核心编译为 WASM，在浏览器内运行

目标是在浏览器里走完 sch → pcb → pkg → gerber 的完整 EDA 流程，不依赖本机安装 KiCad 或任何本地子进程。因此引擎采用 KiCad 自己的 C++ 核心（文档模型、ERC/DRC、交互布线器、导出器）经 Emscripten 编译得到的 WASM，而不用 TypeScript 重写 EDA 引擎，也不采用浏览器前端调用本地 headless KiCad 的做法。

## Considered Options

- **TypeScript 重写（tscircuit 生态）**：起步快，但以 circuit-json 为内部真值，`.kicad_sch` / `.kicad_pcb` 只有互操作子集，ERC/DRC 与推挤布线要另起炉灶。
- **浏览器前端 + 本地 headless KiCad（kicad-cli）**：最快，但功能不在浏览器里，与目标相悖。
- **KiCad C++ → Emscripten WASM**（采用）：复用 KiCad 10.0.9 的文档、规则、路由器与导出器；代价是必须处理 wxWidgets 耦合，并且不能用 KiCad 的桌面 UI。

## Consequences

- KiCad 的 wxWidgets 界面不进入浏览器；工作台 UI 另建（见 ADR 0002）。
- WASM 产物是 KiCad 的衍生作品，继承 GPLv3；项目接受 WASM 产物、构建脚本与补丁按 GPLv3 发布。
- 所有 EDA 计算在浏览器内完成；DSH 的 Node host 只做会话、编排、模型代理与导出落盘。
- 构建链新增 Emscripten 工具链，KiCad 子模块固定在 10.0.9。

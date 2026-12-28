# 交互复用 KiCad 原生工具状态机，2D 画布走 GAL OpenGL → WebGL2

`pcbnew/router` 的 PNS 推挤布线器（85 个文件仅 14 个碰 wx）与 `eeschema/tools` 的拖拽/连线工具编译进 WASM，作为交互内核；React 只转发指针事件并承载外围控件。2D 画布采用 `common/gal` 的 OpenGL/GLSL 后端，对 Emscripten 的 WebGL2（GLES3）编译。

## Considered Options

- **React 重写拖拽/连线**：要重新发明推挤、走线、橡皮筋等成熟逻辑，正是「连线、移动会不会出问题」的风险来源。
- **Cairo GAL → Canvas2D**：纯 CPU，交互重绘慢。
- **只读矢量（plotter → SVG）**：不能交互。

## Consequences

- 高频交互（拖动、连线、推挤）不进入 React 状态循环。
- three.js 负责三维视图与覆盖层渲染。

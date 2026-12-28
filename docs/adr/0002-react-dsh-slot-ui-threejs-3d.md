# 工作台 UI 用 React 的 DSH 原生 slot 插件，3D 用 three.js

工作台要长在 DeepSeek Harness Web 客户端里，而该客户端本身就是 React（ui-slots / ui-renderer / ui-* 包）；三维渲染用与框架无关的 three.js。于是 UI 用 React 组件经 DSH 原生 slot 注册，而不是独立的 Vue 3 外壳或 iframe。

## Considered Options

- **Vue 3 独立应用 / iframe 嵌入**：DSH Web 客户端是 React，Vue 只能跨边界接入；焦点、快捷键、拖拽捕获与剪贴板边界会直接伤害「连线、移动」这类交互。
- **React + DSH 原生 slot**（采用）：与宿主共享会话上下文与事件通路；高频交互不经过框架响应式。

## Consequences

- 拖动器件、连线、推挤布线由引擎直接处理指针事件并重绘，不进入 React 状态循环。
- three.js 只承担三维视图与覆盖层的渲染。

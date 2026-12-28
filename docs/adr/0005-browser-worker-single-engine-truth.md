# 浏览器 Web Worker 里的唯一一份 WASM 引擎是设计真值

DSH Web 的 Host 与浏览器是两个进程。决定以浏览器 Web Worker 中唯一一份 WASM 引擎为设计真值；DSH host 的 agent 工具调用经 Remote 通道转发进 Worker，页面没开时工具报错提示。人与 AI 在同一个引擎实例上交互式编辑。

## Consequences

- host 不跑第二份引擎，也不靠文件同步来对齐两边状态。
- 会话页面没打开时，agent 的 EDA 工具不可用。

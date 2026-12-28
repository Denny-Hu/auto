# 浏览器内 KiCad：WASM 里程碑

按时间顺序记录 KiCad C++ → Emscripten WASM 引擎的每一个可验证切片。每个条目都只陈述实际构建、实测输出与仍在边界外的能力。

| 日期 | 里程碑 | 结果 | 记录 |
| --- | --- | --- | --- |
| 2026-12-28 | M0：`libs/sexpr` 在 WASM 中解析并往返 8051 `.kicad_sch` | PASS | [2026-12-28-m0-sexpr](2026-12-28-m0-sexpr/README.md) |
| 2026-12-28 | M1：`libs/kimath` 几何内核在 WASM 中运行 + 浏览器可拖拽诊断 | PASS | [2026-12-28-m1-kimath](2026-12-28-m1-kimath/README.md) |
| 2026-12-28 | DSH Web：React slot 工作台 + 同源 `/autoeda-wasm` Worker / WASM | PASS | [2026-12-28-dsh-slot](2026-12-28-dsh-slot/README.md) |
| 2026-12-28 | Issue #2：独立 autoeda_engine 构建、声明核对与 DSH 预构建交付（含 kicad-wasm 自包含预构建） | PASS | [2026-12-28-wasm-build](2026-12-28-wasm-build/README.md) |
| 2026-12-28 | Issue #3：独立 autoeda_engine 命令总线、真实 KiCad TITLE_BLOCK + PAGE_INFO 文档对象与浏览器 Worker 端到端 | PASS | [2026-12-28-autoeda-engine](2026-12-28-autoeda-engine/README.md) |

## 复现入口

- 源码与构建说明：[`kicad-wasm/README.md`](../../kicad-wasm/README.md)、[`autoeda-engine/README.md`](../../autoeda-engine/README.md)
- 架构决策：[`docs/adr/`](../adr/)
- 领域词汇：[`GLOSSARY.md`](../../GLOSSARY.md)

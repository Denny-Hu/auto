# 演示运行归档（demo-runs）

本目录保存**真实运行**留下的原始事件流与窗口截图，作为设计文档之外的实测证据。运行时产物目录
`autoeda-out/` 已被 `.gitignore` 忽略；需要长期留存的时间流与截图按运行归档到这里。

## 目录约定

每次演示一个文件夹，命名为 `<YYYY-MM-DD>-<示例>-<模式>`：

```text
docs/demo-runs/<YYYY-MM-DD>-<示例>-<模式>/
├── README.md                 # 运行参数、出处说明、时间线表、最终结果、复现命令、边界
├── *.progress.jsonl          # CLI 自动落盘的 NDJSON 进度日志（与运行产物逐字节一致的副本）
├── *.stdout.jsonl            # 可选：捕获脚本记录的 stdout 原始流
└── screenshots/              # 可选：真实 KiCad 窗口截图 + manifest.json
```

约定：

- NDJSON 事件流保留原始字节（UTF-8、LF、无 BOM），不改写、不重排；README 里的时间线由它整理而来。
- 截图与时间流若不是同一次运行，必须在对应 `README.md` 里写明各自出处。
- 只归档事件流、截图与清单，不归档可由复现命令重新生成的 `.kicad_sch`／`.kicad_pro`／导出文件。

## 归档列表

| 目录 | 日期 | 示例 | 模式 | 时间流 | 截图 |
| --- | --- | --- | --- | --- | --- |
| [`2026-12-27-8051-progressive`](2026-12-27-8051-progressive/README.md) | 2026-12-27 | 8051 单片机最小系统 | 渐进生成 + KiCad 自动刷新（`generate_progressive`） | 17:46 运行：`8051_min_system.progress.jsonl`（`stage_delay_ms=6000`，`elapsed_ms=36130.5`，4 阶段 `refreshed`，ERC 0 error / 0 warning）；17:30 运行：`8051_progressive_demo.stdout.jsonl`（`stage_delay_ms=2500`，`elapsed_ms=38175.3`） | `screenshots/`：4 张阶段图 + 最终窗口 + 2×2 拼版 + `manifest.json`（对应 17:30 运行） |

相关设计文档：[`progressive-generation-and-auto-refresh.md`](../progressive-generation-and-auto-refresh.md)、
[`schematic-generation-summary.md`](../schematic-generation-summary.md)。

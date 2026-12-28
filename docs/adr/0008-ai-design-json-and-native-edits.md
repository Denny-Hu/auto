# 新建设计走设计 JSON，编辑走 KiCad 原生文件

AI 新建设计继续输入结构化设计 JSON（components / nets），由引擎生成 `.kicad_sch` 与 `.kicad_pcb`；对已有设计的修改直接读写 KiCad 原生文件（或同一引擎对象）。

## Consequences

- 设计 JSON 是创作阶段的输入语法，KiCad 原生文件才是设计的持久真值。

# AutoEDA

DeepSeek Harness × KiCad 项目的语言。它只约定词是什么，不规定怎么实现。

## 浏览器工作台

**工作台 (Workbench)**:
嵌在 DeepSeek Harness Web 客户端里、由人查看和操作电子设计的界面。
_Avoid_: KiCad 界面, 编辑器窗口

**引擎 (Engine)**:
在浏览器里执行、拥有设计状态，并回答几何、规则与制造数据问题的 KiCad 逻辑本体。
_Avoid_: 后端, 引擎服务, 服务端

**3D 视图**:
工作台里以三维方式呈现 PCB 与器件模型的视图。
_Avoid_: 3D 预览器, 渲染器

**阶段快照 (Stage snapshot)**:
渐进生成中发布的每一份完整且合法的 `.kicad_sch`。
_Avoid_: 中间状态, 动画帧, 草稿

**封装包 (PKG)**:
从 **PCB** 走向制造所需的封装与贴装资料：footprint 分配、BOM（含 DNP/变体）、CPL 贴片坐标；不含采购、结构外壳与 3D 装配。
_Avoid_: 物料包, 生产包

**设计 JSON (Design JSON)**:
AI 新建设计时输入的结构化描述（components / nets），由 **引擎** 展开成 KiCad 原生文件。
_Avoid_: 原理图文件, 输入文件

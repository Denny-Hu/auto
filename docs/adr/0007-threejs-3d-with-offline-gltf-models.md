# 3D 用 three.js 渲染，器件模型离线转成 glTF，不把 OpenCASCADE 编进 WASM

KiCad 的三维模型靠 OpenCASCADE 读 STEP（`plugins/3d/oce/loadmodel.cpp`），three.js 只吃 glTF/GLB。决定 three.js 渲染 PCB 本体（板框、铜层、阻焊、丝印、孔），器件模型用离线从 KiCad 官方 STEP/WRL 转好的 glTF 资产库，浏览器不编 OCC。

## Consequences

- 3D 资产换成了 glTF 格式，与 KiCad 官方 3D 模型库之间存在一次离线转换。

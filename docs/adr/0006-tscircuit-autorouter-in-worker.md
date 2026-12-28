# 自动布线借用 Worker 里的 tscircuit-autorouter，KiCad DRC 当裁判

KiCad 10 只有自动摆放（`pcbnew/autorouter` 的 `AR_AUTOPLACER`）与交互式 PNS，没有自动走线器；Specctra DSN/SES 只能对接外部 Freerouting。决定在 Worker 里接纯 TS 的 tscircuit-autorouter（MIT），自写 BOARD ↔ SimpleRouteJson 几何翻译，布完回写 BOARD 并跑 KiCad DRC；若对 DIP-40 双面板不达标，再退到自研/移植 C++ 自动布线器。

## Consequences

- KiCad DRC 永远是裁判；自动布线器是可替换件。

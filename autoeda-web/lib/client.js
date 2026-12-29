// DSH Web client bundle for @auto/dsh-autoeda.
// Hand-written ESM-compatible CJS factory: no build step, JSX, or npm dependencies.
window.__ModuleLoader__.load({
  id: '@auto/dsh-autoeda',
  factory: function (require) {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    var React = require('react')
    var h = React.createElement

    var PANEL_ID = 'autoeda'
    var WORKER_URL = '/autoeda-wasm/worker.js'
    var BRIDGE_URL = '/autoeda-bridge'
    var SAMPLE_URL = '/autoeda-wasm/sample.kicad_sch'
    var VERSIONS_URL = '/autoeda-wasm/versions.json'

    var INITIAL_SEGMENTS = [
      { name: 'A', color: '#58d8ff', x1: 20, y1: 30, x2: 150, y2: 115 },
      { name: 'B', color: '#ffb45e', x1: 20, y1: 115, x2: 150, y2: 30 },
    ]

    var STAGES = [
      { id: '01', name: 'SCH', sub: '原理图解析', mark: 'M0 LIVE', live: true },
      { id: '02', name: 'PCB', sub: '布局 / DRC', mark: '后续', live: false },
      { id: '03', name: 'PKG', sub: '封装映射', mark: '后续', live: false },
      { id: '04', name: 'Gerber', sub: '制造输出', mark: '后续', live: false },
    ]

    var CSS = `
.ax-shell {
  --ax-bg: #071019;
  --ax-panel: rgba(11, 23, 36, 0.86);
  --ax-panel-2: rgba(14, 29, 44, 0.72);
  --ax-border: rgba(126, 176, 216, 0.17);
  --ax-border-strong: rgba(89, 205, 244, 0.38);
  --ax-text: #e9f4fd;
  --ax-muted: #8fa8bd;
  --ax-faint: #607b91;
  --ax-cyan: #58d8ff;
  --ax-green: #52e0a4;
  --ax-amber: #ffb45e;
  --ax-mono: "Cascadia Code", "JetBrains Mono", Consolas, ui-monospace, monospace;
  box-sizing: border-box;
  height: 100%;
  min-height: 100%;
  overflow-y: auto;
  color: var(--ax-text);
  color-scheme: dark;
  background:
    radial-gradient(1050px 520px at 12% -12%, rgba(28, 128, 194, 0.24), transparent 66%),
    radial-gradient(820px 440px at 102% -4%, rgba(27, 173, 146, 0.13), transparent 68%),
    linear-gradient(180deg, #071019 0%, #08131f 47%, #060d15 100%);
  font-family: "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", system-ui, sans-serif;
  scrollbar-color: rgba(88, 216, 255, 0.28) transparent;
  scrollbar-width: thin;
}
.ax-shell *, .ax-shell *::before, .ax-shell *::after { box-sizing: border-box; }
.ax-inner { width: 100%; max-width: 1480px; margin: 0 auto; padding: 30px 34px 42px; }
.ax-hero { display: flex; align-items: flex-start; justify-content: space-between; gap: 28px; margin-bottom: 22px; }
.ax-eyebrow { display: flex; align-items: center; gap: 9px; color: #73d9f7; font: 700 11px/1.2 var(--ax-mono); letter-spacing: 0.16em; }
.ax-eyebrow-mark { width: 8px; height: 8px; border-radius: 2px; background: var(--ax-cyan); box-shadow: 0 0 16px rgba(88, 216, 255, 0.85); transform: rotate(45deg); }
.ax-title { margin: 10px 0 8px; font-size: clamp(30px, 3.2vw, 46px); line-height: 1.06; letter-spacing: -0.045em; font-weight: 720; color: #f2f9ff; }
.ax-title span { color: var(--ax-cyan); }
.ax-subtitle { max-width: 820px; margin: 0; color: var(--ax-muted); font-size: 14px; line-height: 1.75; }
.ax-hero-side { min-width: 280px; display: flex; flex-direction: column; align-items: flex-end; gap: 10px; padding-top: 3px; }
.ax-status { display: inline-flex; align-items: center; gap: 9px; max-width: 390px; padding: 9px 13px; border: 1px solid var(--ax-border); border-radius: 999px; background: rgba(10, 22, 34, 0.78); color: #cfe3f4; font: 600 11px/1.35 var(--ax-mono); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.035); }
.ax-status.ready { border-color: rgba(82, 224, 164, 0.35); color: #c9f8e5; background: rgba(13, 48, 41, 0.56); }
.ax-status.error { border-color: rgba(255, 105, 123, 0.42); color: #ffd4da; background: rgba(66, 21, 31, 0.62); }
.ax-pulse { flex: 0 0 auto; width: 7px; height: 7px; border-radius: 50%; background: var(--ax-amber); box-shadow: 0 0 0 4px rgba(255, 180, 94, 0.11); animation: ax-pulse 1.8s ease-in-out infinite; }
.ax-status.ready .ax-pulse { background: var(--ax-green); box-shadow: 0 0 0 4px rgba(82, 224, 164, 0.11), 0 0 14px rgba(82, 224, 164, 0.7); }
.ax-status.error .ax-pulse { background: #ff6579; animation: none; }
.ax-version { color: var(--ax-faint); font: 500 10px/1.45 var(--ax-mono); text-align: right; }
@keyframes ax-pulse { 0%, 100% { opacity: 0.58; transform: scale(0.9); } 50% { opacity: 1; transform: scale(1.08); } }

.ax-pipeline { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin-bottom: 20px; }
.ax-stage { position: relative; display: flex; align-items: center; gap: 12px; min-height: 70px; padding: 12px 14px; border: 1px solid var(--ax-border); border-radius: 13px; background: rgba(9, 20, 32, 0.64); overflow: hidden; }
.ax-stage::after { content: ''; position: absolute; inset: auto 0 0 0; height: 2px; background: linear-gradient(90deg, transparent, rgba(119, 162, 195, 0.26), transparent); opacity: 0.7; }
.ax-stage.live { border-color: var(--ax-border-strong); background: linear-gradient(145deg, rgba(16, 50, 68, 0.92), rgba(10, 28, 43, 0.82)); box-shadow: 0 12px 34px rgba(1, 11, 20, 0.3), inset 0 1px 0 rgba(255, 255, 255, 0.055); }
.ax-stage.live::after { background: linear-gradient(90deg, transparent, var(--ax-cyan), transparent); box-shadow: 0 0 14px rgba(88, 216, 255, 0.6); }
.ax-stage-id { display: grid; place-items: center; width: 32px; height: 32px; flex: 0 0 auto; border: 1px solid rgba(129, 173, 208, 0.18); border-radius: 9px; color: var(--ax-faint); font: 700 10px/1 var(--ax-mono); }
.ax-stage.live .ax-stage-id { border-color: rgba(88, 216, 255, 0.32); color: var(--ax-cyan); background: rgba(88, 216, 255, 0.08); }
.ax-stage-copy { min-width: 0; flex: 1; }
.ax-stage-name { color: #b9c9d7; font: 700 14px/1.25 var(--ax-mono); letter-spacing: 0.04em; }
.ax-stage.live .ax-stage-name { color: #f1fbff; }
.ax-stage-sub { margin-top: 4px; color: var(--ax-faint); font-size: 11px; }
.ax-stage-mark { align-self: flex-start; padding: 3px 7px; border-radius: 999px; color: #6f879b; background: rgba(119, 153, 181, 0.08); font: 700 9px/1.25 var(--ax-mono); white-space: nowrap; }
.ax-stage.live .ax-stage-mark { color: #9cecff; background: rgba(88, 216, 255, 0.11); }
.ax-grid { display: grid; grid-template-columns: minmax(0, 1.42fr) minmax(340px, 0.88fr); gap: 16px; align-items: start; }
.ax-stack { display: grid; gap: 16px; }
.ax-card { border: 1px solid var(--ax-border); border-radius: 16px; background: linear-gradient(150deg, rgba(15, 30, 46, 0.89), rgba(8, 19, 31, 0.88)); box-shadow: 0 18px 52px rgba(0, 7, 14, 0.32), inset 0 1px 0 rgba(255, 255, 255, 0.035); overflow: hidden; }
.ax-card-head { display: flex; align-items: center; justify-content: space-between; gap: 14px; padding: 17px 18px 13px; }
.ax-card-title { margin: 0; color: #e7f3fc; font-size: 15px; line-height: 1.3; font-weight: 680; letter-spacing: -0.01em; }
.ax-card-kicker { margin-top: 4px; color: var(--ax-faint); font: 500 10px/1.4 var(--ax-mono); letter-spacing: 0.04em; }
.ax-chips { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 6px; }
.ax-chip { padding: 4px 8px; border: 1px solid rgba(125, 173, 208, 0.16); border-radius: 999px; color: #91a9bd; background: rgba(100, 139, 171, 0.07); font: 600 9px/1.3 var(--ax-mono); white-space: nowrap; }
.ax-chip.accent { border-color: rgba(88, 216, 255, 0.24); color: #9cecff; background: rgba(88, 216, 255, 0.08); }

.ax-canvas-wrap { position: relative; height: 438px; margin: 0 14px; border: 1px solid rgba(112, 165, 205, 0.21); border-radius: 14px; background: #07111b; overflow: hidden; box-shadow: inset 0 0 46px rgba(0, 3, 8, 0.66); }
.ax-canvas-wrap::before, .ax-canvas-wrap::after { position: absolute; z-index: 2; top: 13px; color: rgba(139, 178, 207, 0.48); font: 600 9px/1.2 var(--ax-mono); letter-spacing: 0.1em; pointer-events: none; }
.ax-canvas-wrap::before { content: 'WORLD 180 × 140 IU'; left: 15px; }
.ax-canvas-wrap::after { content: 'DRAG ENDPOINTS'; right: 15px; }
.ax-canvas { display: block; width: 100%; height: 100%; outline: none; cursor: grab; touch-action: none; }
.ax-canvas.dragging { cursor: grabbing; }
.ax-geom-metrics { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; padding: 12px 14px 14px; }
.ax-metric { min-width: 0; padding: 11px 12px; border: 1px solid rgba(119, 163, 198, 0.13); border-radius: 11px; background: rgba(7, 17, 28, 0.64); }
.ax-metric-label { display: block; color: var(--ax-faint); font: 600 9px/1.3 var(--ax-mono); letter-spacing: 0.06em; text-transform: uppercase; }
.ax-metric-value { display: block; margin-top: 6px; color: #eaf7ff; font: 650 16px/1.25 var(--ax-mono); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ax-metric-value.good { color: var(--ax-green); }
.ax-metric-value.cyan { color: var(--ax-cyan); }
.ax-metric-value.amber { color: var(--ax-amber); }

.ax-selftest-summary { padding: 4px 8px; border: 1px solid rgba(82, 224, 164, 0.22); border-radius: 999px; color: #a7f4d7; background: rgba(82, 224, 164, 0.07); font: 700 10px/1.3 var(--ax-mono); white-space: nowrap; }
.ax-selftest-summary.pending { border-color: rgba(255, 180, 94, 0.2); color: #ffd09a; background: rgba(255, 180, 94, 0.07); }
.ax-test-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; padding: 0 14px 15px; }
.ax-test-item { display: flex; align-items: center; gap: 7px; min-width: 0; padding: 7px 8px; border: 1px solid rgba(119, 163, 198, 0.1); border-radius: 8px; background: rgba(6, 16, 27, 0.59); }
.ax-test-dot { width: 5px; height: 5px; flex: 0 0 auto; border-radius: 50%; background: #496176; }
.ax-test-item.pass .ax-test-dot { background: var(--ax-green); box-shadow: 0 0 8px rgba(82, 224, 164, 0.68); }
.ax-test-item.fail .ax-test-dot { background: #ff6579; box-shadow: 0 0 8px rgba(255, 101, 121, 0.6); }
.ax-test-name { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; color: #a8bfd2; font: 500 9px/1.35 var(--ax-mono); white-space: nowrap; }
.ax-test-status { flex: 0 0 auto; color: #657f94; font: 700 8px/1.2 var(--ax-mono); }
.ax-test-item.pass .ax-test-status { color: #80e9c2; }
.ax-test-item.fail .ax-test-status { color: #ff8999; }
.ax-placeholder { padding: 4px 16px 18px; color: var(--ax-faint); font: 500 11px/1.6 var(--ax-mono); }
.ax-placeholder-lines { display: grid; grid-template-columns: 1fr 1fr; gap: 7px; }
.ax-placeholder-line { height: 28px; border-radius: 8px; background: linear-gradient(90deg, rgba(96, 128, 154, 0.08), rgba(96, 128, 154, 0.16), rgba(96, 128, 154, 0.08)); background-size: 220% 100%; animation: ax-shimmer 1.7s linear infinite; }
@keyframes ax-shimmer { to { background-position: -220% 0; } }

.ax-parser-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 17px 18px 12px; }
.ax-parser-summary { color: #8fe9ff; font: 600 10px/1.4 var(--ax-mono); text-align: right; }
.ax-stat-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 7px; padding: 0 14px 12px; }
.ax-stat { min-width: 0; padding: 9px 10px; border: 1px solid rgba(119, 163, 198, 0.1); border-radius: 9px; background: rgba(6, 16, 27, 0.56); }
.ax-stat-label { display: block; color: #617c92; font: 600 8px/1.3 var(--ax-mono); letter-spacing: 0.055em; text-transform: uppercase; }
.ax-stat-value { display: block; margin-top: 5px; overflow: hidden; text-overflow: ellipsis; color: #d9ebf8; font: 650 13px/1.3 var(--ax-mono); white-space: nowrap; }
.ax-sample-row { display: flex; flex-wrap: wrap; gap: 6px; padding: 0 14px 15px; }
.ax-sample-note { padding: 0 18px 16px; color: #698399; font-size: 11px; line-height: 1.65; }
.ax-edit { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; padding: 0 14px 10px; }
.ax-edit-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.ax-edit-field span { color: #617c92; font: 600 8px/1.3 var(--ax-mono); letter-spacing: 0.055em; text-transform: uppercase; }
.ax-edit-field input { min-width: 0; padding: 7px 9px; border: 1px solid rgba(119, 163, 198, 0.22); border-radius: 8px; background: rgba(6, 16, 27, 0.72); color: #d9ebf8; font: 600 12px/1.3 var(--ax-mono); }
.ax-edit-field input:focus { outline: none; border-color: rgba(88, 216, 255, 0.55); }
.ax-edit-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 0 14px 14px; }
.ax-apply { padding: 8px 14px; border: 1px solid rgba(88, 216, 255, 0.4); border-radius: 8px; color: #e7f7ff; background: rgba(88, 216, 255, 0.14); font: 650 11px/1.2 var(--ax-mono); cursor: pointer; }
.ax-apply:hover { background: rgba(88, 216, 255, 0.24); }
.ax-apply:disabled { opacity: 0.5; cursor: default; }
.ax-edit-note { color: #698399; font-size: 11px; line-height: 1.5; }
.ax-edit-error { color: #ffb3bf; font: 600 11px/1.4 var(--ax-mono); }
.ax-error { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 16px; padding: 13px 15px; border: 1px solid rgba(255, 101, 121, 0.32); border-radius: 12px; background: rgba(61, 18, 28, 0.72); }
.ax-error-copy { min-width: 0; color: #ffd2d9; font-size: 12px; line-height: 1.55; }
.ax-error-copy strong { display: block; margin-bottom: 2px; font-size: 13px; }
.ax-retry { flex: 0 0 auto; padding: 8px 13px; border: 1px solid rgba(255, 138, 153, 0.4); border-radius: 8px; color: #ffe4e8; background: rgba(255, 101, 121, 0.15); font: 650 11px/1.2 var(--ax-mono); cursor: pointer; }
.ax-retry:hover { background: rgba(255, 101, 121, 0.24); }
.ax-footnote { display: flex; align-items: flex-start; gap: 9px; margin-top: 16px; padding: 12px 14px; border: 1px dashed rgba(118, 164, 199, 0.17); border-radius: 11px; color: #70899e; font-size: 11px; line-height: 1.65; }
.ax-footnote-mark { flex: 0 0 auto; margin-top: 2px; color: var(--ax-cyan); font: 700 10px/1.5 var(--ax-mono); }

@media (max-width: 1120px) {
  .ax-grid { grid-template-columns: minmax(0, 1fr); }
  .ax-hero { flex-direction: column; }
  .ax-hero-side { align-items: flex-start; min-width: 0; }
  .ax-version { text-align: left; }
}
@media (max-width: 760px) {
  .ax-inner { padding: 22px 18px 32px; }
  .ax-pipeline { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .ax-test-grid { grid-template-columns: minmax(0, 1fr); }
  .ax-canvas-wrap { height: 360px; margin: 0 10px; }
  .ax-geom-metrics { grid-template-columns: minmax(0, 1fr); padding: 10px; }
  .ax-stat-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
`

    function geometryRequest(segments) {
      var a = segments[0]
      var b = segments[1]
      return {
        ax: a.x1, ay: a.y1, bx: a.x2, by: a.y2,
        cx: b.x1, cy: b.y1, dx: b.x2, dy: b.y2,
      }
    }

    function formatNumber(value) {
      if (value === null || value === undefined) return '—'
      return Number(value).toLocaleString('en-US')
    }

    function hitLabel(result) {
      if (!result) return '—'
      return result.hit ? '(' + result.hit[0] + ', ' + result.hit[1] + ')' : '不相交'
    }

    function AutoedaIcon(props) {
      var size = props && props.size ? props.size : 20
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.65, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
        h('rect', { x: 6, y: 6, width: 12, height: 12, rx: 2.5 }),
        h('path', { d: 'M9.5 3v3M14.5 3v3M9.5 18v3M14.5 18v3M3 9.5h3M3 14.5h3M18 9.5h3M18 14.5h3' }),
        h('path', { d: 'M9 12h6M12 9v6', opacity: 0.72 }),
      )
    }

    function StageRail() {
      return h('div', { className: 'ax-pipeline', 'aria-label': 'EDA 流程阶段' },
        STAGES.map(function (stage) {
          return h('div', { key: stage.id, className: 'ax-stage' + (stage.live ? ' live' : '') },
            h('div', { className: 'ax-stage-id' }, stage.id),
            h('div', { className: 'ax-stage-copy' },
              h('div', { className: 'ax-stage-name' }, stage.name),
              h('div', { className: 'ax-stage-sub' }, stage.sub),
            ),
            h('div', { className: 'ax-stage-mark' }, stage.mark),
          )
        }),
      )
    }

    function validateDeclaration(value) {
      var declaration = value && typeof value === 'object' ? value : {}
      if (declaration.emscripten !== '7.0.5') throw new Error('versions.json: expected Emscripten 7.0.5, got ' + declaration.emscripten)
      if (declaration.kicad !== '10.0.5') throw new Error('versions.json: expected KiCad 10.0.5, got ' + declaration.kicad)
      if (declaration.api !== 1) throw new Error('versions.json: expected ABI 1, got ' + declaration.api)
      if (declaration.artifact !== 'autoeda_engine.wasm') throw new Error('versions.json: unexpected artifact ' + declaration.artifact)
      if (declaration.loader !== 'autoeda_engine.js') throw new Error('versions.json: unexpected loader ' + declaration.loader)
      if (declaration.license !== 'GPL-3.0-or-later') throw new Error('versions.json: unexpected license ' + declaration.license)
      if (declaration.engine !== '0.1.0') throw new Error('versions.json: expected engine 0.1.0, got ' + declaration.engine)
      return declaration
    }

    function AutoedaWorkbench() {
      var bootState = React.useState({ phase: 'starting', status: '正在启动 WASM Worker…', error: null })
      var boot = bootState[0]
      var setBoot = bootState[1]
      var revisionState = React.useState(0)
      var revision = revisionState[0]
      var setRevision = revisionState[1]
      var declarationState = React.useState(null)
      var declaration = declarationState[0]
      var setDeclaration = declarationState[1]
      var pingState = React.useState(null)
      var ping = pingState[0]
      var setPing = pingState[1]
      var selftestState = React.useState(null)
      var selftest = selftestState[0]
      var setSelftest = selftestState[1]
      var parserState = React.useState(null)
      var parser = parserState[0]
      var setParser = parserState[1]
      var engineInfoState = React.useState(null)
      var engineInfo = engineInfoState[0]
      var setEngineInfo = engineInfoState[1]
      var engineDocumentState = React.useState(null)
      var engineDocument = engineDocumentState[0]
      var setEngineDocument = engineDocumentState[1]
      var editTitleState = React.useState('')
      var editTitle = editTitleState[0]
      var setEditTitle = editTitleState[1]
      var editRevisionState = React.useState('')
      var editRevision = editRevisionState[0]
      var setEditRevision = editRevisionState[1]
      var editCompanyState = React.useState('')
      var editCompany = editCompanyState[0]
      var setEditCompany = editCompanyState[1]
      var editBusyState = React.useState(false)
      var editBusy = editBusyState[0]
      var setEditBusy = editBusyState[1]
      var editErrorState = React.useState('')
      var editError = editErrorState[0]
      var setEditError = editErrorState[1]
      var errorEnvelopeState = React.useState(null)
      var errorEnvelope = errorEnvelopeState[0]
      var setErrorEnvelope = errorEnvelopeState[1]
      var segmentsState = React.useState(INITIAL_SEGMENTS)
      var segments = segmentsState[0]
      var setSegments = segmentsState[1]
      var geomState = React.useState(null)
      var geomResult = geomState[0]
      var setGeomResult = geomState[1]
      var dragState = React.useState(null)
      var drag = dragState[0]
      var setDrag = dragState[1]

      var canvasRef = React.useRef(null)
      var workerRef = React.useRef(null)
      var pendingRef = React.useRef(new Map())
      var idRef = React.useRef(0)
      var transferredRef = React.useRef(false)
      var galInitRef = React.useRef(false)
      var sizeRef = React.useRef({ width: 0, height: 0, dpr: 1 })
      var dragRef = React.useRef(null)
      var geometrySeqRef = React.useRef(0)
      var rpcRef = React.useRef(null)

      // Component-scope RPC helper: pointer / wheel / resize traffic is posted
      // straight to the worker and never routed through React state.
      var rpc = function (cmd, payload, transferList, noReply) {
        var worker = workerRef.current
        if (!worker) return Promise.reject(new Error('WASM Worker not ready'))
        if (noReply) {
          worker.postMessage(Object.assign({ id: 0, cmd: cmd, noReply: true }, payload || {}), transferList || [])
          return Promise.resolve(null)
        }
        var id = ++idRef.current
        return new Promise(function (resolve, reject) {
          pendingRef.current.set(id, { resolve: resolve, reject: reject })
          worker.postMessage(Object.assign({ id: id, cmd: cmd }, payload || {}), transferList || [])
        })
      }

      // Convert a React pointer/wheel event's client coordinates into the
      // engine canvas pixel space (device pixels, same box the GAL renders).
      var canvasPoint = function (event) {
        var canvas = canvasRef.current
        var size = sizeRef.current
        if (!canvas || !size.width || !size.height) return null
        var rect = canvas.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) return null
        return {
          x: (event.clientX - rect.left) * size.width / rect.width,
          y: (event.clientY - rect.top) * size.height / rect.height,
        }
      }

      React.useEffect(function () {
        var disposed = false
        var worker
        transferredRef.current = false
        galInitRef.current = false
        sizeRef.current = { width: 0, height: 0, dpr: 1 }
        dragRef.current = null
        try {
          worker = new Worker(WORKER_URL)
        } catch (error) {
          setBoot({ phase: 'error', status: 'WASM Worker 无法创建', error: String((error && error.message) || error) })
          return undefined
        }
        workerRef.current = worker
        var pending = new Map()
        pendingRef.current = pending

        var rejectPending = function (message) {
          pending.forEach(function (entry) { entry.reject(new Error(message)) })
          pending.clear()
        }

        // Handle used by the DSH Remote bridge: one engine command on this very Worker.
        rpcRef.current = function (request) { return rpc('engine.command', { request: request }) }

        worker.onmessage = function (event) {
          var data = event.data || {}
          var entry = pending.get(data.id)
          if (!entry) return
          pending.delete(data.id)
          if (data.ok) entry.resolve(data.result)
          else entry.reject(new Error(data.error || 'WASM Worker 命令失败'))
        }
        worker.onerror = function (event) {
          if (disposed) return
          var message = (event && event.message) || 'WASM Worker 加载失败'
          setBoot({ phase: 'error', status: 'WASM Worker 启动失败', error: message })
          rejectPending(message)
        }
        worker.onmessageerror = function () {
          if (!disposed) setBoot({ phase: 'error', status: 'Worker 消息无法反序列化', error: 'messageerror' })
        }

        var waitForCanvasLayout = function () {
          return new Promise(function (resolve) {
            var deadline = Date.now() + 15000
            var tick = function () {
              if (disposed) { resolve(null); return }
              var canvas = canvasRef.current
              if (canvas) {
                var rect = canvas.getBoundingClientRect()
                var cssW = Math.round(canvas.clientWidth || rect.width)
                var cssH = Math.round(canvas.clientHeight || rect.height)
                if (cssW >= 2 && cssH >= 2) { resolve({ canvas: canvas, cssW: cssW, cssH: cssH }); return }
              }
              if (Date.now() > deadline) { resolve(null); return }
              setTimeout(tick, 16)
            }
            tick()
          })
        }

        var start = async function () {
          try {
            var versionsResponse = await fetch(VERSIONS_URL, { cache: 'no-store' })
            if (!versionsResponse.ok) throw new Error('GET ' + VERSIONS_URL + ' -> HTTP ' + versionsResponse.status)
            var declared = validateDeclaration(await versionsResponse.json())
            if (disposed) return
            setDeclaration(declared)
            setBoot({ phase: 'starting', status: '版本声明已核对 · 正在连接 WASM Worker…', error: null })

            var pong = await rpc('ping', {})
            if (disposed) return
            setPing(pong)
            setBoot({ phase: 'selftest', status: 'Worker 已连接 · 运行 KiCad kimath 自测…', error: null })

            var tests = await rpc('geometry.selftest', {})
            if (disposed) return
            setSelftest(tests)
            setBoot({ phase: 'parse', status: '读取 8051 最小系统原理图…', error: null })

            var response = await fetch(SAMPLE_URL, { cache: 'no-store' })
            if (!response.ok) throw new Error('GET ' + SAMPLE_URL + ' → HTTP ' + response.status)
            var text = await response.text()
            if (disposed) return
            setBoot({ phase: 'parse', status: '解析 .kicad_sch · ' + formatNumber(text.length) + ' 字符…', error: null })

            var parsed = await rpc('sexpr.parse', { text: text, withDump: false })
            if (disposed) return
            if (!parsed || parsed.ok !== true) throw new Error((parsed && parsed.error) || 'sexpr.parse 失败')
            setParser(parsed.stats)
            setBoot({ phase: 'geometry', status: 'KiCad SEG 几何内核计算初始交点…', error: null })

            var geometry = await rpc('geometry.segIntersect', geometryRequest(INITIAL_SEGMENTS))
            if (disposed) return
            setGeomResult(geometry)
            setBoot({ phase: 'engine', status: '实例化 autoeda_engine.wasm 的 KiCad 文档对象…', error: null })

            var infoEnvelope = await rpc('engine.command', {
              request: { id: 'boot-engine-info', cmd: 'engine.info' },
            })
            if (disposed) return
            if (!infoEnvelope || infoEnvelope.ok !== true) throw new Error('engine.info failed')
            setEngineInfo(infoEnvelope.result)

            var createEnvelope = await rpc('engine.command', {
              request: { id: 'boot-document-create', cmd: 'document.create' },
            })
            if (disposed) return
            if (!createEnvelope || createEnvelope.ok !== true) throw new Error('document.create failed')

            var setEnvelope = await rpc('engine.command', {
              request: {
                id: 'boot-document-set', cmd: 'document.set',
                title: '8051 最小系统', date: '2026-12-28', revision: 'A',
                company: 'AutoEDA x DSH',
                comments: ['generated in browser', 'KiCad TITLE_BLOCK / PAGE_INFO'],
                paper: 'A4', portrait: false,
              },
            })
            if (disposed) return
            if (!setEnvelope || setEnvelope.ok !== true) throw new Error('document.set failed')

            var documentEnvelope = await rpc('engine.command', {
              request: { id: 'boot-document-get', cmd: 'document.get' },
            })
            if (disposed) return
            if (!documentEnvelope || documentEnvelope.ok !== true) throw new Error('document.get failed')
            setEngineDocument(documentEnvelope.result)

            var rejectedEnvelope = await rpc('engine.command', {
              request: { id: 'boot-unknown-command', cmd: 'no.such.command' },
            })
            if (disposed) return
            setErrorEnvelope(rejectedEnvelope)

            // Hand the #autoeda-scene canvas to the worker as an OffscreenCanvas
            // and initialize the real KIGFX::OPENGL_GAL backend on WebGL2.
            setBoot({ phase: 'canvas', status: '把 #autoeda-scene 交给 Worker · 创建 KiCad GAL WebGL2 上下文…', error: null })
            var layout = await waitForCanvasLayout()
            if (disposed) return
            if (!layout) throw new Error('#autoeda-scene canvas has no layout size')
            var dpr = Math.min(window.devicePixelRatio || 1, 2)
            var pw = Math.max(2, Math.round(layout.cssW * dpr))
            var ph = Math.max(2, Math.round(layout.cssH * dpr))
            var sceneCanvas = layout.canvas
            if (typeof sceneCanvas.transferControlToOffscreen !== 'function') {
              throw new Error('OffscreenCanvas.transferControlToOffscreen is required for the engine GL canvas')
            }
            sceneCanvas.width = pw
            sceneCanvas.height = ph
            sizeRef.current = { width: pw, height: ph, dpr: dpr }
            var offscreen = sceneCanvas.transferControlToOffscreen()
            transferredRef.current = true
            var attached = await rpc('gal.attach', { canvas: offscreen, width: pw, height: ph }, [offscreen])
            if (disposed) return
            if (!attached || attached.attached !== true) throw new Error('gal.attach failed')

            var galInit = await rpc('engine.command', {
              request: {
                id: 'boot-gal-init', cmd: 'gal.init', width: pw, height: ph, dpr: dpr,
                background: '#07111b', lookAtX: 90, lookAtY: 70,
                zoom: Math.min(pw / 190, ph / 150) * 0.92,
                segments: INITIAL_SEGMENTS,
                rects: [{ name: 'frame', x1: 12, y1: 10, x2: 168, y2: 132, width: 0.7, color: '#315170' }],
                circles: [{ name: 'target', cx: 90, cy: 70, radius: 18, width: 0.8, color: '#2f6b7f' }],
                labels: [{ text: 'A', x: 70, y: 80, size: 6, color: '#e9f4fd' }],
                hit: [85, 72],
              },
            })
            if (disposed) return
            if (!galInit || galInit.ok !== true) {
              var galReason = galInit && galInit.error && galInit.error.message ? galInit.error.message : 'unknown error'
              throw new Error('gal.init failed: ' + galReason)
            }
            galInitRef.current = true
            setBoot({ phase: 'ready', status: '运行中 · Worker / WASM / KIGFX::OPENGL_GAL / WebGL2 已连通', error: null })
          } catch (error) {
            if (!disposed) {
              setBoot({ phase: 'error', status: 'WASM 工作台启动失败', error: String((error && error.message) || error) })
            }
          }
        }
        start()

        return function () {
          disposed = true
          rejectPending('WASM Worker 已停止')
          pending.clear()
          rpcRef.current = null
          try { worker.terminate() } catch (ignored) {}
          if (workerRef.current === worker) workerRef.current = null
        }
      }, [revision])

      React.useEffect(function () {
        if (boot.phase !== 'ready') return undefined
        var worker = workerRef.current
        var pending = pendingRef.current
        if (!worker || !pending) return undefined
        var seq = ++geometrySeqRef.current
        var id = ++idRef.current
        var cancelled = false
        new Promise(function (resolve, reject) {
          pending.set(id, { resolve: resolve, reject: reject })
          worker.postMessage(Object.assign({ id: id, cmd: 'geometry.segIntersect' }, geometryRequest(segments)))
        }).then(function (result) {
          if (!cancelled && seq === geometrySeqRef.current) setGeomResult(result)
        }).catch(function (error) {
          if (cancelled) return
          pending.delete(id)
          setBoot({ phase: 'error', status: '几何命令执行失败', error: String((error && error.message) || error) })
        })
        return function () {
          cancelled = true
          pending.delete(id)
        }
      }, [segments, boot.phase])

      React.useEffect(function () {
        var tests = selftest && Array.isArray(selftest.tests) ? selftest.tests : []
        var passed = tests.filter(function (item) { return item.pass === true }).length
        var callGal = function (name) {
          return rpc('engine.command', { request: { id: 'gal-' + name, cmd: 'gal.' + name } }).then(function (envelope) {
            if (!envelope || envelope.ok !== true) {
              var reason = envelope && envelope.error && envelope.error.message ? envelope.error.message : 'unknown error'
              throw new Error('gal.' + name + ' failed: ' + reason)
            }
            return envelope.result
          })
        }
        window.__autoeda = {
          ready: boot.phase === 'ready',
          status: boot.status,
          error: boot.error,
          declaration: declaration,
          ping: ping,
          selftest: selftest ? { ok: selftest.ok === true, tests: tests, passed: passed, total: tests.length } : null,
          parser: parser,
          geomResult: geomResult,
          segments: segments,
          engine: engineInfo,
          document: engineDocument,
          errorEnvelope: errorEnvelope,
          galState: function () { return callGal('state') },
          galReadback: function () { return callGal('readback') },
          galCommand: function (request) { return rpc('engine.command', { request: request }) },
          worldToClient: async function (wx, wy) {
            var state = await callGal('state')
            var canvas = canvasRef.current
            if (!canvas) throw new Error('#autoeda-scene canvas is not mounted')
            var rect = canvas.getBoundingClientRect()
            var sx = state.width * 0.5 + state.worldScale * (wx - state.lookAt.x)
            var sy = state.height * 0.5 + state.worldScale * (wy - state.lookAt.y)
            return { x: rect.left + sx * rect.width / state.width, y: rect.top + sy * rect.height / state.height }
          },
        }
      }, [boot, declaration, ping, selftest, parser, geomResult, segments, engineInfo, engineDocument, errorEnvelope, revision])

      React.useEffect(function () {
        return function () { delete window.__autoeda }
      }, [])

      // Keep the human edit form in step with the shared engine document (agent edits included).
      React.useEffect(function () {
        if (!engineDocument) return
        setEditTitle(engineDocument.title || '')
        setEditRevision(engineDocument.revision || '')
        setEditCompany(engineDocument.company || '')
      }, [engineDocument])

      // ---- DSH Remote bridge client ---------------------------------------------------
      // While this page is open it long-polls the same-origin bridge on the DSH Web host.
      // Each command an agent tool sends runs through rpcRef -> the SAME Worker / WASM engine
      // instance this React UI reads and writes, so the human and the agent share one state.
      React.useEffect(function () {
        if (boot.phase !== 'ready') return undefined
        var clientId = (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
          ? crypto.randomUUID()
          : 'autoeda-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
        var controller = typeof AbortController === 'function' ? new AbortController() : null
        var stopped = false
        var wait = function (ms) {
          return new Promise(function (resolve) { setTimeout(resolve, ms) })
        }
        var post = function (path, body, keepalive) {
          return fetch(BRIDGE_URL + path, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
            keepalive: keepalive === true,
          })
        }
        var unregister = function () {
          try { post('/unregister', { clientId: clientId }, true).catch(function () {}) } catch (ignored) {}
        }
        var deliver = async function (command) {
          var rpcCall = rpcRef.current
          if (!rpcCall) return
          var request = command.request || {}
          var envelope = null
          try {
            envelope = await rpcCall(request)
          } catch (error) {
            envelope = {
              id: request.id === undefined ? null : request.id,
              cmd: request.cmd === undefined ? null : request.cmd,
              ok: false,
              error: { code: 'worker_error', message: String((error && error.message) || error) },
            }
          }
          // document.* answers carry the new snapshot: publish it to the React UI at once.
          if (envelope && envelope.ok === true && envelope.result && envelope.result.object === 'KICAD_TITLE_BLOCK') {
            setEngineDocument(envelope.result)
          }
          var status = null
          try {
            var statusEnvelope = await rpcCall({ id: 'bridge-status-' + command.requestId, cmd: 'engine.status' })
            if (statusEnvelope && statusEnvelope.ok === true) status = statusEnvelope.result
          } catch (ignored) {}
          try {
            await post('/result', { clientId: clientId, requestId: command.requestId, envelope: envelope, status: status }, false)
          } catch (ignored) {}
        }
        var loop = async function () {
          while (!stopped) {
            var payload = null
            try {
              var response = await fetch(BRIDGE_URL + '/poll?clientId=' + encodeURIComponent(clientId), {
                cache: 'no-store',
                signal: controller ? controller.signal : undefined,
              })
              if (stopped) return
              if (!response.ok) { await wait(800); continue }
              payload = await response.json()
            } catch (error) {
              if (stopped) return
              await wait(800)
              continue
            }
            if (payload && payload.command) await deliver(payload.command)
          }
        }
        loop()
        window.addEventListener('pagehide', unregister)
        return function () {
          stopped = true
          window.removeEventListener('pagehide', unregister)
          if (controller && typeof controller.abort === 'function') {
            try { controller.abort() } catch (ignored) {}
          }
          unregister()
        }
      }, [boot.phase, revision])

      React.useEffect(function () {
        var canvas = canvasRef.current
        if (!canvas) return undefined
        var measure = function () {
          if (!transferredRef.current || !galInitRef.current) return
          var rect = canvas.getBoundingClientRect()
          var cssW = Math.round(canvas.clientWidth || rect.width)
          var cssH = Math.round(canvas.clientHeight || rect.height)
          if (cssW < 2 || cssH < 2) return
          var dpr = Math.min(window.devicePixelRatio || 1, 2)
          var pw = Math.max(2, Math.round(cssW * dpr))
          var ph = Math.max(2, Math.round(cssH * dpr))
          var current = sizeRef.current
          if (current.width === pw && current.height === ph && current.dpr === dpr) return
          sizeRef.current = { width: pw, height: ph, dpr: dpr }
          rpc('engine.command', {
            request: { id: 'gal-resize', cmd: 'gal.resize', width: pw, height: ph, dpr: dpr },
          }, [], true)
        }
        var observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
        if (observer) observer.observe(canvas)
        window.addEventListener('resize', measure)
        return function () {
          if (observer) observer.disconnect()
          window.removeEventListener('resize', measure)
        }
      }, [boot.phase, revision])

      React.useEffect(function () {
        var canvas = canvasRef.current
        if (!canvas) return undefined
        var onWheel = function (event) {
          var point = canvasPoint(event)
          if (!point || !galInitRef.current) return
          event.preventDefault()
          rpc('engine.command', {
            request: { id: 'gal-wheel', cmd: 'gal.wheel', x: point.x, y: point.y, deltaY: event.deltaY },
          }, [], true)
        }
        canvas.addEventListener('wheel', onWheel, { passive: false })
        return function () { canvas.removeEventListener('wheel', onWheel) }
      }, [boot.phase, revision])

      var onPointerDown = function (event) {
        if (!galInitRef.current) return
        var point = canvasPoint(event)
        if (!point) return
        event.preventDefault()
        try { event.currentTarget.setPointerCapture(event.pointerId) } catch (ignored) {}
        dragRef.current = { pointerId: event.pointerId, button: event.button }
        rpc('engine.command', {
          request: { id: 'gal-down', cmd: 'gal.input', type: 'pointerdown', x: point.x, y: point.y, button: event.button },
        }).then(function (envelope) {
          if (envelope && envelope.ok === true && envelope.result && envelope.result.drag) {
            setDrag({ segment: envelope.result.drag.segment, end: envelope.result.drag.end })
          }
        }).catch(function () {})
      }

      // High-frequency pointermove: fire-and-forget (noReply) so React never
      // re-renders while the engine updates hover / drag / pan state.
      var onPointerMove = function (event) {
        if (!galInitRef.current) return
        var point = canvasPoint(event)
        if (!point) return
        if (dragRef.current) event.preventDefault()
        rpc('engine.command', {
          request: {
            id: 'gal-move', cmd: 'gal.input', type: 'pointermove', x: point.x, y: point.y,
            button: dragRef.current ? dragRef.current.button : 0,
          },
        }, [], true)
      }

      var finishPointer = function (event) {
        var active = dragRef.current
        dragRef.current = null
        if (active) {
          try { event.currentTarget.releasePointerCapture(event.pointerId) } catch (ignored) {}
        }
        var point = canvasPoint(event)
        if (!point || !galInitRef.current) { setDrag(null); return }
        event.preventDefault()
        var type = event.type === 'pointercancel' ? 'pointercancel' : 'pointerup'
        rpc('engine.command', {
          request: {
            id: 'gal-up', cmd: 'gal.input', type: type, x: point.x, y: point.y,
            button: active ? active.button : event.button,
          },
        }).then(function (envelope) {
          if (envelope && envelope.ok === true && envelope.result && envelope.result.committed === true && Array.isArray(envelope.result.segments)) {
            var committed = envelope.result.segments
            setSegments(function (previous) {
              return committed.map(function (seg, index) {
                var base = previous[index] || {}
                return Object.assign({}, base, {
                  name: base.name || seg.name,
                  x1: seg.x1, y1: seg.y1, x2: seg.x2, y2: seg.y2,
                })
              })
            })
          }
        }).catch(function () {}).then(function () { setDrag(null) })
      }

      var onPointerLeave = function (event) {
        if (!galInitRef.current) return
        var point = canvasPoint(event) || { x: 0, y: 0 }
        rpc('engine.command', {
          request: { id: 'gal-leave', cmd: 'gal.input', type: 'pointerleave', x: point.x, y: point.y, button: 0 },
        }, [], true)
      }

      var retry = function () {
        setDeclaration(null)
        setPing(null)
        setSelftest(null)
        setParser(null)
        setEngineInfo(null)
        setEngineDocument(null)
        setErrorEnvelope(null)
        setGeomResult(null)
        setSegments(INITIAL_SEGMENTS)
        setDrag(null)
        dragRef.current = null
        transferredRef.current = false
        galInitRef.current = false
        sizeRef.current = { width: 0, height: 0, dpr: 1 }
        setBoot({ phase: 'starting', status: '正在重新启动 WASM Worker…', error: null })
        setRevision(function (value) { return value + 1 })
      }

      // Human edit: document.set through the same Worker the Remote bridge drives.
      var applyHumanEdit = function () {
        var rpcCall = rpcRef.current
        if (!rpcCall) {
          setEditError('WASM Worker 尚未就绪')
          return
        }
        setEditBusy(true)
        setEditError('')
        rpcCall({
          id: 'human-edit-' + Date.now(),
          cmd: 'document.set',
          title: editTitle,
          revision: editRevision,
          company: editCompany,
        }).then(function (envelope) {
          if (envelope && envelope.ok === true && envelope.result) {
            setEngineDocument(envelope.result)
            setEditError('')
          } else {
            setEditError((envelope && envelope.error && envelope.error.message) || 'document.set 失败')
          }
        }).catch(function (error) {
          setEditError(String((error && error.message) || error))
        }).then(function () {
          setEditBusy(false)
        })
      }

      var tests = selftest && Array.isArray(selftest.tests) ? selftest.tests : []
      var passed = tests.filter(function (item) { return item.pass === true }).length
      var isReady = boot.phase === 'ready'
      var hitText = hitLabel(geomResult)
      var distanceText = geomResult ? String(geomResult.distance) : '—'
      var parserSummary = parser
        ? String(parser.root) + ' · ' + formatNumber(parser.nodes) + ' nodes'
        : '等待 KiCad sexpr 解析…'
      var engineDocumentTitle = engineDocument ? (engineDocument.title || '(untitled)') : '—'
      var enginePage = engineDocument && engineDocument.page
      var enginePaperText = enginePage
        ? enginePage.paper + (enginePage.portrait ? ' · portrait' : ' · landscape')
        : '—'
      var enginePageSizeText = enginePage
        ? Math.round(enginePage.widthMm) + ' × ' + Math.round(enginePage.heightMm) + ' mm'
        : '—'
      var engineErrorCode = errorEnvelope && errorEnvelope.ok === false && errorEnvelope.error
        ? errorEnvelope.error.code
        : (errorEnvelope ? 'unexpected success' : '—')
      var engineErrorMessage = errorEnvelope && errorEnvelope.error ? errorEnvelope.error.message : ''
      return h('section', { id: 'autoeda-workbench', className: 'ax-shell', 'data-testid': 'autoeda-workbench' },
        h('style', null, CSS),
        h('div', { className: 'ax-inner' },
          h('header', { className: 'ax-hero' },
            h('div', null,
              h('div', { className: 'ax-eyebrow' },
                h('span', { className: 'ax-eyebrow-mark' }),
                'AUTOEDA / DSH NATIVE REACT SLOT',
              ),
              h('h1', { className: 'ax-title' }, 'KiCad ', h('span', null, 'in Browser')),
              h('p', { className: 'ax-subtitle' },
                'KiCad C++ → Emscripten WASM → Web Worker → React Slot。当前把 M0 原理图 S-expression 解析器、M1 kimath 几何内核与 KiCad GAL OpenGL 后端（Emscripten WebGL2）直接放进 DSH 工作台；拖动端点，看真实 KiCad 几何代码与 GAL 场景在浏览器里计算和绘制。',
              ),
            ),
            h('div', { className: 'ax-hero-side' },
              h('div', { className: 'ax-status' + (isReady ? ' ready' : boot.phase === 'error' ? ' error' : '') },
                h('span', { className: 'ax-pulse' }),
                h('span', { id: 'autoeda-status', 'data-testid': 'autoeda-status' }, boot.status),
              ),
              h('div', { className: 'ax-version', id: 'autoeda-declaration', 'data-testid': 'autoeda-declaration' },
                declaration
                  ? 'Emscripten ' + declaration.emscripten + ' / KiCad ' + declaration.kicad + ' / engine ' + declaration.engine + ' / ABI ' + declaration.api
                  : 'Engine declaration: waiting for versions.json',
              ),
              h('div', { className: 'ax-version' }, ping && ping.version ? ping.version : 'kicad-wasm · booting'),
            ),
          ),

          boot.phase === 'error' && h('div', { className: 'ax-error', role: 'alert' },
            h('div', { className: 'ax-error-copy' },
              h('strong', null, boot.status),
              boot.error,
            ),
            h('button', { type: 'button', className: 'ax-retry', id: 'autoeda-retry', onClick: retry }, '重新连接'),
          ),

          h(StageRail),

          h('div', { className: 'ax-grid' },
            h('article', { className: 'ax-card' },
              h('div', { className: 'ax-card-head' },
                h('div', null,
                  h('h2', { className: 'ax-card-title' }, '实时几何 · KiCad SEG'),
                  h('div', { className: 'ax-card-kicker' }, 'Pointer → Worker → KIGFX::OPENGL_GAL → WebGL2'),
                ),
                h('div', { className: 'ax-chips' },
                  h('span', { className: 'ax-chip accent' }, 'KIGFX::OPENGL_GAL'),
                  h('span', { className: 'ax-chip' }, 'WebGL2 · OffscreenCanvas'),
                ),
              ),
              h('div', { className: 'ax-canvas-wrap' },
                h('canvas', {
                  key: 'autoeda-scene-' + revision,
                  id: 'autoeda-scene', 'data-testid': 'autoeda-scene', ref: canvasRef,
                  className: 'ax-canvas' + (drag ? ' dragging' : ''),
                  role: 'img', 'aria-label': 'KIGFX::OPENGL_GAL 绘制的 KiCad 2D 画布（WebGL2 OffscreenCanvas）',
                  onPointerDown: onPointerDown, onPointerMove: onPointerMove,
                  onPointerUp: finishPointer, onPointerCancel: finishPointer, onPointerLeave: onPointerLeave,
                }),
              ),
              h('div', { className: 'ax-geom-metrics' },
                h('div', { className: 'ax-metric' },
                  h('span', { className: 'ax-metric-label' }, '交点 / SEG::Intersect'),
                  h('strong', { className: 'ax-metric-value ' + (geomResult ? (geomResult.hit ? 'good cyan' : 'amber') : 'cyan'), id: 'autoeda-hit', 'data-testid': 'autoeda-hit' }, hitText),
                ),
                h('div', { className: 'ax-metric' },
                  h('span', { className: 'ax-metric-label' }, '距离 / SEG::Distance'),
                  h('strong', { className: 'ax-metric-value ' + (geomResult ? (geomResult.distance === 0 ? 'good' : 'amber') : 'cyan'), id: 'autoeda-distance', 'data-testid': 'autoeda-distance' }, distanceText),
                ),
                h('div', { className: 'ax-metric' },
                  h('span', { className: 'ax-metric-label' }, '状态'),
                  h('strong', { className: 'ax-metric-value ' + (geomResult ? (geomResult.intersects ? 'good' : 'amber') : '') },
                    geomResult ? (geomResult.intersects ? 'intersects' : '分离') : '等待结果',
                  ),
                ),
              ),
            ),
            h('div', { className: 'ax-stack' },
              h('article', { className: 'ax-card' },
                h('div', { className: 'ax-card-head' },
                  h('div', null,
                    h('h2', { className: 'ax-card-title' }, 'KiCad kimath 自测'),
                    h('div', { className: 'ax-card-kicker' }, '8 checks · compiled C++ on WebAssembly'),
                  ),
                  h('div', { className: 'ax-selftest-summary' + (tests.length ? '' : ' pending'), id: 'autoeda-selftest-summary', 'data-testid': 'autoeda-selftest-summary' },
                    tests.length ? passed + ' / ' + tests.length + ' PASS' : 'RUNNING',
                  ),
                ),
                tests.length
                  ? h('div', { className: 'ax-test-grid', id: 'autoeda-selftest', 'data-testid': 'autoeda-selftest' },
                      tests.map(function (item, index) {
                        return h('div', { key: item.name + '-' + index, className: 'ax-test-item ' + (item.pass ? 'pass' : 'fail') },
                          h('span', { className: 'ax-test-dot' }),
                          h('span', { className: 'ax-test-name', title: item.name }, item.name),
                          h('span', { className: 'ax-test-status' }, item.pass ? 'PASS' : 'FAIL'),
                        )
                      }),
                    )
                  : h('div', { className: 'ax-placeholder', id: 'autoeda-selftest', 'data-testid': 'autoeda-selftest' },
                      '正在加载 kimath 自测…',
                      h('div', { className: 'ax-placeholder-lines', style: { marginTop: '10px' } },
                        Array.from({ length: 8 }).map(function (_, index) {
                          return h('div', { key: index, className: 'ax-placeholder-line' })
                        }),
                      ),
                    ),
              ),

              h('article', { className: 'ax-card', id: 'autoeda-document', 'data-testid': 'autoeda-document' },
                h('div', { className: 'ax-card-head' },
                  h('div', null,
                    h('h2', { className: 'ax-card-title' }, 'autoeda_engine · KiCad 文档对象'),
                    h('div', { className: 'ax-card-kicker' }, 'ae_command_json · TITLE_BLOCK + PAGE_INFO · unified JSON envelope'),
                  ),
                  h('div', { className: 'ax-chips' },
                    h('span', { className: 'ax-chip accent' }, engineInfo ? 'ABI ' + engineInfo.abi : 'WAITING'),
                    h('span', { className: 'ax-chip' }, errorEnvelope && errorEnvelope.ok === false ? 'error envelope OK' : 'command bus'),
                  ),
                ),
                h('div', { className: 'ax-stat-grid' },
                  h('div', { className: 'ax-stat' }, h('span', { className: 'ax-stat-label' }, 'title'), h('strong', { className: 'ax-stat-value' }, engineDocumentTitle)),
                  h('div', { className: 'ax-stat' }, h('span', { className: 'ax-stat-label' }, 'revision'), h('strong', { className: 'ax-stat-value' }, engineDocument ? engineDocument.revision : '—')),
                  h('div', { className: 'ax-stat' }, h('span', { className: 'ax-stat-label' }, 'company'), h('strong', { className: 'ax-stat-value' }, engineDocument ? engineDocument.company : '—')),
                  h('div', { className: 'ax-stat' }, h('span', { className: 'ax-stat-label' }, 'paper'), h('strong', { className: 'ax-stat-value' }, enginePaperText)),
                  h('div', { className: 'ax-stat' }, h('span', { className: 'ax-stat-label' }, 'page size'), h('strong', { className: 'ax-stat-value' }, enginePageSizeText)),
                  h('div', { className: 'ax-stat' }, h('span', { className: 'ax-stat-label' }, 'rejected command'), h('strong', { className: 'ax-stat-value' }, engineErrorCode)),
                ),
                h('div', { className: 'ax-sample-row' },
                  (engineDocument && Array.isArray(engineDocument.comments) ? engineDocument.comments : []).map(function (comment, index) {
                    return h('span', { key: 'engine-comment-' + index, className: 'ax-chip' }, comment)
                  }),
                  h('span', { className: 'ax-chip' }, engineInfo ? String(engineInfo.commands.length) + ' commands' : '—'),
                ),
                h('div', { className: 'ax-edit', id: 'autoeda-edit' },
                  h('label', { className: 'ax-edit-field' },
                    h('span', null, 'title'),
                    h('input', {
                      id: 'autoeda-edit-title', type: 'text', value: editTitle, spellCheck: false, autoComplete: 'off',
                      placeholder: 'TITLE_BLOCK.title',
                      onChange: function (event) { setEditTitle(event.target.value) },
                    }),
                  ),
                  h('label', { className: 'ax-edit-field' },
                    h('span', null, 'revision'),
                    h('input', {
                      id: 'autoeda-edit-revision', type: 'text', value: editRevision, spellCheck: false, autoComplete: 'off',
                      placeholder: 'A',
                      onChange: function (event) { setEditRevision(event.target.value) },
                    }),
                  ),
                  h('label', { className: 'ax-edit-field' },
                    h('span', null, 'company'),
                    h('input', {
                      id: 'autoeda-edit-company', type: 'text', value: editCompany, spellCheck: false, autoComplete: 'off',
                      placeholder: 'company',
                      onChange: function (event) { setEditCompany(event.target.value) },
                    }),
                  ),
                ),
                h('div', { className: 'ax-edit-actions' },
                  h('button', {
                    type: 'button', id: 'autoeda-apply-edit', className: 'ax-apply',
                    disabled: editBusy || !isReady,
                    onClick: applyHumanEdit,
                  }, editBusy ? '应用中…' : '应用编辑'),
                  h('span', { className: 'ax-edit-note', id: 'autoeda-edit-note' },
                    '人类在这里编辑与 Host agent 通过 Remote 桥下发的是同一个 Worker 里的 autoeda_engine 文档对象。'),
                  editError ? h('span', { className: 'ax-edit-error', id: 'autoeda-edit-error', role: 'alert' }, editError) : null,
                ),
                h('div', { className: 'ax-sample-note' },
                  'document.create / document.set / document.get 通过 Worker 调用 autoeda_engine.wasm 的真实 KiCad TITLE_BLOCK 与 PAGE_INFO；故意发送未知命令得到统一失败信封：' + engineErrorCode + (engineErrorMessage ? ' — ' + engineErrorMessage : '') + '。',
                ),
              ),

              h('article', { className: 'ax-card' },
                h('div', { className: 'ax-parser-head' },
                  h('div', null,
                    h('h2', { className: 'ax-card-title' }, '8051 最小系统 · S-expression'),
                    h('div', { className: 'ax-card-kicker' }, 'KiCad libs/sexpr · 8051_min_system.kicad_sch'),
                  ),
                  h('div', { className: 'ax-parser-summary', id: 'autoeda-parser-summary', 'data-testid': 'autoeda-parser-summary' }, parserSummary),
                ),
                h('div', { className: 'ax-stat-grid' },
                  h('div', { className: 'ax-stat' }, h('span', { className: 'ax-stat-label' }, 'root'), h('strong', { className: 'ax-stat-value' }, parser ? parser.root : '—')),
                  h('div', { className: 'ax-stat' }, h('span', { className: 'ax-stat-label' }, 'nodes'), h('strong', { className: 'ax-stat-value' }, parser ? formatNumber(parser.nodes) : '—')),
                  h('div', { className: 'ax-stat' }, h('span', { className: 'ax-stat-label' }, 'lists'), h('strong', { className: 'ax-stat-value' }, parser ? formatNumber(parser.lists) : '—')),
                  h('div', { className: 'ax-stat' }, h('span', { className: 'ax-stat-label' }, 'symbols'), h('strong', { className: 'ax-stat-value' }, parser ? formatNumber(parser.symbols) : '—')),
                  h('div', { className: 'ax-stat' }, h('span', { className: 'ax-stat-label' }, 'max depth'), h('strong', { className: 'ax-stat-value' }, parser ? formatNumber(parser.maxDepth) : '—')),
                  h('div', { className: 'ax-stat' }, h('span', { className: 'ax-stat-label' }, 'runtime'), h('strong', { className: 'ax-stat-value' }, 'WASM32')),
                ),
                h('div', { className: 'ax-sample-row' },
                  h('span', { className: 'ax-chip' }, '32 placed symbols'),
                  h('span', { className: 'ax-chip' }, '93 wires'),
                  h('span', { className: 'ax-chip' }, '78 labels'),
                  h('span', { className: 'ax-chip' }, '16 polylines'),
                ),
                h('div', { className: 'ax-sample-note' },
                  '由 KiCad 自己的 S-expression 解析器在 WASM 中实际解析，再从 C++ 统计接口读取节点数量；不是正则或浏览器端伪统计。',
                ),
              ),
            ),
          ),

          h('div', { className: 'ax-footnote' },
            h('span', { className: 'ax-footnote-mark' }, 'SCOPE'),
            h('span', null,
              '当前已实跑的是 M0（.kicad_sch 解析）、M1（kimath 几何内核）与 GAL 2D 画布（KIGFX::OPENGL_GAL → WebGL2 OffscreenCanvas，引擎在 Worker 持有单一真值）。ERC/DRC、PCB 布局布线、封装映射与 Gerber 导出尚未接入；上方 SCH → PCB → PKG → Gerber 中只有 SCH 标为 LIVE。',
            ),
          ),
        ),
      )
    }

    function apply(ctx) {
      ctx.slots.inject('main', function* () {
        yield ctx.slots.register({ name: 'main', key: PANEL_ID }, AutoedaWorkbench)
      })
      ctx.slots.inject('sidebar.panellist', function () {
        return ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 5,
          label: function () { return 'EDA 工作台' },
        }, AutoedaIcon)
      })
    }

    exports.name = 'autoeda-workbench'
    exports.inject = ['slots']
    exports.apply = apply
    exports.AutoedaWorkbench = AutoedaWorkbench
    return module.exports
  },
})
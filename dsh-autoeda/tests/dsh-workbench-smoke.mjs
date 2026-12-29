// Headless-Chrome smoke test for the DSH Web React slot workbench.
//
//   node dsh-autoeda/tests/dsh-workbench-smoke.mjs <dsh-token-url> [screenshot.png]
//
// `DSH_URL` and `DSH_SMOKE_SCREENSHOT` are accepted as alternatives. The token
// URL is never printed: only the non-secret origin and assertion results are.
//
// Verifies against a REAL running `dsh --profile web`:
//   1. the SPA boots and the sidebar exposes the `EDA 工作台` entry from the
//      `sidebar.panellist` slot registered by `@auto/dsh-autoeda`;
//   2. clicking it mounts the keyed `main` slot component, which starts the
//      same-origin Worker (`/autoeda-wasm/worker.js`), loads `kicad_wasm.wasm`,
//      runs KiCad kimath's 8 selftests, parses the 8051 `.kicad_sch` sample
//      with KiCad's own S-expression parser and computes an initial SEG result;
//   3. the same Worker lazily loads autoeda_engine.wasm, instantiates and
//      updates a real KiCad TITLE_BLOCK + PAGE_INFO through ae_command_json,
//      and returns both success and unified error envelopes;
//   4. the React workbench transfers #autoeda-scene to the Worker with
//      transferControlToOffscreen(), where the real KIGFX::OPENGL_GAL creates a
//      WebGL2 context and draws the command-issued scene (segments, rect,
//      circle, label); glReadPixels must read back a non-empty multi-color
//      frame and the main thread must create no Canvas2D/WebGL context;
//   5. real pointer drag / middle-button pan / wheel events are forwarded to
//      the engine: the drag moves endpoint A (20,30) -> (95,130) in engine
//      state, flips the Worker SEG::Intersect result from intersecting to
//      separated, and the engine counters/camera observe pan + zoom;
//   6. (when AUTOEDA_E2E_TOKEN is set on both the dsh process and this script) the
//      DSH Remote bridge: production kicad_* tools executed through the Host's real
//      ctx.tools.execute reach this page's single Worker, human + agent edits share
//      one document snapshot, and a closed page answers structured engine_unavailable.

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const url = process.argv[2] ?? process.env.DSH_URL
const screenshot = process.argv[3] ?? process.env.DSH_SMOKE_SCREENSHOT ?? ''

if (!url) {
  console.error('usage: node dsh-autoeda/tests/dsh-workbench-smoke.mjs <dsh-token-url> [screenshot.png]')
  process.exit(2)
}

let origin
try {
  origin = new URL(url).origin
} catch {
  console.error('DSH URL is not a valid absolute URL')
  process.exit(2)
}

const candidates = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean)

const chrome = candidates.find((candidate) => fs.existsSync(candidate))
if (!chrome) {
  console.error('no Chrome/Edge found; set CHROME_PATH')
  process.exit(2)
}

const port = 9800 + Math.floor(Math.random() * 500)
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-autoeda-chrome-'))
const proc = spawn(chrome, [
  '--headless=new',
  '--enable-webgl',
  '--ignore-gpu-blocklist',
  '--use-gl=angle',
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--no-first-run',
  '--window-size=1500,1000',
  '--remote-debugging-port=' + port,
  '--user-data-dir=' + profile,
  'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] })

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function getPageTarget() {
  for (let i = 0; i < 120; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`)
      const list = await res.json()
      const page = list.find((target) => target.type === 'page')
      if (page) return page
    } catch {}
    await sleep(100)
  }
  throw new Error('devtools endpoint not ready')
}

let ws
let nextId = 1
const pending = new Map()
const consoleErrors = []

function send(method, params = {}) {
  const id = nextId++
  ws.send(JSON.stringify({ id, method, params }))
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}

async function evaluate(expression) {
  const response = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (response.exceptionDetails) throw new Error(response.exceptionDetails.text || 'evaluate failed')
  return response.result?.value
}

const checks = []
function check(name, pass, detail) {
  checks.push({ name, pass: Boolean(pass), detail })
  console.log(`  [${pass ? 'PASS' : 'FAIL'}] ${name}${detail ? ' — ' + detail : ''}`)
}

// A fresh Chrome profile lands on DSH's first-run "开始使用" login dialog (and,
// depending on the profile, a welcome notice). Both mount a full-screen mask
// that swallows pointer events before they reach the workbench canvas. Close
// them through the same buttons a user would click; the workbench assertions
// below are unchanged.
async function dismissDshOverlays(waitMs = 8000) {
  const deadline = Date.now() + waitMs
  while (Date.now() < deadline) {
    const state = await evaluate(`(() => {
      const visible = (node) => {
        const box = node.getBoundingClientRect()
        const style = getComputedStyle(node)
        return box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'
      }
      const dialog = [...document.querySelectorAll('[role="dialog"]')].find(visible)
      const closer = [...document.querySelectorAll('button')].find((node) => {
        const label = (node.getAttribute('aria-label') || '').trim()
        const text = (node.textContent || '').trim()
        return visible(node) && (label === '关闭' || label === 'Close' || text === '关闭' || text === 'Close')
      })
      if (dialog && closer) {
        const text = (dialog.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 60)
        closer.click()
        return { clicked: 'close-dialog', text }
      }
      const resume = [...document.querySelectorAll('button')].find((node) => visible(node) && (node.textContent || '').trim() === '继续')
      if (resume) { resume.click(); return { clicked: 'continue' } }
      const mask = [...document.querySelectorAll('*')].find((node) => {
        if (!/mask/i.test(String(node.className || '')) || !visible(node)) return false
        const box = node.getBoundingClientRect()
        return box.width >= window.innerWidth * 0.6 && box.height >= window.innerHeight * 0.6
      })
      return { clicked: null, mask: mask ? String(mask.className) : null }
    })()`)
    if (state?.clicked) {
      console.log('  overlay  : dismissed DSH ' + state.clicked + (state.text ? ' (' + state.text + ')' : ''))
      await sleep(350)
      continue
    }
    if (state && !state.mask) return true
    await sleep(250)
  }
  return false
}

// ---- DSH Remote bridge (issue #19) test helpers -------------------------------------------
// hostTool() drives the REAL DSH tool registry (ctx.tools.execute) on the running Host through
// the test-only /autoeda-bridge/e2e/tool hook, which only exists when AUTOEDA_E2E_TOKEN is set
// on the dsh process. The tools are the production kicad_* definitions from lib/index.js.
const e2eToken = process.env.AUTOEDA_E2E_TOKEN ?? ''
const runRemoteBridge = e2eToken !== '' && process.env.AUTOEDA_E2E_SKIP !== '1'

async function hostTool(name, args = {}) {
  const response = await fetch(origin + '/autoeda-bridge/e2e/tool', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-autoeda-e2e-token': e2eToken },
    body: JSON.stringify({ name, arguments: args }),
  })
  const payload = await response.json()
  if (response.status !== 200 || payload.ok !== true) {
    throw new Error('host tool ' + name + ' failed: status=' + response.status + ' ' + JSON.stringify(payload).slice(0, 400))
  }
  const result = payload.outcome?.results?.[0]?.result
  if (!result) throw new Error('host tool ' + name + ' returned no tool result: ' + JSON.stringify(payload).slice(0, 400))
  return result
}

async function bridgeStatus() {
  const response = await fetch(origin + '/autoeda-bridge/status', { cache: 'no-store' })
  return response.json()
}

try {
  const target = await getPageTarget()
  ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data)
    if (message.id && pending.has(message.id)) {
      const entry = pending.get(message.id)
      pending.delete(message.id)
      const error = message.error ?? message.result?.exceptionDetails
      if (error) entry.reject(new Error(JSON.stringify(error)))
      else entry.resolve(message.result ?? message)
      return
    }
    if (message.method === 'Runtime.exceptionThrown') {
      consoleErrors.push('exception: ' + (message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text))
    } else if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') {
      // Emscripten's legacy immediate-mode GL emulation prints an informational
      // notice through console.error when KiCad's compositor first calls glBegin.
      if (!/WARNING: using emscripten GL .*emulation/.test(message.params.entry.text || '')) {
        consoleErrors.push('log: ' + message.params.entry.text)
      }
    }
  }

  await send('Runtime.enable')
  await send('Page.enable')
  await send('Log.enable')
  // Observe how the main thread hands #autoeda-scene to the Worker and prove
  // that the main thread never creates a Canvas2D/WebGL context for it.
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => {
      window.__galProbe = { transfers: [], mainContexts: [] }
      const transfer = HTMLCanvasElement.prototype.transferControlToOffscreen
      if (typeof transfer === 'function') {
        HTMLCanvasElement.prototype.transferControlToOffscreen = function () {
          window.__galProbe.transfers.push(this.id || '')
          return transfer.apply(this, arguments)
        }
      }
      const getContext = HTMLCanvasElement.prototype.getContext
      HTMLCanvasElement.prototype.getContext = function (type) {
        window.__galProbe.mainContexts.push({ id: this.id || '', type: String(type) })
        return getContext.apply(this, arguments)
      }
    })()`,
  })
  await send('Page.navigate', { url })
  console.log('dsh web  : ' + origin + ' (token redacted)')

  // 1. Wait for the SPA shell and the sidebar entry contributed by our bundle.
  let entryText = null
  const shellDeadline = Date.now() + 30000
  while (Date.now() < shellDeadline) {
    await sleep(250)
    entryText = await evaluate(`(() => {
      const button = [...document.querySelectorAll('button')].find((node) =>
        (node.textContent || '').includes('EDA 工作台') ||
        (node.getAttribute('aria-label') || '').includes('EDA 工作台'))
      if (!button) return null
      button.setAttribute('data-autoeda-smoke-entry', '1')
      return (button.getAttribute('aria-label') || button.textContent || '').trim().slice(0, 60)
    })()`)
    if (entryText) break
  }
  check('sidebar entry "EDA 工作台" registered by slot', entryText !== null, entryText ?? 'not found')
  // DSH web shows first-run modals (login prompt / preview notice) a few seconds
  // after load. They cover the viewport and swallow real pointer events, so
  // dismiss them the way a person would and wait until the canvas is reachable.
  async function dismissFirstRunModals() {
    return evaluate(`(() => {
      let dismissed = 0
      for (const dialog of [...document.querySelectorAll('[role="dialog"]')]) {
        const buttons = [...dialog.querySelectorAll('button')]
        const target = buttons.find((node) => (node.textContent || '').trim() === '继续')
          ?? buttons.find((node) => (node.getAttribute('aria-label') || '') === '关闭' || (node.textContent || '').trim() === '关闭')
        if (target) { target.click(); dismissed++ }
      }
      return dismissed
    })()`)
  }
  if (!entryText) {
    const buttonTexts = await evaluate(`[...document.querySelectorAll('button')].map((node) => (node.getAttribute('aria-label') || node.textContent || '').trim()).filter(Boolean).slice(0, 24)`)
    console.log('  buttons :', JSON.stringify(buttonTexts))
    throw new Error('sidebar entry not found')
  }

  // 1b. Remote bridge with the workbench NOT mounted yet: the Host must answer
  // engine_unavailable instead of starting a second engine.
  if (runRemoteBridge) {
    const beforeMount = await hostTool('kicad_doctor')
    check('Remote bridge: kicad_doctor before EDA 工作台 mounts returns structured engine_unavailable',
      beforeMount.value?.ok === false && beforeMount.value?.source === 'autoeda-bridge' && beforeMount.value?.error?.code === 'engine_unavailable',
      JSON.stringify(beforeMount.value?.error).slice(0, 160))
  }

  // 2. Click it: the layout renders the keyed `main` slot, mounting the workbench.
  await dismissDshOverlays(2000)
  await evaluate(`document.querySelector('[data-autoeda-smoke-entry="1"]').click()`)

  let snapshot = null
  const readyDeadline = Date.now() + 90000
  while (Date.now() < readyDeadline) {
    await sleep(250)
    snapshot = await evaluate(`(() => {
      const state = window.__autoeda
      if (!state) return null
      const text = (id) => document.getElementById(id)?.textContent ?? ''
      return {
        ready: state.ready === true,
        status: state.status,
        error: state.error,
        declaration: state.declaration,
        ping: state.ping,
        selftest: state.selftest,
        parser: state.parser,
        geomResult: state.geomResult,
        engine: state.engine,
        document: state.document,
        errorEnvelope: state.errorEnvelope,
        statusText: text('autoeda-status'),
        declarationText: text('autoeda-declaration'),
        selftestText: text('autoeda-selftest-summary'),
        parserText: text('autoeda-parser-summary'),
        hitText: text('autoeda-hit'),
        distanceText: text('autoeda-distance'),
        documentText: text('autoeda-document'),
        hasCanvas: Boolean(document.getElementById('autoeda-scene')),
      }
    })()`)
    if (snapshot?.ready && snapshot.declaration && snapshot.selftest && snapshot.parser && snapshot.geomResult &&
        snapshot.engine && snapshot.document && snapshot.errorEnvelope) break
    if (snapshot?.error) break
  }

  if (!snapshot) throw new Error('workbench never exposed window.__autoeda after clicking the sidebar entry')
  if (snapshot.error) {
    console.log('  error   :', snapshot.status, '|', snapshot.error)
    console.log('  console :', JSON.stringify(consoleErrors.slice(0, 60)))
    throw new Error('workbench reported a boot error')
  }
  if (!snapshot.ready) throw new Error('workbench did not reach ready state in 90s; status=' + snapshot.status)

  console.log('status   : ' + snapshot.statusText)
  console.log('declared : ' + snapshot.declarationText)
  console.log('ping     : ' + JSON.stringify(snapshot.ping))
  console.log('selftest : ' + snapshot.selftestText + ' (' + snapshot.selftest.tests.map((item) => (item.pass ? '✓' : '✗') + ' ' + item.name).join(', ') + ')')
  console.log('parser   : ' + snapshot.parserText + ' root=' + snapshot.parser.root + ' nodes=' + snapshot.parser.nodes + ' lists=' + snapshot.parser.lists + ' symbols=' + snapshot.parser.symbols + ' maxDepth=' + snapshot.parser.maxDepth)
  console.log('initial  : ' + JSON.stringify(snapshot.geomResult) + ' canvas=' + snapshot.hasCanvas + ' hitText=' + snapshot.hitText + ' distanceText=' + snapshot.distanceText)
  console.log('engine   : ' + JSON.stringify(snapshot.engine))
  console.log('document : ' + JSON.stringify(snapshot.document))
  console.log('errorEnv : ' + JSON.stringify(snapshot.errorEnvelope))

  check('workbench reached ready state', snapshot.ready === true, snapshot.statusText)
  check('engine declaration pins Emscripten 7.0.5 / KiCad 10.0.9 / engine 0.1.0 / ABI 1',
    snapshot.declaration.emscripten === '7.0.5' && snapshot.declaration.kicad === '10.0.9' &&
    snapshot.declaration.engine === '0.1.0' && snapshot.declaration.api === 1 &&
    snapshot.declaration.artifact === 'autoeda_engine.wasm' && snapshot.declaration.loader === 'autoeda_engine.js' &&
    snapshot.declaration.license === 'GPL-3.0-or-later',
    JSON.stringify(snapshot.declaration))
  check('declaration is rendered in the React workbench',
    snapshot.declarationText.includes('Emscripten 7.0.5') && snapshot.declarationText.includes('KiCad 10.0.9') &&
    snapshot.declarationText.includes('engine 0.1.0'), snapshot.declarationText)
  check('kicad-wasm ping emits KiCad 10.0.9',
    typeof snapshot.ping?.version === 'string' && snapshot.ping.version.includes('KiCad 10.0.9'),
    String(snapshot.ping?.version ?? ''))
  check('kimath selftest 8/8 PASS', snapshot.selftest.ok === true && snapshot.selftest.passed === 8 && snapshot.selftest.total === 8, snapshot.selftest.passed + '/' + snapshot.selftest.total)
  check('8051 sample parsed by KiCad sexpr', snapshot.parser.root === 'kicad_sch' && snapshot.parser.nodes === 15893, 'root=' + snapshot.parser.root + ' nodes=' + snapshot.parser.nodes)
  const initial = snapshot.geomResult
  check('initial SEG::Intersect hit at [85,72]', initial.intersects === true && Array.isArray(initial.hit) && initial.hit[0] === 85 && initial.hit[1] === 72, JSON.stringify(initial))
  check('initial SEG::Distance is 0', initial.distance === 0, 'distance=' + initial.distance)

  check('autoeda_engine.info reports the real KiCad document-object ABI',
    snapshot.engine.abi === 1 && snapshot.engine.core === 'kicad-cpp' &&
    snapshot.engine.documentClass === 'KICAD_TITLE_BLOCK+PAGE_INFO' &&
    Array.isArray(snapshot.engine.commands) && snapshot.engine.commands.includes('document.set'),
    JSON.stringify(snapshot.engine))
  check('Worker instantiated and read/wrote a real KiCad TITLE_BLOCK + PAGE_INFO',
    snapshot.document.object === 'KICAD_TITLE_BLOCK' &&
    snapshot.document.page?.object === 'KICAD_PAGE_INFO' &&
    snapshot.document.title === '8051 最小系统' &&
    snapshot.document.revision === 'A' && snapshot.document.company === 'AutoEDA x DSH' &&
    snapshot.document.page.paper === 'A4' && snapshot.document.page.portrait === false &&
    Math.abs(snapshot.document.page.widthMm - 297.0022) < 0.05 &&
    Math.abs(snapshot.document.page.heightMm - 210.0072) < 0.05 &&
    JSON.stringify(snapshot.document.comments) === JSON.stringify(['generated in browser', 'KiCad TITLE_BLOCK / PAGE_INFO']),
    JSON.stringify(snapshot.document))
  check('unknown command returned the unified failure envelope',
    snapshot.errorEnvelope.id === 'boot-unknown-command' && snapshot.errorEnvelope.cmd === 'no.such.command' &&
    snapshot.errorEnvelope.ok === false && snapshot.errorEnvelope.error?.code === 'unknown_command' &&
    typeof snapshot.errorEnvelope.error?.message === 'string' && snapshot.errorEnvelope.error.message.length > 0 &&
    !('result' in snapshot.errorEnvelope), JSON.stringify(snapshot.errorEnvelope))
  check('engine document card is rendered by React',
    snapshot.documentText.includes('autoeda_engine · KiCad 文档对象') &&
    snapshot.documentText.includes('8051 最小系统') &&
    snapshot.documentText.includes('A4 · landscape') &&
    snapshot.documentText.includes('error envelope OK') &&
    snapshot.documentText.includes('unknown_command'), snapshot.documentText.slice(0, 320))

  // 3. Engine-owned WebGL2 GAL canvas (issue #4): the React workbench handed
  // #autoeda-scene to the Worker with transferControlToOffscreen(); the real
  // KIGFX::OPENGL_GAL created the WebGL2 context and drew the command scene.
  const galState = await evaluate('window.__autoeda.galState()')
  const galReadback = await evaluate('window.__autoeda.galReadback()')
  const galProbe = await evaluate('window.__galProbe')
  console.log('gal      : ' + JSON.stringify({
    initialized: galState.initialized, renderer: galState.renderer, requestedBackend: galState.requestedBackend,
    gl: galState.gl, width: galState.width, height: galState.height, dpr: galState.dpr,
    zoom: galState.zoom, worldScale: galState.worldScale, lookAt: galState.lookAt,
    frameCount: galState.frameCount, glError: galState.glError, lastRenderError: galState.lastRenderError,
    sceneCounts: galState.sceneCounts,
  }))
  console.log('readback : ' + JSON.stringify(galReadback))
  console.log('probe    : ' + JSON.stringify(galProbe))

  check('engine initialized a real KIGFX::OPENGL_GAL on WebGL2',
    galState.initialized === true && galState.renderer === 'KIGFX::OPENGL_GAL' &&
    galState.requestedBackend === 'WebGL2' && Boolean(galState.gl) && galState.gl.backend === 'WebGL2' &&
    typeof galState.gl.vendor === 'string' && galState.gl.vendor.length > 0 &&
    typeof galState.gl.renderer === 'string' && galState.gl.renderer.length > 0 &&
    typeof galState.gl.version === 'string' && galState.gl.version.length > 0,
    JSON.stringify(galState.gl))
  check('GAL rendered frames with zero GL errors',
    galState.frameCount > 0 && galState.glError === 0 && galState.lastRenderError === '',
    'frames=' + galState.frameCount + ' glError=' + galState.glError + ' lastRenderError=' + JSON.stringify(galState.lastRenderError))
  check('GAL scene holds the segments, rect, circle and label issued by commands',
    galState.sceneCounts.segments === 2 && galState.sceneCounts.rects === 1 &&
    galState.sceneCounts.circles === 1 && galState.sceneCounts.labels === 1,
    JSON.stringify(galState.sceneCounts))
  check('glReadPixels read back a non-empty multi-color WebGL2 frame',
    galReadback.valid === true && galReadback.readBytes > 0 && galReadback.nonEmpty === true &&
    galReadback.nonBackgroundPixels > 0 && galReadback.distinctColors > 1 && galReadback.glError === 0,
    JSON.stringify(galReadback))
  check('main thread transferred #autoeda-scene to the Worker and created no GL/2D context',
    galProbe.transfers.filter((id) => id === 'autoeda-scene').length === 1 &&
    galProbe.mainContexts.filter((entry) => entry.id === 'autoeda-scene').length === 0,
    JSON.stringify(galProbe))


  // ---- DSH Remote bridge (issue #19): Host agent tools -> this page's single Worker --------
  // Every hostTool() call runs the production kicad_* tool on the DSH Host (ctx.tools.execute)
  // and travels over /autoeda-bridge to the long-poll on this page, which forwards it to the one
  // autoeda_engine.wasm Worker the human UI is looking at.
  let bridgeWait = null
  if (runRemoteBridge) {
    const connectDeadline = Date.now() + 10000
    while (Date.now() < connectDeadline) {
      bridgeWait = await bridgeStatus()
      if (bridgeWait?.connectedClients >= 1) break
      await sleep(100)
    }
    check('Remote bridge: the open workbench page is connected to the Host bridge',
      bridgeWait?.connectedClients >= 1 && bridgeWait?.route === '/autoeda-bridge', JSON.stringify(bridgeWait))

    const doctor = await hostTool('kicad_doctor')
    const dv = doctor.value
    check('Remote bridge: kicad_doctor reaches the browser autoeda_engine.wasm Worker through ctx.tools.execute',
      dv?.ok === true && dv.source === 'autoeda-bridge' && dv.cmd === 'engine.status' && dv.stage === 'schematic' && dv.snapshotRef === 'snapshot-2',
      JSON.stringify({ ok: dv?.ok, source: dv?.source, cmd: dv?.cmd, stage: dv?.stage, snapshotRef: dv?.snapshotRef }))
    check('Remote bridge: result carries stage, snapshotRef, ERC/DRC summary, active object and next actions',
      dv?.ercDrc?.erc?.available === false && dv.ercDrc.erc.status === 'not_implemented' && dv.ercDrc.drc.status === 'not_implemented' &&
      dv.activeObject?.object === 'KICAD_TITLE_BLOCK' && dv.activeObject?.title === '8051 最小系统' && dv.activeObject?.snapshotRef === 'snapshot-2' &&
      Array.isArray(dv.nextActions) && dv.nextActions.includes('document.get') && dv.nextActions.includes('document.set'),
      JSON.stringify({ erc: dv?.ercDrc?.erc, activeTitle: dv?.activeObject?.title, nextActions: dv?.nextActions }))
    check('Remote bridge: the structured value is also rendered as the tool text content',
      typeof doctor.content?.[0]?.text === 'string' && doctor.content[0].text.includes('"snapshotRef": "snapshot-2"') && doctor.isError === false,
      String(doctor.content?.[0]?.text ?? '').slice(0, 80).replace(/\n/g, ' '))

    // Agent edit: Host tool -> Remote bridge -> the SAME Worker the human page booted.
    const generated = await hostTool('kicad_generate_schematic', {
      design: {
        title: 'Agent Title', rev: 'B', company: 'Agent Co', date: '2026-12-29', paper: 'A4',
        comments: ['agent edit via Remote bridge'], components: [], nets: [],
      },
    })
    const gv = generated.value
    check('Remote bridge: kicad_generate_schematic writes TITLE_BLOCK fields through the browser Worker',
      gv?.ok === true && gv.source === 'autoeda-bridge' && gv.cmd === 'document.set' && gv.snapshotRef === 'snapshot-3' &&
      Array.isArray(gv.applied) && gv.applied.includes('title') && gv.applied.includes('revision') && gv.applied.includes('company'),
      JSON.stringify({ ok: gv?.ok, cmd: gv?.cmd, snapshotRef: gv?.snapshotRef, applied: gv?.applied }))

    let agentVisible = null
    const agentDeadline = Date.now() + 5000
    while (Date.now() < agentDeadline) {
      await sleep(120)
      agentVisible = await evaluate(`(() => {
        const state = window.__autoeda
        if (!state || !state.document) return null
        const input = (id) => document.getElementById(id)?.value ?? null
        const card = document.getElementById('autoeda-document')
        return {
          title: state.document.title, revision: state.document.revision, company: state.document.company,
          snapshotRef: state.document.snapshotRef,
          editTitle: input('autoeda-edit-title'), editRevision: input('autoeda-edit-revision'), editCompany: input('autoeda-edit-company'),
          documentText: card ? card.textContent : '',
        }
      })()`)
      if (agentVisible?.title === 'Agent Title' && agentVisible.snapshotRef === 'snapshot-3') break
    }
    check('human workbench shows the agent edit from the Host without any reload (same Worker)',
      agentVisible?.title === 'Agent Title' && agentVisible.revision === 'B' && agentVisible.company === 'Agent Co' &&
      agentVisible.snapshotRef === 'snapshot-3' && agentVisible.editTitle === 'Agent Title' && agentVisible.editRevision === 'B' &&
      agentVisible.editCompany === 'Agent Co' &&
      agentVisible.documentText.includes('Agent Title') && agentVisible.documentText.includes('Agent Co'),
      JSON.stringify({ title: agentVisible?.title, revision: agentVisible?.revision, company: agentVisible?.company, snapshotRef: agentVisible?.snapshotRef }))

    const doctorAfterAgent = await hostTool('kicad_doctor')
    check('Remote bridge: the next Host call reads the snapshot the agent edit produced in that same Worker',
      doctorAfterAgent.value?.ok === true && doctorAfterAgent.value.snapshotRef === 'snapshot-3' &&
      doctorAfterAgent.value.activeObject?.title === 'Agent Title' && doctorAfterAgent.value.activeObject?.revision === 'B' &&
      doctorAfterAgent.value.activeObject?.company === 'Agent Co',
      JSON.stringify({ snapshotRef: doctorAfterAgent.value?.snapshotRef, title: doctorAfterAgent.value?.activeObject?.title }))

    // Human edit: real DOM inputs + the apply button -> document.set on that same Worker.
    const typed = await evaluate(`(() => {
      const set = (id, value) => {
        const input = document.getElementById(id)
        if (!input) return false
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        setter.call(input, value)
        input.dispatchEvent(new Event('input', { bubbles: true }))
        input.addEventListener('change', () => {}, { once: true })
        input.dispatchEvent(new Event('change', { bubbles: true }))
        return true
      }
      return {
        title: set('autoeda-edit-title', 'Human Title'),
        revision: set('autoeda-edit-revision', 'C'),
        company: set('autoeda-edit-company', 'Human Co'),
      }
    })()`)
    check('human edit inputs exist in the workbench DOM', typed.title && typed.revision && typed.company, JSON.stringify(typed))
    await sleep(250)
    const typedValues = await evaluate(`['autoeda-edit-title','autoeda-edit-revision','autoeda-edit-company'].map((id) => document.getElementById(id)?.value ?? null)`)
    check('human inputs accept the typed values (React state updated)',
      JSON.stringify(typedValues) === JSON.stringify(['Human Title', 'C', 'Human Co']), JSON.stringify(typedValues))

    await evaluate(`document.getElementById('autoeda-apply-edit').click()`)
    let humanVisible = null
    const humanDeadline = Date.now() + 5000
    while (Date.now() < humanDeadline) {
      await sleep(120)
      humanVisible = await evaluate(`(() => {
        const state = window.__autoeda
        if (!state || !state.document) return null
        const card = document.getElementById('autoeda-document')
        return {
          title: state.document.title, revision: state.document.revision, company: state.document.company,
          snapshotRef: state.document.snapshotRef,
          documentText: card ? card.textContent : '',
          error: document.getElementById('autoeda-edit-error')?.textContent ?? '',
        }
      })()`)
      if (humanVisible?.title === 'Human Title' && humanVisible.snapshotRef === 'snapshot-4') break
    }
    check('human edit in the workbench writes the shared Worker document (document.set -> snapshot-4)',
      humanVisible?.title === 'Human Title' && humanVisible.revision === 'C' && humanVisible.company === 'Human Co' &&
      humanVisible.snapshotRef === 'snapshot-4' && humanVisible.documentText.includes('Human Title') && humanVisible.error === '',
      JSON.stringify({ title: humanVisible?.title, revision: humanVisible?.revision, company: humanVisible?.company, snapshotRef: humanVisible?.snapshotRef, error: humanVisible?.error }))

    const doctorAfterHuman = await hostTool('kicad_doctor')
    check('Remote bridge: Host agent call picks up the human edit from the same Worker (shared state both ways)',
      doctorAfterHuman.value?.ok === true && doctorAfterHuman.value.snapshotRef === 'snapshot-4' &&
      doctorAfterHuman.value.activeObject?.title === 'Human Title' && doctorAfterHuman.value.activeObject?.revision === 'C' &&
      doctorAfterHuman.value.activeObject?.company === 'Human Co',
      JSON.stringify({ snapshotRef: doctorAfterHuman.value?.snapshotRef, activeObject: doctorAfterHuman.value?.activeObject && {
        title: doctorAfterHuman.value.activeObject.title, revision: doctorAfterHuman.value.activeObject.revision, company: doctorAfterHuman.value.activeObject.company,
      } }))

    const validated = await hostTool('kicad_validate_schematic', { schematic: 'ignored-browser-path.kicad_sch' })
    check('Remote bridge: kicad_validate_schematic reports the honest ERC/DRC boundary from the engine status',
      validated.value?.ok === true && validated.value.tool === 'kicad_validate_schematic' && validated.value.snapshotRef === 'snapshot-4' &&
      validated.value.erc?.status === 'not_implemented' && validated.value.drc?.status === 'not_implemented',
      JSON.stringify({ snapshotRef: validated.value?.snapshotRef, erc: validated.value?.erc }))

    const search = await hostTool('kicad_search_symbols', { query: 'led' })
    check('Remote bridge: browser path returns browser_unsupported instead of spawning python/kicad-cli',
      search.value?.ok === false && search.value.source === 'autoeda-bridge' && search.value.error?.code === 'browser_unsupported' &&
      /never starts local python or kicad-cli/.test(search.value.error?.message ?? ''),
      JSON.stringify(search.value?.error).slice(0, 160))
    const exported = await hostTool('kicad_export_schematic', { schematic: 'ignored-browser-path.kicad_sch' })
    check('Remote bridge: export is not silently routed to a local kicad-cli either',
      exported.value?.ok === false && exported.value.error?.code === 'browser_unsupported',
      JSON.stringify(exported.value?.error).slice(0, 160))
  } else {
    console.log('remote bridge: skipped (set AUTOEDA_E2E_TOKEN on the dsh server and this test to run the Host tool acceptance)')
  }

  // 4. Real pointer events: the React handlers forward them to the Worker; the
  // engine updates hover / drag / pan / zoom state and only returns geometry
  // to React when the drag commits on pointerup.
  await evaluate(`document.getElementById('autoeda-scene').scrollIntoView({ block: 'center' })`)
  await sleep(400)
  const from = await evaluate('window.__autoeda.worldToClient(20, 30)')
  const to = await evaluate('window.__autoeda.worldToClient(95, 130)')
  console.log('drag     : from=' + JSON.stringify(from) + ' to=' + JSON.stringify(to))

  // The first-run DSH dialog mounts a full-screen mask a few seconds after the
  // workbench opens. Close it so the CDP mouse events land on #autoeda-scene.
  const overlayCleared = await dismissDshOverlays(12000)
  check('no DSH overlay intercepts the workbench canvas', overlayCleared, overlayCleared ? 'canvas reachable' : 'overlay still present')
  await sleep(250)

  // Wait until any delayed first-run modal has appeared and been dismissed and
  // the canvas endpoint is the top-most element under the pointer again.
  let uncovered = false
  let dismissedModals = 0
  const uncoveredDeadline = Date.now() + 15000
  while (Date.now() < uncoveredDeadline) {
    const dismissed = await dismissFirstRunModals()
    if (dismissed > 0) { dismissedModals += dismissed; await sleep(300) }
    const probe = await evaluate(`(() => {
      const canvas = document.getElementById('autoeda-scene')
      const hit = document.elementFromPoint(${from.x}, ${from.y})
      return { hitCanvas: hit === canvas, hitTag: hit ? hit.tagName + '.' + (typeof hit.className === 'string' ? hit.className : '') : 'none', sinceNavMs: performance.now() }
    })()`)
    if (probe.hitCanvas && probe.sinceNavMs > 6000) { uncovered = true; break }
    await sleep(250)
  }
  check('canvas endpoint is reachable by real pointer input (no modal overlay)', uncovered, 'dismissed modals=' + dismissedModals)
  if (!uncovered) throw new Error('a DSH modal overlay still covers the canvas endpoint')
  const hitTarget = await evaluate(`(() => {
    const node = document.elementFromPoint(${from.x}, ${from.y})
    return node ? node.tagName + '#' + node.id : null
  })()`)
  check('pointer target at endpoint A is the workbench canvas', hitTarget === 'CANVAS#autoeda-scene', hitTarget ?? 'none')

  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y })
  await sleep(120)
  const hover = await evaluate('window.__autoeda.galState()')
  console.log('hover    : ' + JSON.stringify(hover.hover) + ' counters=' + JSON.stringify(hover.counters))
  check('pointermove forwarded to the engine hit-tests endpoint A in engine state',
    Boolean(hover.hover) && hover.hover.segment === 0 && hover.hover.end === 0 &&
    hover.pointer.inside === true && hover.counters.inputEvents > 0,
    JSON.stringify(hover.hover))

  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', buttons: 1, clickCount: 1 })
  let midDrag = null
  for (let step = 1; step <= 8; step++) {
    const t = step / 8
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t, button: 'left', buttons: 1 })
    await sleep(30)
    if (step === 5) {
      midDrag = await evaluate(`(async () => {
        const state = await window.__autoeda.galState()
        return {
          engineSegment: state.segments[0],
          engineDrag: state.drag,
          dragMoves: state.counters.dragMoves,
          reactSegment: window.__autoeda.segments[0],
          geomResult: window.__autoeda.geomResult,
        }
      })()`)
    }
  }
  console.log('midDrag  : ' + JSON.stringify(midDrag))
  check('high-frequency pointermove updates engine drag state without a React state update',
    Boolean(midDrag) && midDrag.dragMoves >= 5 && Boolean(midDrag.engineDrag) && midDrag.engineDrag.segment === 0 &&
    midDrag.engineSegment.x1 !== 20 && midDrag.reactSegment.x1 === 20 && midDrag.reactSegment.y1 === 30 &&
    Boolean(midDrag.geomResult) && midDrag.geomResult.intersects === true,
    JSON.stringify(midDrag))

  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', buttons: 0, clickCount: 1 })

  let after = null
  const dragDeadline = Date.now() + 5000
  while (Date.now() < dragDeadline) {
    await sleep(120)
    after = await evaluate(`(() => {
      const state = window.__autoeda
      return state && state.geomResult ? {
        geomResult: state.geomResult,
        segments: state.segments,
        hitText: document.getElementById('autoeda-hit')?.textContent ?? '',
        distanceText: document.getElementById('autoeda-distance')?.textContent ?? '',
      } : null
    })()`)
    if (after?.geomResult && after.geomResult.intersects === false) break
  }
  if (!after) throw new Error('no geometry result after the pointer drag')
  const afterCommit = await evaluate('window.__autoeda.galState()')
  console.log('dragged  : ' + JSON.stringify(after.geomResult) + ' segA=' + JSON.stringify(after.segments[0]) + ' hitText=' + after.hitText + ' distanceText=' + after.distanceText)
  console.log('commit   : ' + JSON.stringify(afterCommit.counters) + ' drag=' + JSON.stringify(afterCommit.drag))

  check('drag moved endpoint A to (95,130) in engine and React state',
    after.segments[0].x1 === 95 && after.segments[0].y1 === 130 &&
    afterCommit.segments[0].x1 === 95 && afterCommit.segments[0].y1 === 130 && afterCommit.drag === null &&
    afterCommit.counters.commits === 1,
    '(' + after.segments[0].x1 + ',' + after.segments[0].y1 + ')')
  check('after drag SEG::Intersect has no hit', after.geomResult.intersects === false && after.geomResult.hit === null, JSON.stringify(after.geomResult))
  check('after drag SEG::Distance > 0', after.geomResult.distance > 0, 'distance=' + after.geomResult.distance)
  check('React hit label follows the committed engine geometry', after.hitText.includes('不相交'), after.hitText)

  // 5. Middle-button drag pans and the wheel zooms the GAL camera in the engine.
  const beforePan = await evaluate('window.__autoeda.galState()')
  const panFrom = await evaluate('window.__autoeda.worldToClient(90, 70)')
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: panFrom.x, y: panFrom.y, button: 'middle', buttons: 4, clickCount: 1 })
  for (let step = 1; step <= 4; step++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: panFrom.x + step * 18, y: panFrom.y + step * 10, button: 'middle', buttons: 4 })
    await sleep(30)
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: panFrom.x + 72, y: panFrom.y + 40, button: 'middle', buttons: 0, clickCount: 1 })

  let afterPan = null
  const panDeadline = Date.now() + 5000
  while (Date.now() < panDeadline) {
    await sleep(100)
    afterPan = await evaluate('window.__autoeda.galState()')
    if (afterPan.counters.panMoves > 0 && afterPan.panning === false && Math.hypot(afterPan.lookAt.x - beforePan.lookAt.x, afterPan.lookAt.y - beforePan.lookAt.y) > 0.01) break
  }
  console.log('pan      : lookAt ' + JSON.stringify(beforePan.lookAt) + ' -> ' + JSON.stringify(afterPan.lookAt) + ' panMoves=' + afterPan.counters.panMoves)
  check('middle-button drag panned the engine camera and counted pan moves',
    afterPan.counters.panMoves > 0 && afterPan.panning === false &&
    Math.hypot(afterPan.lookAt.x - beforePan.lookAt.x, afterPan.lookAt.y - beforePan.lookAt.y) > 0.01,
    JSON.stringify(afterPan.lookAt))

  const beforeWheel = await evaluate('window.__autoeda.galState()')
  const wheelAt = await evaluate('window.__autoeda.worldToClient(90, 70)')
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: wheelAt.x, y: wheelAt.y, deltaX: 0, deltaY: -240 })
  let afterWheel = null
  const wheelDeadline = Date.now() + 5000
  while (Date.now() < wheelDeadline) {
    await sleep(100)
    afterWheel = await evaluate('window.__autoeda.galState()')
    if (afterWheel.counters.wheelEvents > beforeWheel.counters.wheelEvents && afterWheel.zoom !== beforeWheel.zoom) break
  }
  console.log('wheel    : zoom ' + beforeWheel.zoom + ' -> ' + afterWheel.zoom + ' wheelEvents=' + afterWheel.counters.wheelEvents + ' frames=' + afterWheel.frameCount)
  check('wheel event zoomed the engine camera anchored at the pointer',
    afterWheel.counters.wheelEvents > beforeWheel.counters.wheelEvents && afterWheel.zoom !== beforeWheel.zoom &&
    afterWheel.frameCount > beforeWheel.frameCount && afterWheel.glError === 0,
    'zoom=' + beforeWheel.zoom + '->' + afterWheel.zoom)

  if (screenshot) {
    // The drag scrolled the workbench so the canvas was centred; bring the hero
    // back into view before the evidence screenshot is captured.
    await evaluate('(() => { for (const node of [document.scrollingElement, ...document.querySelectorAll(\'*\')]) { if (node && node.scrollTop > 0) node.scrollTop = 0 } })()')
    await sleep(400)
    const shot = await send('Page.captureScreenshot', { format: 'png' })
    fs.mkdirSync(path.dirname(path.resolve(screenshot)), { recursive: true })
    fs.writeFileSync(screenshot, Buffer.from(shot.data, 'base64'))
    console.log('screenshot: ' + path.resolve(screenshot) + ' (' + fs.statSync(screenshot).size + ' bytes)')
  }

  // 4. Page closed: navigating away terminates the browser Worker. The Host must answer
  // engine_unavailable (and never start a second engine or read a stale local file).
  if (runRemoteBridge) {
    await send('Page.navigate', { url: 'about:blank' })
    let closedStatus = null
    const closeDeadline = Date.now() + 5000
    while (Date.now() < closeDeadline) {
      await sleep(100)
      closedStatus = await bridgeStatus()
      if (closedStatus?.connectedClients === 0) break
    }
    check('Remote bridge: closing the workbench page drops the browser client from the Host bridge',
      closedStatus?.connectedClients === 0, JSON.stringify(closedStatus))

    const unavailableStart = Date.now()
    const unavailable = await hostTool('kicad_doctor')
    const unavailableMs = Date.now() - unavailableStart
    check('Remote bridge: with the page closed kicad_doctor answers structured engine_unavailable (no second engine, no stale file)',
      unavailable.value?.ok === false && unavailable.value.source === 'autoeda-bridge' && unavailable.value.error?.code === 'engine_unavailable' && unavailableMs < 5000,
      'code=' + unavailable.value?.error?.code + ' elapsedMs=' + unavailableMs)

    const unavailableAfterClose = await hostTool('kicad_generate_schematic', { design: { title: 'Must Not Apply' } })
    check('Remote bridge: a write tool with the page closed is refused the same way',
      unavailableAfterClose.value?.ok === false && unavailableAfterClose.value.error?.code === 'engine_unavailable',
      JSON.stringify(unavailableAfterClose.value?.error).slice(0, 160))
  }

  if (consoleErrors.length) console.log('console errors: ' + JSON.stringify(consoleErrors.slice(0, 60)))
  const pass = checks.every((item) => item.pass) && consoleErrors.length === 0
  console.log('browser smoke (DSH React slot): ' + (pass ? 'PASS' : 'FAIL'))
  process.exitCode = pass ? 0 : 1
} catch (error) {
  console.log('smoke error: ' + (error?.message ?? error))
  if (consoleErrors.length) console.log('console errors: ' + JSON.stringify(consoleErrors.slice(0, 60)))
  process.exitCode = 1
} finally {
  try { ws?.close() } catch {}
  try { proc.kill() } catch {}
  try { fs.rmSync(profile, { recursive: true, force: true }) } catch {}
}
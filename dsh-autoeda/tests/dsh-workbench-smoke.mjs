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
//   4. a real pointer drag on the canvas endpoint is posted to the Worker and
//      the returned geometry flips from intersecting to separated.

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
  '--disable-gpu',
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
      consoleErrors.push('log: ' + message.params.entry.text)
    }
  }

  await send('Runtime.enable')
  await send('Page.enable')
  await send('Log.enable')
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
  if (!entryText) {
    const buttonTexts = await evaluate(`[...document.querySelectorAll('button')].map((node) => (node.getAttribute('aria-label') || node.textContent || '').trim()).filter(Boolean).slice(0, 24)`)
    console.log('  buttons :', JSON.stringify(buttonTexts))
    throw new Error('sidebar entry not found')
  }

  // 2. Click it: the layout renders the keyed `main` slot, mounting the workbench.
  await evaluate(`document.querySelector('[data-autoeda-smoke-entry="1"]').click()`)

  let snapshot = null
  const readyDeadline = Date.now() + 45000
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
    console.log('  console :', JSON.stringify(consoleErrors.slice(0, 8)))
    throw new Error('workbench reported a boot error')
  }
  if (!snapshot.ready) throw new Error('workbench did not reach ready state in 45s; status=' + snapshot.status)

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
  check('engine declaration pins Emscripten 7.0.5 / KiCad 10.0.5 / engine 0.1.0 / ABI 1',
    snapshot.declaration.emscripten === '7.0.5' && snapshot.declaration.kicad === '10.0.5' &&
    snapshot.declaration.engine === '0.1.0' && snapshot.declaration.api === 1 &&
    snapshot.declaration.artifact === 'autoeda_engine.wasm' && snapshot.declaration.loader === 'autoeda_engine.js' &&
    snapshot.declaration.license === 'GPL-3.0-or-later',
    JSON.stringify(snapshot.declaration))
  check('declaration is rendered in the React workbench',
    snapshot.declarationText.includes('Emscripten 7.0.5') && snapshot.declarationText.includes('KiCad 10.0.5') &&
    snapshot.declarationText.includes('engine 0.1.0'), snapshot.declarationText)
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

  // 3. Real pointer drag: endpoint A (20,30) -> (95,130).
  await evaluate(`document.getElementById('autoeda-scene').scrollIntoView({ block: 'center' })`)
  await sleep(400)
  const rect = await evaluate(`(() => {
    const canvas = document.getElementById('autoeda-scene')
    const box = canvas.getBoundingClientRect()
    return { left: box.left, top: box.top, w: canvas.clientWidth, h: canvas.clientHeight }
  })()`)
  const toScreen = (wx, wy) => ({
    x: rect.left + 34 + (wx / 180) * (rect.w - 68),
    y: rect.top + 34 + (wy / 140) * (rect.h - 68),
  })
  const from = toScreen(20, 30)
  const to = toScreen(95, 130)

  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y })
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', buttons: 1, clickCount: 1 })
  for (let step = 1; step <= 8; step++) {
    const t = step / 8
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t, button: 'left', buttons: 1 })
    await sleep(30)
  }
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
  console.log('dragged  : ' + JSON.stringify(after.geomResult) + ' segA=' + JSON.stringify(after.segments[0]) + ' hitText=' + after.hitText + ' distanceText=' + after.distanceText)

  check('drag moved endpoint A to ~(95,130)', after.segments[0].x1 === 95 && after.segments[0].y1 === 130, '(' + after.segments[0].x1 + ',' + after.segments[0].y1 + ')')
  check('after drag SEG::Intersect has no hit', after.geomResult.intersects === false && after.geomResult.hit === null, JSON.stringify(after.geomResult))
  check('after drag SEG::Distance > 0', after.geomResult.distance > 0, 'distance=' + after.geomResult.distance)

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

  if (consoleErrors.length) console.log('console errors: ' + JSON.stringify(consoleErrors.slice(0, 8)))
  const pass = checks.every((item) => item.pass) && consoleErrors.length === 0
  console.log('browser smoke (DSH React slot): ' + (pass ? 'PASS' : 'FAIL'))
  process.exitCode = pass ? 0 : 1
} catch (error) {
  console.log('smoke error: ' + (error?.message ?? error))
  if (consoleErrors.length) console.log('console errors: ' + JSON.stringify(consoleErrors.slice(0, 8)))
  process.exitCode = 1
} finally {
  try { ws?.close() } catch {}
  try { proc.kill() } catch {}
  try { fs.rmSync(profile, { recursive: true, force: true }) } catch {}
}
// Headless-Chrome smoke test for issue #18 (OPFS persistence).
//
//   node dsh-autoeda/tests/dsh-opfs-persistence-smoke.mjs <dsh-token-url> [download-dir]
//
// `DSH_URL` and `DSH_SMOKE_DOWNLOAD_DIR` are accepted as alternatives. The token
// URL is never printed: only the non-secret origin and assertion results are.
//
// Runs against a REAL `dsh --profile ...` web server and a REAL headless Chrome
// (fresh user-data-dir, so every run starts from an empty same-origin OPFS):
//   AC1  working copy + stage snapshots + stage log are written to OPFS
//        (navigator.storage.getDirectory) under a design/session namespace,
//        sealed with schema/version + SHA-256 and temp + verify + atomic rename;
//   AC2  a real page reload restores design, current snapshot and timeline from
//        OPFS through the real WASM engine command bus, visibly in the UI;
//   AC3  explicit export: (a) browser Blob/anchor download, (b) POST to the DSH
//        host route that writes into the DSH session working directory;
//   AC4  restore/export start no local process (static scan of the host glue),
//        and a torn snapshot file falls back to the previous complete snapshot
//        without touching it.

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const url = process.argv[2] ?? process.env.DSH_URL
const downloadDirOverride = process.argv[3] ?? process.env.DSH_SMOKE_DOWNLOAD_DIR ?? ''

if (!url) {
  console.error('usage: node dsh-autoeda/tests/dsh-opfs-persistence-smoke.mjs <dsh-token-url> [download-dir]')
  process.exit(2)
}

let origin
try {
  origin = new URL(url).origin
} catch {
  console.error('DSH URL is not a valid absolute URL')
  process.exit(2)
}

const OPFS_SCHEMA = 'autoeda.opfs/v1'
const OPFS_VERSION = 1
const EXPORT_SCHEMA = 'autoeda.export/v1'
const EXPORT_SCHEMA_VERSION = 1
const DESIGN_ID = '8051-min-system'
const BASELINE_TITLE = '8051 最小系统'
const BASELINE_REVISION = 'A'
const EDITED_TITLE = '8051 最小系统 OPFS 恢复'
const EDITED_REVISION = 'B-OPFS'
const STAGE_NOTE = 'SCH 布局完成 · 快照 #2 已提交'
const EXPORT_ROUTE = '/autoeda-wasm/session-export'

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

const port = 9300 + Math.floor(Math.random() * 500)
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-opfs-chrome-'))
const tempDownloadDir = downloadDirOverride ? '' : fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-opfs-downloads-'))
const downloadDir = downloadDirOverride || tempDownloadDir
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
      const res = await fetch('http://127.0.0.1:' + port + '/json/list')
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
let exportRequests = 0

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
  console.log('  [' + (pass ? 'PASS' : 'FAIL') + '] ' + name + (detail ? ' — ' + detail : ''))
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']'
  const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort()
  return '{' + keys.map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}'
}

function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex')
}

function parseSealed(text) {
  let record
  try {
    record = JSON.parse(text)
  } catch (error) {
    return { ok: false, reason: 'invalid JSON: ' + error.message }
  }
  if (!record || typeof record !== 'object' || Array.isArray(record)) return { ok: false, reason: 'not an object' }
  if (record.schema !== OPFS_SCHEMA || record.schemaVersion !== OPFS_VERSION) return { ok: false, reason: 'unexpected schema/version' }
  if (typeof record.checksum !== 'string' || !/^[0-9a-f]{64}$/.test(record.checksum)) return { ok: false, reason: 'missing checksum' }
  const body = Object.assign({}, record)
  delete body.checksum
  if (sha256Hex(canonicalJson(body)) !== record.checksum) return { ok: false, reason: 'checksum mismatch' }
  return { ok: true, record }
}

function verifyBundle(text) {
  let bundle
  try {
    bundle = JSON.parse(text)
  } catch (error) {
    return { ok: false, reason: 'invalid JSON: ' + error.message }
  }
  if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) return { ok: false, reason: 'not an object' }
  if (bundle.schema !== EXPORT_SCHEMA || bundle.schemaVersion !== EXPORT_SCHEMA_VERSION) return { ok: false, reason: 'unexpected schema/version' }
  if (typeof bundle.checksum !== 'string' || !/^[0-9a-f]{64}$/.test(bundle.checksum)) return { ok: false, reason: 'missing checksum' }
  const body = Object.assign({}, bundle)
  delete body.checksum
  if (sha256Hex(canonicalJson(body)) !== bundle.checksum) return { ok: false, reason: 'checksum mismatch' }
  return { ok: true, bundle }
}
// A fresh Chrome profile lands on DSH's first-run dialog / welcome mask, which
// swallows pointer events. Close them through the same buttons a user would
// click before every real pointer interaction.
async function dismissDshOverlays(waitMs = 8000) {
  const deadline = Date.now() + waitMs
  while (Date.now() < deadline) {
    let state = null
    try {
      state = await evaluate(`(() => {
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
    } catch {
      await sleep(250)
      continue
    }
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

// Wait for the SPA shell + sidebar entry, click it, then wait until the real
// Worker/WASM workbench has hydrated its OPFS namespace for this DSH session.
async function openWorkbench(label) {
  let entryText = null
  const shellDeadline = Date.now() + 40000
  while (Date.now() < shellDeadline) {
    await sleep(250)
    try {
      entryText = await evaluate(`(() => {
        const button = [...document.querySelectorAll('button')].find((node) =>
          (node.textContent || '').includes('EDA 工作台') ||
          (node.getAttribute('aria-label') || '').includes('EDA 工作台'))
        if (!button) return null
        button.setAttribute('data-autoeda-smoke-entry', '1')
        return (button.getAttribute('aria-label') || button.textContent || '').trim().slice(0, 60)
      })()`)
    } catch {
      entryText = null
    }
    if (entryText) break
  }
  if (!entryText) throw new Error('[' + label + '] sidebar entry "EDA 工作台" not found')
  await dismissDshOverlays(3000)
  await evaluate(`document.querySelector('[data-autoeda-smoke-entry="1"]').click()`)

  let state = null
  const readyDeadline = Date.now() + 90000
  while (Date.now() < readyDeadline) {
    await sleep(250)
    try {
      state = await evaluate(`(() => {
        const s = window.__autoeda
        if (!s || !s.persistence) return null
        return {
          ready: s.ready === true,
          status: s.status,
          error: s.error,
          phase: s.persistence.phase,
          hydrated: s.persistence.hydrated === true,
          available: s.persistence.available === true,
          sessionId: s.persistence.sessionId,
        }
      })()`)
    } catch {
      state = null
    }
    if (state?.error) break
    if (state?.ready && state.hydrated && state.phase === 'ready' && state.sessionId && state.sessionId !== 'local') break
  }
  if (!state || !(state.ready && state.hydrated && state.phase === 'ready' && state.sessionId && state.sessionId !== 'local')) {
    throw new Error('[' + label + '] workbench not ready: ' + JSON.stringify(state))
  }
  await sleep(400)
  return state
}

async function readState() {
  return evaluate(`(() => {
    const s = window.__autoeda
    if (!s) return null
    const p = s.persistence || {}
    const text = (id) => (document.getElementById(id)?.textContent || '').trim()
    return {
      ready: s.ready === true,
      status: s.status,
      error: s.error,
      document: s.document,
      geomResult: s.geomResult,
      segments: s.segments,
      titleInput: s.titleInput,
      revisionInput: s.revisionInput,
      documentMessage: s.documentMessage,
      persistence: {
        schema: p.schema, schemaVersion: p.schemaVersion, phase: p.phase, available: p.available, hydrated: p.hydrated,
        designId: p.designId, sessionId: p.sessionId, namespace: p.namespace, recoveredFrom: p.recoveredFrom,
        corrupted: p.corrupted || [],
        snapshots: (p.snapshots || []).map((item) => ({ seq: item.seq, file: item.file, checksum: item.checksum, label: item.label, stageId: item.stageId, stageName: item.stageName, createdAt: item.createdAt })),
        timeline: (p.timeline || []).map((item) => ({ seq: item.seq, stageId: item.stageId, stageName: item.stageName, note: item.note, snapshotSeq: item.snapshotSeq, at: item.at, checksum: item.checksum })),
        currentSnapshot: p.currentSnapshot, workingCopy: p.workingCopy,
        lastError: p.lastError, message: p.message, exportResult: p.exportResult, downloadResult: p.downloadResult,
      },
      ui: {
        persistenceCard: Boolean(document.getElementById('autoeda-persistence')),
        status: text('autoeda-opfs-status'),
        namespace: text('autoeda-opfs-namespace'),
        currentSnapshot: text('autoeda-current-snapshot'),
        snapshotCount: text('autoeda-snapshot-count'),
        workingCopy: text('autoeda-working-copy'),
        workingCopyMeta: text('autoeda-working-copy-meta'),
        timeline: text('autoeda-stage-timeline'),
        timelineItems: document.querySelectorAll('[data-testid="autoeda-timeline-entry"]').length,
        corrupted: text('autoeda-persistence-corrupted'),
        hasCorruptedBanner: Boolean(document.getElementById('autoeda-persistence-corrupted')),
        persistenceMessage: text('autoeda-persistence-message'),
        documentMessage: text('autoeda-document-message'),
        exportResult: text('autoeda-export-result'),
        downloadResult: text('autoeda-download-result'),
        titleValue: document.getElementById('autoeda-doc-title')?.value ?? null,
        revisionValue: document.getElementById('autoeda-doc-revision')?.value ?? null,
      },
    }
  })()`)
}

async function waitFor(expression, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs
  let last = null
  while (Date.now() < deadline) {
    await sleep(150)
    try {
      last = await evaluate(expression)
    } catch {
      last = null
    }
    if (last) return last
  }
  throw new Error('timeout waiting for ' + label + ' (last=' + JSON.stringify(last) + ')')
}

// Click a real React button with real CDP mouse events after hit-testing it.
async function clickById(id) {
  await evaluate(`(() => { const el = document.getElementById(${JSON.stringify(id)}); if (el) el.scrollIntoView({ block: 'center' }) })()`)
  await sleep(200)
  for (let attempt = 0; attempt < 30; attempt++) {
    const hit = await evaluate(`(() => {
      const el = document.getElementById(${JSON.stringify(id)})
      if (!el) return { ok: false, reason: 'missing' }
      if (el.disabled) return { ok: false, reason: 'disabled' }
      const r = el.getBoundingClientRect()
      const x = r.left + r.width / 2
      const y = r.top + r.height / 2
      const node = document.elementFromPoint(x, y)
      if (!node || !(node === el || el.contains(node))) {
        return { ok: false, reason: 'occluded by ' + (node ? node.tagName + '#' + node.id + '.' + String(node.className || '').slice(0, 40) : 'none') }
      }
      return { ok: true, x, y }
    })()`)
    if (hit?.ok) {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: hit.x, y: hit.y })
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: hit.x, y: hit.y, button: 'left', buttons: 1, clickCount: 1 })
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: hit.x, y: hit.y, button: 'left', buttons: 0, clickCount: 1 })
      return hit
    }
    await dismissDshOverlays(1500)
    await sleep(200)
  }
  throw new Error('could not click #' + id + ' (still occluded or disabled)')
}

// Type into a controlled React input the way a user would (native value setter
// + input event), then wait until React state mirrors the value on __autoeda.
async function setInput(id, mirrorKey, value) {
  const applied = await evaluate(`(() => {
    const el = document.getElementById(${JSON.stringify(id)})
    if (!el) return { ok: false, reason: 'missing' }
    if (el.disabled) return { ok: false, reason: 'disabled' }
    el.focus()
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(el, ${JSON.stringify(value)})
    el.dispatchEvent(new Event('input', { bubbles: true }))
    return { ok: true, value: el.value }
  })()`)
  if (!applied?.ok) throw new Error('cannot set input #' + id + ': ' + JSON.stringify(applied))
  const deadline = Date.now() + 5000
  let current = null
  while (Date.now() < deadline) {
    await sleep(60)
    current = await evaluate(`window.__autoeda ? window.__autoeda[${JSON.stringify(mirrorKey)}] : null`)
    if (current === value) return
  }
  throw new Error('input #' + id + ' state did not update (got ' + JSON.stringify(current) + ')')
}

const OPFS_READ_EXPR = `(async () => {
  const root = await navigator.storage.getDirectory()
  let base = null
  try { base = await root.getDirectoryHandle('autoeda-opfs') } catch (error) { return { error: String(error), files: [] } }
  const files = []
  async function walk(dir, rel) {
    for await (const [name, handle] of dir.entries()) {
      const next = rel + '/' + name
      if (handle.kind === 'directory') await walk(handle, next)
      else files.push({ path: next, text: await (await handle.getFile()).text() })
    }
  }
  await walk(base, 'autoeda-opfs')
  files.sort((a, b) => a.path.localeCompare(b.path))
  return { files }
})()`

async function readOpfs() {
  const tree = await evaluate(OPFS_READ_EXPR)
  if (!tree || tree.error) throw new Error('cannot read OPFS: ' + (tree && tree.error))
  return tree.files
}

// Overwrite one file directly inside the session namespace (simulates a torn
// write left behind by an interrupted writer; not an atomic replace).
function corruptExpr(sessionId, relPath, text) {
  const parts = ['autoeda-opfs', 'v1', 'designs', DESIGN_ID, 'sessions', sessionId, ...relPath.split('/')]
  const name = parts.pop()
  return `(async () => {
    const root = await navigator.storage.getDirectory()
    let dir = root
    for (const part of ${JSON.stringify(parts)}) dir = await dir.getDirectoryHandle(part, { create: false })
    const handle = await dir.getFileHandle(${JSON.stringify(name)}, { create: false })
    const writable = await handle.createWritable()
    await writable.write(${JSON.stringify(text)})
    await writable.close()
    return (await handle.getFile()).text()
  })()`
}
let exportedFilePath = ''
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
      // The #4 GAL WebGL2 workbench smoke filters this same notice; every other
      // console error or uncaught exception still fails this smoke.
      if (!/WARNING: using emscripten GL .*emulation/.test(message.params.entry.text || '')) {
        consoleErrors.push('log: ' + message.params.entry.text)
      }
    } else if (message.method === 'Network.requestWillBeSent') {
      const requestUrl = String(message.params?.request?.url || '').split('?')[0]
      if (requestUrl.endsWith(EXPORT_ROUTE)) exportRequests++
    }
  }

  await send('Runtime.enable')
  await send('Page.enable')
  await send('Log.enable')
  await send('Network.enable')

  // Let the real browser write the Blob/anchor download into a temp folder.
  fs.mkdirSync(downloadDir, { recursive: true })
  let downloadMethod = ''
  try {
    await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir, eventsEnabled: true })
    downloadMethod = 'Browser.setDownloadBehavior'
  } catch {
    await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir })
    downloadMethod = 'Page.setDownloadBehavior'
  }

  // AC4 static evidence: the host export glue must not spawn python / kicad-cli
  // or any other local process. Comments are stripped before scanning.
  const gluePath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'session-export.js')
  const glueSource = fs.readFileSync(gluePath, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\s\/\/\s.*$/gm, '')
  const spawnPattern = /child_process|\bspawn(Sync)?\s*\(|\bexecFile(Sync)?\s*\(|\bexecSync\s*\(|\bexec\s*\(|\bfork\s*\(|kicad-cli|\bpython[0-9.]*\b|\bpy\.exe|\bcmd\.exe|\bpowershell\b/i
  const spawnHits = glueSource.match(spawnPattern)
  check('AC4 host export glue contains no process-spawn API (static scan)', spawnHits === null, spawnHits === null ? 'no child_process/spawn/exec/python/kicad-cli' : JSON.stringify(spawnHits))

  exportRequests = 0
  await send('Page.navigate', { url })
  console.log('dsh web  : ' + origin + ' (token redacted)')
  console.log('downloads: ' + downloadDir + ' via ' + downloadMethod)
  await openWorkbench('initial boot')

  // ---- AC1: fresh namespace seed in same-origin OPFS ----------------------
  let state = await readState()
  check('workbench ready: real Worker/WASM + OPFS hydrated',
    state.ready && state.persistence.phase === 'ready' && state.persistence.available === true && state.persistence.hydrated === true,
    'phase=' + state.persistence.phase + ' recoveredFrom=' + state.persistence.recoveredFrom + ' session=' + state.persistence.sessionId)
  check('OPFS schema/version is autoeda.opfs/v1 v1',
    state.persistence.schema === OPFS_SCHEMA && state.persistence.schemaVersion === OPFS_VERSION,
    state.persistence.schema + ' v' + state.persistence.schemaVersion)

  const sessionId = state.persistence.sessionId
  if (!sessionId || sessionId === 'local') throw new Error('no DSH session id bound to the workbench: ' + sessionId)
  const expectedNamespace = 'autoeda-opfs/v1/designs/' + DESIGN_ID + '/sessions/' + sessionId
  const basePrefix = expectedNamespace + '/'
  console.log('namespace: ' + state.persistence.namespace)
  check('AC1 namespace is scoped by design and DSH session', state.persistence.namespace === expectedNamespace, state.persistence.namespace)
  check('AC1 fresh namespace seeds working copy #1, snapshot #1 and stage entry #1',
    state.persistence.workingCopy?.revision === 1 && state.persistence.currentSnapshot?.seq === 1 &&
    state.persistence.currentSnapshot?.file === 'snapshot-000001.json' && state.persistence.snapshots?.length === 1 && state.persistence.timeline?.length === 1,
    JSON.stringify({ workingCopy: state.persistence.workingCopy?.revision, current: state.persistence.currentSnapshot?.seq, snapshots: state.persistence.snapshots?.length, timeline: state.persistence.timeline?.length }))
  check('baseline document is live in the engine (document.get)',
    state.document?.title === BASELINE_TITLE && state.document?.revision === BASELINE_REVISION,
    JSON.stringify({ title: state.document?.title, revision: state.document?.revision }))
  check('AC2 initial persistence state is visible in the workbench DOM',
    state.ui.persistenceCard && state.ui.namespace === expectedNamespace && state.ui.status.includes('OPFS 可用') &&
    state.ui.currentSnapshot.includes('#1 · snapshot-000001.json') && state.ui.workingCopy === 'revision #1' && state.ui.timeline.includes('初始基线快照 #1'),
    JSON.stringify({ status: state.ui.status, current: state.ui.currentSnapshot, workingCopy: state.ui.workingCopy }))

  let files = await readOpfs()
  let byPath = new Map(files.map((file) => [file.path, file]))
  const seedExpected = ['working-copy.json', 'current.json', 'snapshots/snapshot-000001.json', 'stages/entry-000001.json'].map((rel) => basePrefix + rel)
  const seedSealed = files.map((file) => ({ path: file.path, parsed: parseSealed(file.text) }))
  check('AC1 seed OPFS layout = 4 sealed records under the namespace, no .tmp-* leftovers',
    files.length === 4 && seedExpected.every((item) => byPath.has(item)) && seedSealed.every((item) => item.parsed.ok) && files.every((file) => !file.path.includes('.tmp-')),
    seedSealed.map((item) => item.path.slice(basePrefix.length) + (item.parsed.ok ? ':ok' : ':' + item.parsed.reason)).join(', '))

  const snapshot1Text = byPath.get(basePrefix + 'snapshots/snapshot-000001.json').text
  const seedSnap1 = parseSealed(snapshot1Text).record
  const seedPointer = parseSealed(byPath.get(basePrefix + 'current.json').text).record
  const seedWorkingCopy = parseSealed(byPath.get(basePrefix + 'working-copy.json').text).record
  check('AC1 snapshot #1 checksum is chained by current.json and working-copy.json is revision #1',
    seedSnap1.kind === 'snapshot' && seedSnap1.seq === 1 && seedPointer.kind === 'current' && seedPointer.seq === 1 &&
    seedPointer.snapshotChecksum === seedSnap1.checksum && seedPointer.file === 'snapshot-000001.json' && seedWorkingCopy.kind === 'working-copy' && seedWorkingCopy.revision === 1,
    'snapshot=' + String(seedSnap1.checksum).slice(0, 16) + ' pointer=' + String(seedPointer.checksum).slice(0, 16))
  check('AC1 snapshot #1 payload holds the baseline document + segments',
    seedSnap1.payload?.document?.title === BASELINE_TITLE && seedSnap1.payload?.document?.revision === BASELINE_REVISION &&
    seedSnap1.payload?.segments?.length === 2 && seedSnap1.payload.segments[0].x1 === 20 && seedSnap1.payload.segments[0].y1 === 30,
    JSON.stringify({ title: seedSnap1.payload?.document?.title, revision: seedSnap1.payload?.document?.revision, segA: seedSnap1.payload?.segments?.[0] }))
  // ---- AC1: edits flow through the real engine command bus -> OPFS --------
  await setInput('autoeda-doc-title', 'titleInput', EDITED_TITLE)
  await setInput('autoeda-doc-revision', 'revisionInput', EDITED_REVISION)
  await clickById('autoeda-apply-document')
  await waitFor(`(() => {
    const s = window.__autoeda
    if (!s) return null
    const p = s.persistence
    return p.workingCopy && p.workingCopy.revision >= 2 && s.document && s.document.title === ${JSON.stringify(EDITED_TITLE)} && s.document.revision === ${JSON.stringify(EDITED_REVISION)} ? true : null
  })()`, 15000, 'document.set document.get + working copy #2')
  state = await readState()
  check('document.set/document.get applied title + revision through ae_command_json',
    state.document?.title === EDITED_TITLE && state.document?.revision === EDITED_REVISION && state.ui.titleValue === EDITED_TITLE && state.ui.revisionValue === EDITED_REVISION,
    JSON.stringify({ title: state.document?.title, revision: state.document?.revision }))
  check('AC1 applying the document writes working copy #2 to OPFS and says so in the UI',
    state.persistence.workingCopy?.revision === 2 && state.ui.documentMessage.includes('文档已应用并在 OPFS 中保存') && state.ui.workingCopy === 'revision #2',
    JSON.stringify({ workingCopy: state.persistence.workingCopy?.revision, message: state.ui.documentMessage }))

  files = await readOpfs()
  byPath = new Map(files.map((file) => [file.path, file]))
  const wcAfterApply = parseSealed(byPath.get(basePrefix + 'working-copy.json').text)
  check('AC1 working-copy.json (rev #2) carries the edited document and is checksum-valid',
    wcAfterApply.ok && wcAfterApply.record.revision === 2 && wcAfterApply.record.payload?.document?.title === EDITED_TITLE && wcAfterApply.record.payload?.document?.revision === EDITED_REVISION && files.length === 4,
    'revision=' + wcAfterApply.record?.revision + ' files=' + files.length)

  // ---- Real pointer drag on the canvas: segments change -> debounced save --
  await evaluate(`document.getElementById('autoeda-scene').scrollIntoView({ block: 'center' })`)
  await sleep(400)
  const overlayCleared = await dismissDshOverlays(12000)
  check('no DSH overlay intercepts the workbench canvas', overlayCleared, overlayCleared ? 'canvas reachable' : 'overlay still present')
  await sleep(250)
  // Issue #4 moved the scene onto the KIGFX::OPENGL_GAL WebGL2 canvas, whose
  // camera owns the world->client projection. Ask the live engine camera where
  // world endpoints A(20,30) and (95,130) land on screen instead of assuming
  // the old Canvas2D pad/bounds mapping.
  const from = await evaluate('window.__autoeda.worldToClient(20, 30)')
  const to = await evaluate('window.__autoeda.worldToClient(95, 130)')
  const hitTarget = await evaluate(`(() => {
    const node = document.elementFromPoint(${from.x}, ${from.y})
    return node ? node.tagName + '#' + node.id : null
  })()`)
  check('pointer target at endpoint A is the workbench canvas', hitTarget === 'CANVAS#autoeda-scene', hitTarget ?? 'none')
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y })
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', buttons: 1, clickCount: 1 })
  for (let step = 1; step <= 8; step++) {
    const t = step / 8
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t, button: 'left', buttons: 1 })
    await sleep(30)
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', buttons: 0, clickCount: 1 })
  const drag = await waitFor(`(() => {
    const s = window.__autoeda
    if (!s || !s.geomResult || !s.segments || !s.segments[0]) return null
    if (s.geomResult.intersects !== false || s.segments[0].x1 !== 95 || s.segments[0].y1 !== 130) return null
    return { geom: s.geomResult, segA: s.segments[0], hit: document.getElementById('autoeda-hit')?.textContent || '', distance: document.getElementById('autoeda-distance')?.textContent || '' }
  })()`, 8000, 'pointer drag geometry')
  check('drag moved endpoint A to (95,130); SEG::Intersect no longer hits', drag.segA.x1 === 95 && drag.segA.y1 === 130 && drag.geom.intersects === false && drag.geom.hit === null, JSON.stringify(drag.geom) + ' segA=' + JSON.stringify(drag.segA))
  const autosave = await waitFor(`(() => {
    const s = window.__autoeda
    const wc = s && s.persistence && s.persistence.workingCopy
    return wc && wc.revision >= 3 ? { revision: wc.revision, message: s.persistence.message } : null
  })()`, 10000, 'debounced working-copy autosave after drag')
  check('AC1 drag result is auto-saved to the OPFS working copy (rev #3)', autosave.revision === 3 && String(autosave.message).includes('工作副本已自动保存到 OPFS'), JSON.stringify(autosave))

  // The autosave must carry the dragged geometry and must not burn an extra
  // revision for the payload applyDocument had already persisted.
  const dragFiles = await readOpfs()
  const dragWc = parseSealed(dragFiles.find((file) => file.path === basePrefix + 'working-copy.json')?.text || '')
  check('AC1 the autosaved working-copy.json (rev #3) holds the dragged segment, not a duplicate of #2',
    dragWc.ok && dragWc.record.revision === 3 &&
    dragWc.record.payload?.segments?.[0]?.x1 === 95 && dragWc.record.payload?.segments?.[0]?.y1 === 130 &&
    dragWc.record.payload?.document?.title === EDITED_TITLE && dragWc.record.payload?.document?.revision === EDITED_REVISION,
    JSON.stringify({ revision: dragWc.record?.revision, segA: dragWc.record?.payload?.segments?.[0], title: dragWc.record?.payload?.document?.title }))

  // ---- Explicit stage snapshot #2 + stage log entry #2 ---------------------
  await clickById('autoeda-commit-snapshot')
  await waitFor(`(() => {
    const p = window.__autoeda && window.__autoeda.persistence
    return p && p.currentSnapshot && p.currentSnapshot.seq === 2 && p.snapshots && p.snapshots.length === 2 ? true : null
  })()`, 15000, 'snapshot #2 commit + pointer switch')
  await setInput('autoeda-stage-note', 'stageNote', STAGE_NOTE)
  await clickById('autoeda-record-stage')
  await waitFor(`(() => {
    const p = window.__autoeda && window.__autoeda.persistence
    const last = p && p.timeline && p.timeline[p.timeline.length - 1]
    return p && p.timeline && p.timeline.length === 2 && last && last.note === ${JSON.stringify(STAGE_NOTE)} && last.snapshotSeq === 2 ? true : null
  })()`, 15000, 'stage log entry #2')

  state = await readState()
  check('AC1 snapshot #2 is current in the UI and the timeline shows 2 stages',
    state.persistence.currentSnapshot?.seq === 2 && state.ui.currentSnapshot.includes('#2 · snapshot-000002.json') &&
    state.ui.snapshotCount.includes('2 snapshots') && state.ui.timelineItems === 2 && state.ui.timeline.includes('SCH 布局完成'),
    JSON.stringify({ current: state.ui.currentSnapshot, count: state.ui.snapshotCount, timelineItems: state.ui.timelineItems }))

  files = await readOpfs()
  byPath = new Map(files.map((file) => [file.path, file]))
  const allSealed = files.map((file) => ({ path: file.path, parsed: parseSealed(file.text) }))
  const lateExpected = ['working-copy.json', 'current.json', 'snapshots/snapshot-000001.json', 'snapshots/snapshot-000002.json', 'stages/entry-000001.json', 'stages/entry-000002.json'].map((rel) => basePrefix + rel)
  check('AC1 after snapshot #2: 6 sealed OPFS records (working copy, pointer, 2 snapshots, 2 stage entries), no .tmp-*',
    files.length === 6 && lateExpected.every((item) => byPath.has(item)) && allSealed.every((item) => item.parsed.ok) && files.every((file) => !file.path.includes('.tmp-')),
    allSealed.map((item) => item.path.slice(basePrefix.length) + (item.parsed.ok ? ':ok' : ':' + item.parsed.reason)).join(', '))
  const snap2Before = parseSealed(byPath.get(basePrefix + 'snapshots/snapshot-000002.json').text).record
  const pointerBefore = parseSealed(byPath.get(basePrefix + 'current.json').text).record
  const stage2Before = parseSealed(byPath.get(basePrefix + 'stages/entry-000002.json').text).record
  check('AC1 snapshot #2 is immutable, checksum-chained by current.json, and holds the edited doc + dragged segment',
    snap2Before.kind === 'snapshot' && snap2Before.seq === 2 && pointerBefore.seq === 2 && pointerBefore.file === 'snapshot-000002.json' && pointerBefore.snapshotChecksum === snap2Before.checksum &&
    snap2Before.payload?.document?.title === EDITED_TITLE && snap2Before.payload?.document?.revision === EDITED_REVISION &&
    snap2Before.payload?.segments?.[0]?.x1 === 95 && snap2Before.payload?.segments?.[0]?.y1 === 130,
    'snapshot2=' + String(snap2Before.checksum).slice(0, 16) + ' title=' + snap2Before.payload?.document?.title + ' segA=' + JSON.stringify(snap2Before.payload?.segments?.[0]))
  check('AC1 stage log entry #2 records note, snapshotSeq 2 and timestamp',
    stage2Before.kind === 'stage-entry' && stage2Before.seq === 2 && stage2Before.note === STAGE_NOTE && stage2Before.snapshotSeq === 2 && typeof stage2Before.at === 'string',
    JSON.stringify({ seq: stage2Before.seq, note: stage2Before.note, snapshotSeq: stage2Before.snapshotSeq, at: stage2Before.at }))
  // ---- AC2: real page reload restores from OPFS ---------------------------
  exportRequests = 0
  await send('Page.reload', { ignoreCache: false })
  await openWorkbench('after reload')
  await waitFor(`(() => {
    const s = window.__autoeda
    if (!s || !s.geomResult) return null
    const p = s.persistence
    return p.recoveredFrom === 'current' && p.currentSnapshot && p.currentSnapshot.seq === 2 && s.geomResult.intersects === false ? true : null
  })()`, 30000, 'restored document + geometry after reload')
  const restored = await readState()
  check('AC2 reload recovers from current.json (recoveredFrom=current) in the same namespace',
    restored.persistence.recoveredFrom === 'current' && restored.persistence.namespace === expectedNamespace && restored.persistence.sessionId === sessionId,
    'recoveredFrom=' + restored.persistence.recoveredFrom + ' namespace=' + restored.persistence.namespace)
  check('AC2 reload restores the design through the real engine: title, revision, dragged segment, SEG geometry',
    restored.document?.title === EDITED_TITLE && restored.document?.revision === EDITED_REVISION &&
    restored.titleInput === EDITED_TITLE && restored.revisionInput === EDITED_REVISION &&
    restored.segments?.[0]?.x1 === 95 && restored.segments?.[0]?.y1 === 130 &&
    restored.geomResult?.intersects === false && restored.geomResult?.hit === null && restored.geomResult?.distance > 0,
    JSON.stringify({ title: restored.document?.title, revision: restored.document?.revision, segA: restored.segments?.[0], geom: restored.geomResult }))
  check('AC2 reload restores current snapshot #2, both snapshots and the 2-entry stage timeline',
    restored.persistence.currentSnapshot?.seq === 2 && restored.persistence.currentSnapshot?.file === 'snapshot-000002.json' &&
    restored.persistence.snapshots?.length === 2 && restored.persistence.timeline?.length === 2 &&
    restored.persistence.timeline[1].note === STAGE_NOTE && restored.persistence.timeline[1].snapshotSeq === 2 &&
    restored.persistence.workingCopy?.revision === 3,
    JSON.stringify({ current: restored.persistence.currentSnapshot?.seq, snapshots: restored.persistence.snapshots?.length, timeline: restored.persistence.timeline?.length, workingCopy: restored.persistence.workingCopy?.revision }))
  check('AC2 restored state is visible in the workbench UI after reload',
    restored.ui.status.includes('OPFS 可用') && restored.ui.status.includes('current') &&
    restored.ui.namespace === expectedNamespace &&
    restored.ui.currentSnapshot.startsWith('#2 · snapshot-000002.json') && restored.ui.snapshotCount.includes('2 snapshots') &&
    restored.ui.workingCopy === 'revision #3' && restored.ui.timelineItems === 2 && restored.ui.timeline.includes(STAGE_NOTE) &&
    restored.ui.titleValue === EDITED_TITLE && restored.ui.revisionValue === EDITED_REVISION &&
    restored.ui.persistenceMessage.includes('已从 OPFS 恢复'),
    JSON.stringify({ status: restored.ui.status, current: restored.ui.currentSnapshot, wc: restored.ui.workingCopy, timelineItems: restored.ui.timelineItems, message: restored.ui.persistenceMessage }))
  check('AC4 page reload + restore issued zero host export requests', exportRequests === 0, 'export requests during restore=' + exportRequests)

  // ---- AC3a: explicit export via browser Blob + anchor download ------------
  await clickById('autoeda-download-bundle')
  const downloadResult = await waitFor(`(() => {
    const p = window.__autoeda && window.__autoeda.persistence
    return p && p.downloadResult && p.downloadResult.ok === true ? p.downloadResult : null
  })()`, 15000, 'Blob download result')
  check('AC3 Blob download button reported ok with filename/bytes/sha256',
    downloadResult.ok === true && /^autoeda-8051-min-system-.*\.json$/.test(String(downloadResult.filename)) && downloadResult.bytes > 0 && /^[0-9a-f]{64}$/.test(String(downloadResult.sha256)),
    downloadResult.filename + ' · ' + downloadResult.bytes + ' bytes · sha256 ' + String(downloadResult.sha256).slice(0, 16))
  const downloadPath = path.join(downloadDir, downloadResult.filename)
  let downloaded = null
  const downloadDeadline = Date.now() + 15000
  while (Date.now() < downloadDeadline) {
    if (fs.existsSync(downloadPath)) {
      const buf = fs.readFileSync(downloadPath)
      if (buf.length === downloadResult.bytes) { downloaded = buf; break }
    }
    await sleep(150)
  }
  check('AC3 Blob download landed in the browser download folder as a real file', Boolean(downloaded), downloaded ? downloadPath + ' (' + downloaded.length + ' bytes)' : 'not found: ' + downloadPath)
  if (!downloaded) throw new Error('downloaded bundle not found in ' + downloadDir)
  const downloadedText = downloaded.toString('utf8')
  const downloadedBundle = verifyBundle(downloadedText)
  check('AC3 downloaded bundle file sha256/bytes match the UI result and its canonical checksum verifies',
    sha256Hex(downloaded) === downloadResult.sha256 && downloaded.length === downloadResult.bytes && downloadedBundle.ok && downloadedBundle.bundle.checksum === downloadResult.bundleChecksum,
    downloadedBundle.ok ? 'sha256=' + String(downloadResult.sha256).slice(0, 16) + ' checksum=' + downloadedBundle.bundle.checksum.slice(0, 16) : 'bundle invalid: ' + downloadedBundle.reason)
  check('AC3 downloaded bundle carries the restored design, snapshot #2, timeline and moved segment',
    downloadedBundle.ok && downloadedBundle.bundle.schema === EXPORT_SCHEMA && downloadedBundle.bundle.schemaVersion === EXPORT_SCHEMA_VERSION &&
    downloadedBundle.bundle.designId === DESIGN_ID && downloadedBundle.bundle.sessionId === sessionId &&
    downloadedBundle.bundle.document?.title === EDITED_TITLE && downloadedBundle.bundle.document?.revision === EDITED_REVISION &&
    downloadedBundle.bundle.segments?.[0]?.x1 === 95 && downloadedBundle.bundle.segments?.[0]?.y1 === 130 &&
    downloadedBundle.bundle.currentSnapshot?.seq === 2 && downloadedBundle.bundle.timeline?.length === 2 && downloadedBundle.bundle.timeline[1].note === STAGE_NOTE,
    JSON.stringify({ schema: downloadedBundle.bundle?.schema, title: downloadedBundle.bundle?.document?.title, snapshot: downloadedBundle.bundle?.currentSnapshot?.seq, timeline: downloadedBundle.bundle?.timeline?.length }))
  state = await readState()
  check('AC3 download result is shown in the workbench UI',
    state.ui.downloadResult.includes('已下载 · ' + downloadResult.filename),
    state.ui.downloadResult.slice(0, 120))
  // ---- AC3b: explicit export into the DSH session working directory -------
  await clickById('autoeda-export-session')
  const exportResult = await waitFor(`(() => {
    const p = window.__autoeda && window.__autoeda.persistence
    return p && p.exportResult ? p.exportResult : null
  })()`, 30000, 'DSH session export result')
  check('AC3 host export route answered ok (HTTP 200)', exportResult.ok === true && exportResult.status === 200,
    JSON.stringify({ ok: exportResult.ok, status: exportResult.status, code: exportResult.code, error: exportResult.error }))
  if (exportResult.ok !== true) throw new Error('host export failed: ' + JSON.stringify(exportResult))
  const expectedRelative = new RegExp('^autoeda-opfs-exports/' + DESIGN_ID + '-' + sessionId + '/bundle-[A-Za-z0-9._-]+\\.json$')
  check('AC3 host export returned a path inside the session export directory',
    expectedRelative.test(String(exportResult.relativePath)) && exportResult.relativePath.endsWith('/' + exportResult.fileName) && exportResult.bytes > 0 && /^[0-9a-f]{64}$/.test(String(exportResult.sha256)),
    exportResult.relativePath)

  const sessionRoots = [process.env.AUTOEDA_DSH_SESSION_CWD, path.join(os.homedir(), 'Documents', 'deepseek-harness', 'default-workspace')]
    .filter((item, index, all) => typeof item === 'string' && item.length > 0 && all.indexOf(item) === index)
  const relativeParts = String(exportResult.relativePath).split('/')
  let exportedPath = null
  for (const root of sessionRoots) {
    const resolvedRoot = path.resolve(root)
    const candidate = path.resolve(resolvedRoot, ...relativeParts)
    if (!candidate.startsWith(resolvedRoot + path.sep)) continue
    if (fs.existsSync(candidate)) { exportedPath = candidate; break }
  }
  check('AC3 host export file exists on disk inside the DSH session working directory', Boolean(exportedPath),
    exportedPath || ('not found under ' + sessionRoots.join(' | ')))
  if (!exportedPath) throw new Error('host export file not found for ' + exportResult.relativePath)
  exportedFilePath = exportedPath

  const exportedBytes = fs.readFileSync(exportedPath)
  const exportedText = exportedBytes.toString('utf8')
  const exportedBundle = verifyBundle(exportedText)
  check('AC3 host export file sha256/bytes match the response and its canonical bundle checksum verifies',
    sha256Hex(exportedBytes) === exportResult.sha256 && exportedBytes.length === exportResult.bytes && exportedBundle.ok && exportedBundle.bundle.checksum === exportResult.bundleChecksum,
    exportedBundle.ok ? exportedBytes.length + ' bytes · sha256=' + String(exportResult.sha256).slice(0, 16) + ' · checksum=' + exportedBundle.bundle.checksum.slice(0, 16) : 'bundle invalid: ' + exportedBundle.reason)
  check('AC3 host export bundle holds the restored design, snapshot #2, timeline and moved segment',
    exportedBundle.ok && exportedBundle.bundle.designId === DESIGN_ID && exportedBundle.bundle.sessionId === sessionId &&
    exportedBundle.bundle.document?.title === EDITED_TITLE && exportedBundle.bundle.document?.revision === EDITED_REVISION &&
    exportedBundle.bundle.segments?.[0]?.x1 === 95 && exportedBundle.bundle.segments?.[0]?.y1 === 130 &&
    exportedBundle.bundle.currentSnapshot?.seq === 2 && exportedBundle.bundle.timeline?.length === 2 && exportedBundle.bundle.timeline[1].note === STAGE_NOTE,
    JSON.stringify({ title: exportedBundle.bundle?.document?.title, revision: exportedBundle.bundle?.document?.revision, snapshot: exportedBundle.bundle?.currentSnapshot?.seq, timeline: exportedBundle.bundle?.timeline?.length }))
  const exportDirEntries = fs.readdirSync(path.dirname(exportedPath))
  check('AC3 host export used temp + verify + rename with no .tmp-* leftovers and wrote exactly one new file',
    exportDirEntries.length === 1 && exportDirEntries[0] === exportResult.fileName && exportDirEntries.every((name) => !name.startsWith('.tmp-')),
    JSON.stringify(exportDirEntries))
  state = await readState()
  check('AC3 host export result is shown in the workbench UI',
    state.ui.exportResult.includes('已写入 DSH 会话工作目录') && state.ui.exportResult.includes(exportResult.relativePath),
    state.ui.exportResult.slice(0, 140))

  // Clean up the export artifact so reruns do not accumulate files; only
  // non-recursive rmdir is used, so non-empty user directories are untouched.
  fs.rmSync(exportedPath, { force: true })
  exportedFilePath = ''
  for (const dir of [path.dirname(exportedPath), path.dirname(path.dirname(exportedPath))]) {
    try { fs.rmdirSync(dir) } catch { /* not empty or already gone */ }
  }
  check('AC3 export artifact cleaned up after verification', !fs.existsSync(exportedPath), 'removed ' + exportResult.fileName)
  // ---- AC4: a torn snapshot #2 must fall back to complete snapshot #1 -----
  const beforeCorrupt = await readOpfs()
  const beforeCorruptMap = new Map(beforeCorrupt.map((file) => [file.path, file.text]))
  check('AC4 snapshot #1 is still byte-identical (immutable) before the corruption test',
    beforeCorruptMap.get(basePrefix + 'snapshots/snapshot-000001.json') === snapshot1Text,
    'sha256=' + sha256Hex(snapshot1Text).slice(0, 16))

  const tornText = '{"schema":"autoeda.opfs/v1","schemaVersion":1,"kind":"snapshot","seq":2,"payload":'
  const tornWritten = await evaluate(corruptExpr(sessionId, 'snapshots/snapshot-000002.json', tornText))
  check('AC4 injected a torn write into snapshot-000002.json (current.json left pointing at #2)',
    tornWritten === tornText, 'torn bytes=' + tornWritten.length)

  exportRequests = 0
  await send('Page.reload', { ignoreCache: false })
  await openWorkbench('after torn snapshot reload')
  await waitFor(`(() => {
    const s = window.__autoeda
    if (!s || !s.geomResult) return null
    const p = s.persistence
    return p.recoveredFrom === 'fallback-snapshot' && p.currentSnapshot && p.currentSnapshot.seq === 1 ? true : null
  })()`, 30000, 'fallback to the previous complete snapshot')
  const fallback = await readState()
  check('AC4 reload detected the corrupt snapshot and fell back to the previous complete snapshot #1',
    fallback.persistence.recoveredFrom === 'fallback-snapshot' && fallback.persistence.currentSnapshot?.seq === 1 &&
    fallback.persistence.currentSnapshot?.file === 'snapshot-000001.json' && fallback.persistence.currentSnapshot?.checksum === seedSnap1.checksum &&
    fallback.persistence.snapshots?.length === 1 &&
    fallback.persistence.corrupted.some((item) => String(item).includes('snapshot-000002.json')) &&
    fallback.persistence.corrupted.some((item) => String(item).includes('current.json')),
    'recoveredFrom=' + fallback.persistence.recoveredFrom + ' current=#' + fallback.persistence.currentSnapshot?.seq + ' corrupted=' + JSON.stringify(fallback.persistence.corrupted))
  check('AC4 fallback restores the complete snapshot #1 design (baseline) instead of the torn snapshot #2',
    fallback.document?.title === BASELINE_TITLE && fallback.document?.revision === BASELINE_REVISION &&
    fallback.titleInput === BASELINE_TITLE && fallback.revisionInput === BASELINE_REVISION &&
    fallback.segments?.[0]?.x1 === 20 && fallback.segments?.[0]?.y1 === 30 && fallback.geomResult?.intersects === true,
    JSON.stringify({ title: fallback.document?.title, revision: fallback.document?.revision, segA: fallback.segments?.[0] }))
  check('AC4 fallback state and corruption warning are visible in the workbench UI',
    fallback.ui.hasCorruptedBanner && fallback.ui.corrupted.includes('snapshot-000002.json') &&
    fallback.ui.status.includes('OPFS 可用') && fallback.ui.status.includes('fallback-snapshot') &&
    fallback.ui.currentSnapshot.startsWith('#1 · snapshot-000001.json') &&
    fallback.ui.persistenceMessage.includes('已从 OPFS 恢复') && fallback.ui.persistenceMessage.includes('fallback-snapshot'),
    JSON.stringify({ status: fallback.ui.status, current: fallback.ui.currentSnapshot, corrupted: fallback.ui.corrupted.slice(0, 160) }))
  check('AC4 fallback reload issued zero host export requests', exportRequests === 0, 'export requests during fallback restore=' + exportRequests)

  const afterFallback = await readOpfs()
  const afterMap = new Map(afterFallback.map((file) => [file.path, file.text]))
  const untouched = [...beforeCorruptMap.keys()].filter((key) => key !== basePrefix + 'snapshots/snapshot-000002.json')
  check('AC4 fallback wrote nothing: snapshot #1 and every other record stay byte-identical, torn #2 stays as-is',
    afterMap.get(basePrefix + 'snapshots/snapshot-000001.json') === snapshot1Text &&
    afterMap.get(basePrefix + 'snapshots/snapshot-000002.json') === tornText &&
    untouched.every((key) => afterMap.get(key) === beforeCorruptMap.get(key)) &&
    afterFallback.length === beforeCorrupt.length && afterFallback.every((file) => !file.path.includes('.tmp-')),
    'unchanged=' + untouched.length + '/' + untouched.length + ' files=' + afterFallback.length)
  const validAfter = afterFallback.filter((file) => parseSealed(file.text).ok).length
  check('AC4 after fallback 5 valid sealed records remain, only the torn snapshot #2 is invalid',
    validAfter === 5 && afterFallback.length === 6 && parseSealed(afterMap.get(basePrefix + 'snapshots/snapshot-000002.json')).ok === false,
    'valid=' + validAfter + ' total=' + afterFallback.length + ' invalid=' + (afterFallback.length - validAfter))

  if (consoleErrors.length) console.log('console errors: ' + JSON.stringify(consoleErrors.slice(0, 8)))
  check('no console errors / uncaught exceptions in the headless browser', consoleErrors.length === 0, consoleErrors.length === 0 ? '0 errors' : consoleErrors.length + ' errors')
  const failed = checks.filter((item) => !item.pass).length
  console.log('opfs persistence smoke: ' + (failed === 0 ? 'PASS' : 'FAIL') + ' (' + (checks.length - failed) + '/' + checks.length + ' checks)')
  process.exitCode = failed === 0 ? 0 : 1
} catch (error) {
  console.log('smoke error: ' + (error?.message ?? error))
  if (consoleErrors.length) console.log('console errors: ' + JSON.stringify(consoleErrors.slice(0, 8)))
  const failed = checks.filter((item) => !item.pass).length
  console.log('opfs persistence smoke: FAIL (' + (checks.length - failed) + '/' + checks.length + ' checks before error)')
  process.exitCode = 1
} finally {
  try { ws?.close() } catch {}
  try { proc.kill() } catch {}
  try { fs.rmSync(profile, { recursive: true, force: true }) } catch {}
  if (tempDownloadDir) { try { fs.rmSync(tempDownloadDir, { recursive: true, force: true }) } catch {} }
  if (exportedFilePath) { try { fs.rmSync(exportedFilePath, { force: true }) } catch {} }
}

#!/usr/bin/env node
// Node smoke test for the autoeda_engine WASM artifact and its declarative metadata.
// Usage:
//   node autoeda-engine/build/smoke-node.mjs              # verify autoeda-engine/dist
//   node autoeda-engine/build/smoke-node.mjs --prebuilt   # verify DSH bundled prebuilt

import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const MODULE_ROOT = path.resolve(HERE, '..')
const REPO_ROOT = path.resolve(MODULE_ROOT, '..')
const prebuilt = process.argv.includes('--prebuilt')
const artifactDir = prebuilt
  ? path.join(REPO_ROOT, 'dsh-autoeda', 'prebuilt', 'autoeda-engine')
  : path.join(MODULE_ROOT, 'dist')

const META_PATH = path.join(artifactDir, 'versions.json')
if (!fs.existsSync(META_PATH)) {
  console.error(`missing ${META_PATH} — run: node autoeda-engine/build/build.mjs${prebuilt ? ' --publish' : ''}`)
  process.exit(2)
}

const meta = JSON.parse(fs.readFileSync(META_PATH, 'utf8'))
const checks = []
const approx = (actual, expected, tolerance = 0.05) =>
  typeof actual === 'number' && Math.abs(actual - expected) <= tolerance
function check(name, pass, detail) {
  checks.push(Boolean(pass))
  console.log(`  [${pass ? 'PASS' : 'FAIL'}] ${name}${detail ? ' — ' + detail : ''}`)
}

console.log('artifact : ' + artifactDir)
console.log('declared : engine=' + meta.engine + ' emscripten=' + meta.emscripten + ' kicad=' + meta.kicad)
check('Emscripten declaration is pinned to 7.0.5', meta.emscripten === '7.0.5', String(meta.emscripten))
check('KiCad declaration is pinned to 10.0.5', meta.kicad === '10.0.5', String(meta.kicad))
check('engine version is declared', typeof meta.engine === 'string' && /^\d+\.\d+\.\d+$/.test(meta.engine), String(meta.engine))
check('license declaration is GPL-3.0-or-later', meta.license === 'GPL-3.0-or-later', String(meta.license))
check('artifact name is autoeda_engine.wasm', meta.artifact === 'autoeda_engine.wasm', String(meta.artifact))
check('loader name is autoeda_engine.js', meta.loader === 'autoeda_engine.js', String(meta.loader))
check('ABI declaration matches', meta.api === 1, String(meta.api))

const loaderPath = path.join(artifactDir, meta.loader)
const wasmPath = path.join(artifactDir, meta.artifact)
const loaderOk = fs.existsSync(loaderPath)
const wasmOk = fs.existsSync(wasmPath)
check('loader is present', loaderOk, loaderPath)
check('WASM artifact is present', wasmOk, wasmPath)
if (!loaderOk || !wasmOk) process.exit(1)

const loader = fs.readFileSync(loaderPath, 'utf8')
const wasmBytes = fs.readFileSync(wasmPath)
check('loader exports createAutoedaEngine', loader.includes('createAutoedaEngine'))
check('WASM artifact is non-empty', wasmBytes.length > 1024, wasmBytes.length + ' bytes')
const boundaryPath = path.join(artifactDir, 'package.json')
let boundary = null
try { boundary = JSON.parse(fs.readFileSync(boundaryPath, 'utf8')) } catch {}
check('artifact directory marks the UMD loader as CommonJS', boundary?.type === 'commonjs', boundaryPath)
const embeddedVersion = wasmBytes.indexOf(Buffer.from(meta.emscripten, 'ascii')) >= 0
check('Emscripten version is not compiled into the WASM binary', !embeddedVersion, embeddedVersion ? 'found ' + meta.emscripten : 'absent')

const gplPath = path.join(artifactDir, 'LICENSE-GPL-3.0-or-later')
const noticesPath = path.join(artifactDir, 'THIRD_PARTY_LICENSES.md')
const emscriptenLicensePath = path.join(artifactDir, 'LICENSE-EMSCRIPTEN')
const gplText = fs.existsSync(gplPath) ? fs.readFileSync(gplPath, 'utf8') : ''
const noticesText = fs.existsSync(noticesPath) ? fs.readFileSync(noticesPath, 'utf8') : ''
const emscriptenLicenseText = fs.existsSync(emscriptenLicensePath) ? fs.readFileSync(emscriptenLicensePath, 'utf8') : ''
check('GPL-3.0-or-later license text is shipped', gplText.includes('GNU GENERAL PUBLIC LICENSE') && gplText.includes('Version 3'), gplPath)
check('KiCad third-party license notices are shipped', noticesText.includes('third-party') && noticesText.includes('GPLv3'), noticesPath)
check('Emscripten license text is shipped', emscriptenLicenseText.includes('MIT') && emscriptenLicenseText.includes('NCSA'), emscriptenLicensePath)

const require = createRequire(import.meta.url)
const createAutoedaEngine = require(loaderPath)
const Module = await createAutoedaEngine({ locateFile: (file) => path.join(artifactDir, file) })
const abi = Module.ccall('ae_engine_abi', 'number', [], [])
const probeText = Module.ccall('ae_engine_probe_json', 'string', [], [])
console.log('probe    : ' + probeText)
check('WASM reports ABI 1', abi === 1, String(abi))
let probe = null
try { probe = JSON.parse(probeText) } catch {}
check('WASM probe came from KiCad C++', probe?.ok === true && probe?.abi === 1 && probe?.core === 'kicad-cpp', String(probe?.core))
check('KiCad SEG distance check passes (25)', probe?.selftest?.expected === 25 && probe?.selftest?.actual === 25 && probe?.selftest?.pass === true, JSON.stringify(probe?.selftest))

function engineCommand(request) {
  const text = typeof request === 'string' ? request : JSON.stringify(request)
  return JSON.parse(Module.ccall('ae_command_json', 'string', ['string'], [text]))
}

const info = engineCommand({ id: 'smoke-info', cmd: 'engine.info' })
console.log('info     : ' + JSON.stringify(info))
check('engine.info returns the unified command envelope',
  info.id === 'smoke-info' && info.cmd === 'engine.info' && info.ok === true &&
  info.result?.abi === 1 && info.result?.core === 'kicad-cpp' &&
  info.result?.documentClass === 'KICAD_TITLE_BLOCK+PAGE_INFO', JSON.stringify(info))

const unknown = engineCommand({ id: 'smoke-error', cmd: 'no.such.command' })
console.log('error    : ' + JSON.stringify(unknown))
check('unknown command returns a matching error envelope',
  unknown.id === 'smoke-error' && unknown.cmd === 'no.such.command' && unknown.ok === false &&
  unknown.error?.code === 'unknown_command' && typeof unknown.error?.message === 'string' &&
  unknown.error.message.length > 0 && !('result' in unknown), JSON.stringify(unknown))

const malformed = engineCommand('{')
console.log('malformed: ' + JSON.stringify(malformed))
check('malformed JSON returns an invalid_json error envelope',
  malformed.id === null && malformed.ok === false && malformed.error?.code === 'invalid_json' &&
  typeof malformed.error?.message === 'string' && malformed.error.message.length > 0, JSON.stringify(malformed))

const created = engineCommand({ id: 'doc-create', cmd: 'document.create' })
console.log('created  : ' + JSON.stringify(created))
check('document.create instantiates real KiCad TITLE_BLOCK + PAGE_INFO',
  created.id === 'doc-create' && created.cmd === 'document.create' && created.ok === true &&
  created.result?.object === 'KICAD_TITLE_BLOCK' &&
  created.result?.page?.object === 'KICAD_PAGE_INFO' &&
  created.result?.page?.paper === 'A4' && created.result?.page?.portrait === false &&
  approx(created.result?.page?.widthMm, 297) && approx(created.result?.page?.heightMm, 210),
  JSON.stringify(created))

const changed = engineCommand({
  id: 'doc-set', cmd: 'document.set',
  title: '8051 最小系统', date: '2026-12-28', revision: 'A',
  company: 'AutoEDA x DSH', comments: ['generated in browser', 'KiCad TITLE_BLOCK / PAGE_INFO'],
  paper: 'A4', portrait: true,
})
console.log('changed  : ' + JSON.stringify(changed))
check('document.set writes title block attributes through KiCad objects',
  changed.id === 'doc-set' && changed.ok === true &&
  changed.result?.title === '8051 最小系统' && changed.result?.date === '2026-12-28' &&
  changed.result?.revision === 'A' && changed.result?.company === 'AutoEDA x DSH' &&
  JSON.stringify(changed.result?.comments) === JSON.stringify(['generated in browser', 'KiCad TITLE_BLOCK / PAGE_INFO']) &&
  changed.result?.page?.paper === 'A4' && changed.result?.page?.portrait === true &&
  approx(changed.result?.page?.widthMm, 210) && approx(changed.result?.page?.heightMm, 297),
  JSON.stringify(changed))

const got = engineCommand({ id: 'doc-get', cmd: 'document.get' })
console.log('got      : ' + JSON.stringify(got))
check('document.get reads back the same KiCad object state',
  got.id === 'doc-get' && got.cmd === 'document.get' && got.ok === true &&
  got.result?.object === 'KICAD_TITLE_BLOCK' && got.result?.title === '8051 最小系统' &&
  got.result?.page?.paper === 'A4' && got.result?.page?.portrait === true &&
  approx(got.result?.page?.widthMm, 210) && approx(got.result?.page?.heightMm, 297),
  JSON.stringify(got))

const commentsOnly = engineCommand({
  id: 'doc-comments-only', cmd: 'document.set', comments: ['comments only'],
})
console.log('comments : ' + JSON.stringify(commentsOnly))
check('comments-only document.set preserves other title block fields',
  commentsOnly.id === 'doc-comments-only' && commentsOnly.cmd === 'document.set' &&
  commentsOnly.ok === true && commentsOnly.result?.title === '8051 最小系统' &&
  commentsOnly.result?.date === '2026-12-28' && commentsOnly.result?.revision === 'A' &&
  commentsOnly.result?.company === 'AutoEDA x DSH' &&
  JSON.stringify(commentsOnly.result?.comments) === JSON.stringify(['comments only']) &&
  commentsOnly.result?.page?.paper === 'A4' && commentsOnly.result?.page?.portrait === true &&
  approx(commentsOnly.result?.page?.widthMm, 210) && approx(commentsOnly.result?.page?.heightMm, 297),
  JSON.stringify(commentsOnly))

const badPaper = engineCommand({ id: 'doc-bad-paper', cmd: 'document.set', paper: 'NO_SUCH_PAPER' })
console.log('badPaper : ' + JSON.stringify(badPaper))
check('invalid document field returns an invalid_field error envelope',
  badPaper.id === 'doc-bad-paper' && badPaper.cmd === 'document.set' && badPaper.ok === false &&
  badPaper.error?.code === 'invalid_field' && typeof badPaper.error?.message === 'string' &&
  badPaper.error.message.length > 0, JSON.stringify(badPaper))

const afterBad = engineCommand({ id: 'doc-after-bad', cmd: 'document.get' })
check('failed document.set is atomic and preserves prior state',
  afterBad.ok === true && afterBad.result?.title === '8051 最小系统' &&
  afterBad.result?.page?.paper === 'A4' && afterBad.result?.page?.portrait === true &&
  approx(afterBad.result?.page?.widthMm, 210) && approx(afterBad.result?.page?.heightMm, 297),
  JSON.stringify(afterBad))

const pass = checks.every(Boolean)
console.log('autoeda-engine smoke: ' + (pass ? 'PASS' : 'FAIL'))
process.exitCode = pass ? 0 : 1
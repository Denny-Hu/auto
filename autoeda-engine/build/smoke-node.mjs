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

const pass = checks.every(Boolean)
console.log('autoeda-engine smoke: ' + (pass ? 'PASS' : 'FAIL'))
process.exitCode = pass ? 0 : 1
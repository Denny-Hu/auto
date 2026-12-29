#!/usr/bin/env node
// Build entry point for autoeda_engine.wasm (GPL-3.0-or-later).
// Emscripten is a build-time tool only; its version is declared in versions.json
// and is intentionally never compiled into the WASM binary.

import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const MODULE_ROOT = path.resolve(HERE, '..')
const REPO_ROOT = path.resolve(MODULE_ROOT, '..')
const VERSIONS_PATH = path.join(MODULE_ROOT, 'versions.json')
const BUILD_DIR = path.join(HERE, 'out')
const DIST_DIR = path.join(MODULE_ROOT, 'dist')
const PREBUILT_DIR = path.join(REPO_ROOT, 'dsh-autoeda', 'prebuilt', 'autoeda-engine')

function fail(message, code = 1) {
  console.error('[autoeda-engine] ' + message)
  process.exit(code)
}

function parseArgs(argv) {
  const args = {
    emsdk: process.env.EMSDK || 'C:\\work\\emsdk',
    buildType: 'Release', checkOnly: false, clean: false, publish: false,
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--check-only') args.checkOnly = true
    else if (arg === '--clean') args.clean = true
    else if (arg === '--publish') args.publish = true
    else if (arg === '--emsdk' && argv[i + 1]) args.emsdk = argv[++i]
    else if (arg === '--build-type' && argv[i + 1]) args.buildType = argv[++i]
    else fail(`unknown or incomplete argument: ${arg}`, 2)
  }
  return args
}

function readDeclaredVersions() {
  let versions
  try {
    versions = JSON.parse(readFileSync(VERSIONS_PATH, 'utf8'))
  } catch (error) {
    fail(`cannot read ${VERSIONS_PATH}: ${error.message}`)
  }
  for (const key of ['engine', 'emscripten', 'kicad', 'artifact', 'loader', 'license']) {
    if (typeof versions[key] !== 'string' || !versions[key]) {
      fail(`versions.json is missing string field "${key}"`)
    }
  }
  if (versions.schemaVersion !== 1) fail(`versions.json schemaVersion must be 1, got ${versions.schemaVersion}`)
  if (versions.api !== 1) fail(`versions.json api must be 1, got ${versions.api}`)
  return versions
}

function readEmscriptenVersion(emsdk) {
  const file = path.join(emsdk, 'upstream', 'emscripten', 'emscripten-version.txt')
  if (!existsSync(file)) fail(`Emscripten version file not found: ${file}`)
  return readFileSync(file, 'utf8').trim().replace(/^"|"$/g, '')
}

function verifyPreflight(args, versions) {
  const emsdk = path.resolve(args.emsdk)
  const toolchain = path.join(emsdk, 'upstream', 'emscripten', 'cmake', 'Modules', 'Platform', 'Emscripten.cmake')
  const actualEmscripten = readEmscriptenVersion(emsdk)

  if (actualEmscripten !== versions.emscripten) {
    fail(`Emscripten version mismatch: declared ${versions.emscripten}, found ${actualEmscripten} in ${emsdk}`)
  }
  if (!existsSync(toolchain)) fail(`Emscripten CMake toolchain not found: ${toolchain}`)

  const kicadSource = path.join(REPO_ROOT, 'kicad-source')
  if (!existsSync(path.join(kicadSource, 'libs', 'sexpr', 'sexpr.cpp'))) {
    console.log('[autoeda-engine] kicad-source is missing; initializing the pinned submodule...')
    const init = spawnSync('git', ['submodule', 'update', '--init', 'kicad-source'], {
      cwd: REPO_ROOT, stdio: 'inherit',
    })
    if (init.status !== 0) fail(`could not initialize kicad-source (git exit ${init.status ?? 'unknown'})`)
  }
  const kicadVersionFile = path.join(kicadSource, 'cmake', 'KiCadVersion.cmake')
  if (!existsSync(kicadVersionFile)) fail(`KiCad version file not found: ${kicadVersionFile}`)
  const versionSource = readFileSync(kicadVersionFile, 'utf8')
  const versionMatch = versionSource.match(/set\(\s*KICAD_SEMANTIC_VERSION\s+"([^"]+)"\s*\)/)
  if (!versionMatch) fail(`could not read KICAD_SEMANTIC_VERSION from ${kicadVersionFile}`)
  const actualKicad = versionMatch[1]
  if (actualKicad !== versions.kicad) {
    fail(`KiCad source version mismatch: declared ${versions.kicad}, found ${actualKicad} in ${kicadSource}`)
  }
  return { emsdk, toolchain, kicadSource }
}

function runCommand(command, args, { cwd = REPO_ROOT } = {}) {
  console.log(`[autoeda-engine] ${command} ${args.join(' ')}`)
  const result = spawnSync(command, args, { cwd, stdio: 'inherit', windowsHide: true })
  if (result.error) fail(`could not run ${command}: ${result.error.message}`)
  if (result.status !== 0) fail(`${command} failed (exit ${result.status ?? 'unknown'})`)
}

function safeRemoveBuildDir() {
  const relative = path.relative(MODULE_ROOT, BUILD_DIR)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    fail(`refusing to remove build directory outside the module: ${BUILD_DIR}`)
  }
  if (existsSync(BUILD_DIR)) {
    console.log(`[autoeda-engine] removing ${BUILD_DIR}`)
    rmSync(BUILD_DIR, { recursive: true, force: true })
  }
}

function copyLegalFiles(destinationDir, { emsdk, kicadSource }) {
  const legalFiles = [
    [path.join(kicadSource, 'LICENSE.GPLv3'), 'LICENSE-GPL-3.0-or-later'],
    [path.join(kicadSource, 'LICENSE.README'), 'THIRD_PARTY_LICENSES.md'],
    [path.join(emsdk, 'upstream', 'emscripten', 'LICENSE'), 'LICENSE-EMSCRIPTEN'],
  ]
  for (const [source, destination] of legalFiles) {
    if (!existsSync(source)) fail(`required license file is missing: ${source}`)
    copyFileSync(source, path.join(destinationDir, destination))
  }
}

function verifyArtifacts(versions, preflight) {
  const loaderPath = path.join(DIST_DIR, versions.loader)
  const wasmPath = path.join(DIST_DIR, versions.artifact)
  for (const file of [loaderPath, wasmPath]) {
    if (!existsSync(file)) fail(`expected build output is missing: ${file}`)
  }
  const wasmBytes = readFileSync(wasmPath)
  if (wasmBytes.indexOf(Buffer.from(versions.emscripten, 'ascii')) >= 0) {
    fail(`declared Emscripten version ${versions.emscripten} was compiled into ${versions.artifact}`)
  }
  copyFileSync(VERSIONS_PATH, path.join(DIST_DIR, 'versions.json'))
  writeFileSync(path.join(DIST_DIR, 'package.json'), JSON.stringify({ type: 'commonjs' }, null, 2) + '\n', 'utf8')
  copyLegalFiles(DIST_DIR, preflight)
  console.log(`[autoeda-engine] dist: ${versions.loader} (${statSync(loaderPath).size} B), ${versions.artifact} (${wasmBytes.length} B), versions.json + licenses`)
}

function publishPrebuilt(versions) {
  mkdirSync(PREBUILT_DIR, { recursive: true })
  const published = [
    versions.loader,
    versions.artifact,
    'versions.json',
    'package.json',
    'LICENSE-GPL-3.0-or-later',
    'THIRD_PARTY_LICENSES.md',
    'LICENSE-EMSCRIPTEN',
  ]
  for (const file of published) {
    copyFileSync(path.join(DIST_DIR, file), path.join(PREBUILT_DIR, file))
  }
  console.log(`[autoeda-engine] published prebuilt artifacts and licenses to ${PREBUILT_DIR}`)
}

const args = parseArgs(process.argv.slice(2))
const versions = readDeclaredVersions()
const preflight = verifyPreflight(args, versions)

if (args.checkOnly) {
  console.log(`preflight: PASS — engine ${versions.engine}, Emscripten ${versions.emscripten}, KiCad ${versions.kicad}`)
  process.exit(0)
}

if (args.clean) safeRemoveBuildDir()

runCommand(process.execPath, [path.join(HERE, 'generate-gal-shaders.mjs')])

runCommand('cmake', [
  '-S', MODULE_ROOT,
  '-B', BUILD_DIR,
  '-G', 'Ninja',
  `-DCMAKE_BUILD_TYPE=${args.buildType}`,
  `-DCMAKE_TOOLCHAIN_FILE=${preflight.toolchain}`,
  `-DKICAD_SOURCE=${preflight.kicadSource}`,
])
runCommand('cmake', ['--build', BUILD_DIR])
mkdirSync(DIST_DIR, { recursive: true })
verifyArtifacts(versions, preflight)
if (args.publish) publishPrebuilt(versions)
console.log(`[autoeda-engine] build: PASS — ${versions.loader} + ${versions.artifact}`)
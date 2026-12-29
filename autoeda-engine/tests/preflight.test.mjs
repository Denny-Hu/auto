import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const MODULE_ROOT = path.resolve(HERE, '..')
const VERSIONS = JSON.parse(readFileSync(path.join(MODULE_ROOT, 'versions.json'), 'utf8'))
const BUILD_SCRIPT = path.join(MODULE_ROOT, 'build', 'build.mjs')

function makeEmsdk(version) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'autoeda-emsdk-'))
  const em = path.join(root, 'upstream', 'emscripten')
  mkdirSync(path.join(em, 'cmake', 'Modules', 'Platform'), { recursive: true })
  writeFileSync(path.join(em, 'emscripten-version.txt'), `"${version}"\n`, 'utf8')
  writeFileSync(path.join(em, 'cmake', 'Modules', 'Platform', 'Emscripten.cmake'), '# stub for preflight\n', 'utf8')
  return root
}

function runPreflight(args) {
  return spawnSync(process.execPath, [BUILD_SCRIPT, '--check-only', ...args], {
    cwd: path.resolve(MODULE_ROOT, '..'), encoding: 'utf8',
  })
}

test('version declaration pins the supported build inputs', () => {
  assert.equal(VERSIONS.schemaVersion, 1)
  assert.equal(VERSIONS.engine, '0.1.0')
  assert.equal(VERSIONS.emscripten, '7.0.5')
  assert.equal(VERSIONS.kicad, '10.0.9')
  assert.equal(VERSIONS.api, 1)
  assert.equal(VERSIONS.artifact, 'autoeda_engine.wasm')
  assert.equal(VERSIONS.loader, 'autoeda_engine.js')
  assert.equal(VERSIONS.license, 'GPL-3.0-or-later')
})

test('build preflight rejects an Emscripten SDK that differs from the declaration', (t) => {
  const emsdk = makeEmsdk('7.0.4')
  t.after(() => rmSync(emsdk, { recursive: true, force: true }))
  const result = runPreflight(['--emsdk', emsdk])
  assert.notEqual(result.status, 0)
  const output = `${result.stdout}\n${result.stderr}`
  assert.match(output, /Emscripten.*declared 7\.0\.5.*found 7\.0\.4|declared 7\.0\.5.*found 7\.0\.4|expected 7\.0\.5.*actual 7\.0\.4/i)
})

test('build preflight accepts an SDK that matches the declaration', (t) => {
  const emsdk = makeEmsdk('7.0.5')
  t.after(() => rmSync(emsdk, { recursive: true, force: true }))
  const result = runPreflight(['--emsdk', emsdk])
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /preflight: PASS/)
})
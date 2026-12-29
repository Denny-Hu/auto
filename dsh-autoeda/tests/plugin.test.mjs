// Tests for the @auto/dsh-autoeda DSH plugin. Run with: node --test tests/plugin.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, existsSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { createHash } from 'node:crypto'
import {
  apply, createTools, runSidecar, runSidecarEvents, AutoedaError, name, inject, wasmAssetFor,
  createEngineBridge, ENGINE_BRIDGE_ROUTE, engineUnavailable,
} from '../lib/index.js'
import { bundleChecksum, canonicalJson, createSessionExportHandler, EXPORT_DIR, EXPORT_ROUTE, EXPORT_SCHEMA, EXPORT_SCHEMA_VERSION, MAX_BODY_BYTES, resolveSessionCwd, validateExportRequest } from '../lib/session-export.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const EXAMPLE = JSON.parse(readFileSync(path.join(ROOT, 'examples', 'led_3v3.json'), 'utf8'))

// The JSON Schema subset DeepSeek Harness enforces for tool outputs/inputs.
const ALLOWED_SCHEMA_KEYWORDS = new Set([
  'type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const',
  'description', 'title', 'default', 'examples',
])
const ALLOWED_TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'])

function assertDshSchema(schema, where = 'schema') {
  assert.equal(typeof schema, 'object', `${where} must be an object`)
  assert.ok(schema !== null && !Array.isArray(schema), `${where} must be an object`)
  for (const key of Object.keys(schema)) {
    assert.ok(ALLOWED_SCHEMA_KEYWORDS.has(key), `${where} uses unsupported keyword "${key}"`)
  }
  if (schema.type !== undefined) assert.ok(ALLOWED_TYPES.has(schema.type), `${where}.type "${schema.type}" unsupported`)
  if (schema.properties !== undefined) {
    assert.equal(schema.type, 'object', `${where}.properties requires type object`)
    for (const [key, value] of Object.entries(schema.properties)) assertDshSchema(value, `${where}.properties.${key}`)
  }
  if (schema.required !== undefined) {
    assert.ok(Array.isArray(schema.required), `${where}.required must be an array`)
    for (const key of schema.required) assert.ok(key in (schema.properties ?? {}), `${where}.required lists unknown "${key}"`)
  }
  if (schema.additionalProperties !== undefined) assert.equal(typeof schema.additionalProperties, 'boolean')
  if (schema.items !== undefined) assertDshSchema(schema.items, `${where}.items`)
  if (schema.oneOf !== undefined) schema.oneOf.forEach((branch, i) => assertDshSchema(branch, `${where}.oneOf[${i}]`))
}

function makeCtx(cwd) {
  const registered = []
  const ctx = {
    tools: {
      register(definition) {
        registered.push(definition)
        return () => {
          const index = registered.indexOf(definition)
          if (index >= 0) registered.splice(index, 1)
        }
      },
    },
    workingDirectory: { async ensure() { return cwd } },
  }
  return { ctx, registered }
}

function agentExec(signal = new AbortController().signal) {
  return { agent: { id: 'test-agent' }, signal, arguments: {}, callId: 'call-1' }
}

test('plugin exports the Cordis identity and services', () => {
  assert.equal(name, 'autoeda-kicad')
  assert.deepEqual(inject, ['tools', 'workingDirectory'])
  assert.equal(typeof apply, 'function')
  assert.equal(typeof createTools, 'function')
  // Cordis invokes class-like callbacks (functions with a prototype) with `new` and discards
  // their return value; apply must stay a plain arrow function so its disposer is honoured.
  assert.equal(apply.prototype, undefined, 'apply must not look like a constructor to Cordis')
})

test('apply() registers the five KiCad tools with DSH-compatible definitions', () => {
  const { ctx, registered } = makeCtx(os.tmpdir())
  const dispose = apply(ctx)
  const names = registered.map(tool => tool.name).sort()
  assert.deepEqual(names, [
    'kicad_doctor', 'kicad_export_schematic', 'kicad_generate_schematic', 'kicad_search_symbols', 'kicad_validate_schematic',
  ])
  for (const tool of registered) {
    assert.equal(typeof tool.description, 'string')
    assert.ok(tool.description.length > 40, `${tool.name} needs a useful description`)
    assert.equal(tool.parameters.type, 'object', `${tool.name} parameters must be an object schema`)
    assert.equal(typeof tool.execute, 'function')
    assert.equal(typeof tool.output.render, 'function')
    assertDshSchema(tool.output.schema, `${tool.name}.output.schema`)
    assert.equal(tool.output.schema.type, 'object')
    assert.ok(Number.isFinite(tool.timeoutMs) && tool.timeoutMs > 0)
    assert.ok(!/\b(minLength|maxLength|pattern|format|minimum|maximum|minItems|maxItems)\b/.test(JSON.stringify(tool.parameters)),
      `${tool.name} parameters must stay inside the DSH JSON Schema subset`)
    // render() turns the canonical value into a text content block.
    const blocks = tool.output.render({}, { ok: true, value: 1 })
    assert.equal(blocks.length, 1)
    assert.equal(blocks[0].type, 'text')
    assert.match(blocks[0].text, /"ok": true/)
  }
  // The disposer returned by apply() unregisters everything.
  dispose()
  assert.equal(registered.length, 0)
})

test('runSidecar: doctor reports the local toolchain', async () => {
  const result = await runSidecar('doctor', {})
  assert.equal(typeof result.python.version, 'string')
  assert.equal(typeof result.kicad_cli.available, 'boolean')
  assert.ok(result.symbol_libraries.count > 0, 'expected installed KiCad symbol libraries')
})

test('runSidecar: a non-JSON request is reported as a structured autoeda error', async () => {
  await assert.rejects(runSidecar('not_an_action', {}), error => {
    assert.ok(error instanceof AutoedaError)
    assert.equal(error.kind, 'invalid_request')
    assert.match(error.message, /unknown action/)
    return true
  })
})

test('runSidecar: a pre-aborted signal rejects with AbortError without spawning', async () => {
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(runSidecar('doctor', {}, { signal: controller.signal }), error => {
    assert.equal(error.name, 'AbortError')
    return true
  })
})

test('runSidecarEvents: streams NDJSON stage events and resolves with the completed result', async t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'autoeda-progress-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const seen = []
  const result = await runSidecarEvents('generate_progressive', {
    workdir: tmp, design: EXAMPLE, output: 'out/led_progressive.kicad_sch',
    verify: false, stage_delay_ms: 0, refresh_kicad: false, open_kicad: false,
  }, { onEvent: event => seen.push(event) })

  assert.deepEqual(result.stages.map(stage => stage.name),
    ['design_loaded', 'symbols_placed', 'nets_connected', 'power_flags_added'])
  assert.deepEqual(result.stages.map(stage => stage.index), [1, 2, 3, 4])
  assert.ok(result.stages.every(stage => stage.total === 4))
  assert.equal(result.stages[0].counts.symbols, 0)
  assert.equal(result.stages[1].counts.symbols, 3)
  assert.equal(result.stages[1].counts.labels, 0)
  assert.equal(result.stages[2].counts.labels, 2)
  // 4 rail symbols (+3V3 x2, GND x2), 2 PWR_FLAGs and 2 rail symbols on the flags' own pins
  assert.equal(result.stages[3].counts.power_symbols, 8)
  assert.ok(result.stages.every(stage => stage.refresh.status === 'disabled' && stage.refresh.refreshed === false))
  assert.ok(seen.some(event => event.event === 'phase' && event.phase === 'generation_started'))
  assert.ok(seen.some(event => event.event === 'phase' && event.phase === 'verification_disabled'))
  assert.equal(result.stage_log.length, seen.length)
  assert.equal(result.stage_log.filter(event => event.event === 'stage').length, 4)
  assert.equal(result.refresh_summary.requested, false)
  assert.equal(result.refresh_summary.status_counts.disabled, 4)
  assert.equal(result.progress_log, 'out/led_progressive.progress.jsonl')
  assert.ok(existsSync(path.join(tmp, 'out', 'led_progressive.kicad_sch')))
  const logLines = readFileSync(path.join(tmp, 'out', 'led_progressive.progress.jsonl'), 'utf8')
    .trim().split('\n').map(line => JSON.parse(line))
  assert.equal(logLines.filter(line => line.event === 'stage').length, 4)
  assert.equal(logLines.at(-1).event, 'completed')
  assert.deepEqual(logLines.at(-1).result.stages.map(stage => stage.name),
    ['design_loaded', 'symbols_placed', 'nets_connected', 'power_flags_added'])
})

test('runSidecarEvents: sidecar errors reject with the structured AutoedaError', async t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'autoeda-progress-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const bad = structuredClone(EXAMPLE)
  bad.components = []
  await assert.rejects(runSidecarEvents('generate_progressive', {
    workdir: tmp, design: bad, output: 'out/bad.kicad_sch',
    verify: false, stage_delay_ms: 0, refresh_kicad: false, open_kicad: false,
  }), error => {
    assert.ok(error instanceof AutoedaError)
    assert.equal(error.kind, 'design_error')
    assert.match(error.message, /at least one component/)
    return true
  })
  const logFile = path.join(tmp, 'out', 'bad.progress.jsonl')
  assert.ok(existsSync(logFile))
  const lines = readFileSync(logFile, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.equal(lines.at(-1).event, 'error')
  assert.equal(lines.at(-1).error.type, 'design_error')
})

test('runSidecarEvents: a pre-aborted signal rejects with AbortError without spawning', async () => {
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(runSidecarEvents('generate_progressive', {}, { signal: controller.signal }), error => {
    assert.equal(error.name, 'AbortError')
    return true
  })
})

test('kicad_generate_schematic: progressive:true returns the stage timeline through the registered tool', async t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'autoeda-plugin-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const { ctx, registered } = makeCtx(tmp)
  apply(ctx)
  const generate = registered.find(tool => tool.name === 'kicad_generate_schematic')
  for (const key of ['progressive', 'stage_delay_ms', 'refresh_kicad', 'open_kicad']) {
    assert.ok(key in generate.parameters.properties, `kicad_generate_schematic should expose "${key}"`)
  }
  const result = await generate.execute({
    design: EXAMPLE, output: 'out/led_tool_progressive.kicad_sch', progressive: true,
    stage_delay_ms: 0, refresh_kicad: false, verify: false,
  }, agentExec())
  assert.equal(result.schematic, 'out/led_tool_progressive.kicad_sch')
  assert.equal(result.project, 'out/led_tool_progressive.kicad_pro')
  assert.equal(result.stages.length, 4)
  assert.equal(result.stage_log.filter(event => event.event === 'stage').length, 4)
  assert.equal(result.refresh_summary.requested, false)
  assert.equal(result.refresh_summary.final_status, 'disabled')
  assert.ok(existsSync(path.join(tmp, 'out', 'led_tool_progressive.kicad_sch')))
  assert.ok(existsSync(path.join(tmp, 'out', 'led_tool_progressive.progress.jsonl')))
  // classic mode still returns a flat single-write result without the stage timeline
  const classic = await generate.execute({ design: EXAMPLE, output: 'out/led_classic.kicad_sch', verify: false }, agentExec())
  assert.equal(classic.stages, undefined)
  assert.equal(classic.stage_log, undefined)
  assert.equal(classic.schematic, 'out/led_classic.kicad_sch')
})

test('end-to-end through the registered tools: search -> generate -> validate -> export', async t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'autoeda-plugin-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const { ctx, registered } = makeCtx(tmp)
  apply(ctx)
  const byName = Object.fromEntries(registered.map(tool => [tool.name, tool]))
  const exec = agentExec()

  const doctor = await byName.kicad_doctor.execute({}, exec)
  const kicadReady = doctor.kicad_cli.available === true

  const found = await byName.kicad_search_symbols.execute({ query: 'LED', library: 'Device', limit: 5 }, exec)
  assert.ok(found.results.some(hit => hit.lib_id === 'Device:LED'), 'Device:LED should be found in the installed libraries')

  const generated = await byName.kicad_generate_schematic.execute({ design: EXAMPLE, output: 'out/led.kicad_sch' }, exec)
  assert.equal(generated.schematic, 'out/led.kicad_sch')
  assert.equal(generated.project, 'out/led.kicad_pro')
  const schFile = path.join(tmp, 'out', 'led.kicad_sch')
  assert.ok(existsSync(schFile) && statSync(schFile).size > 1000)
  assert.ok(existsSync(path.join(tmp, 'out', 'led.kicad_pro')))
  assert.deepEqual(generated.power_flags.map(flag => flag.net).sort(), ['+3V3', 'GND'])
  assert.equal(generated.components.length, 3)
  if (!kicadReady) {
    t.diagnostic('kicad-cli not found: skipping ERC, validate and export assertions')
    return
  }
  assert.equal(generated.erc_passed, true, `ERC should pass: ${JSON.stringify(generated.erc)}`)
  assert.equal(generated.erc.counts.error, 0)
  assert.equal(generated.erc.counts.warning, 0)

  const validated = await byName.kicad_validate_schematic.execute({ schematic: 'out/led.kicad_sch' }, exec)
  assert.equal(validated.passed, true)
  const nets = Object.fromEntries(validated.netlist.nets.map(net => [net.name, net.nodes.slice().sort()]))
  assert.deepEqual(nets['+3V3'], ['J1.1', 'R1.1'])
  assert.deepEqual(nets['GND'], ['D1.1', 'J1.2'])
  assert.deepEqual(nets['/LED_A'], ['D1.2', 'R1.2'])

  const exported = await byName.kicad_export_schematic.execute(
    { schematic: 'out/led.kicad_sch', output_dir: 'out/exports', formats: ['svg', 'pdf', 'netlist_xml', 'bom'] }, exec)
  assert.ok(exported.files.svg.length >= 1)
  for (const rel of [exported.files.pdf, exported.files.netlist_xml.path, exported.files.bom.path, ...exported.files.svg]) {
    assert.ok(existsSync(path.join(tmp, rel)), `${rel} should exist`)
    assert.ok(statSync(path.join(tmp, rel)).size > 200, `${rel} should not be empty`)
  }
  assert.equal(exported.files.netlist_xml.nets, 3)
  assert.equal(exported.files.bom.rows, 3)
})

test('generate reports design errors and refuses to write outside the working directory', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'autoeda-plugin-'))
  try {
    const { ctx, registered } = makeCtx(tmp)
    apply(ctx)
    const generate = registered.find(tool => tool.name === 'kicad_generate_schematic')
    const exec = agentExec()
    await assert.rejects(generate.execute({ design: EXAMPLE, output: '../escape.kicad_sch' }, exec), error => {
      assert.ok(error instanceof AutoedaError)
      assert.equal(error.kind, 'invalid_request')
      assert.match(error.message, /outside the working directory/)
      return true
    })
    const bad = structuredClone(EXAMPLE)
    bad.components[1].lib_id = 'Device:NotARealPart'
    await assert.rejects(generate.execute({ design: bad, output: 'bad.kicad_sch', verify: false }, exec), error => {
      assert.ok(error instanceof AutoedaError)
      assert.equal(error.kind, 'design_error')
      assert.match(error.message, /NotARealPart/)
      return true
    })
    const badPin = structuredClone(EXAMPLE)
    badPin.nets[1].connections = ['R1:9', 'D1:2']
    await assert.rejects(generate.execute({ design: badPin, output: 'badpin.kicad_sch', verify: false }, exec), error => {
      assert.ok(error instanceof AutoedaError)
      assert.equal(error.kind, 'design_error')
      assert.match(error.message, /R1 has no pin/)
      return true
    })
    assert.equal(existsSync(path.join(tmp, 'bad.kicad_sch')), false)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('package manifest exposes the DSH Web React client bundle', () => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.exports['./client'], '../autoeda-web/lib/client.js')
  assert.equal(pkg.dsh.client.platform, 'web')
  assert.ok(pkg.files.includes('prebuilt'))
  assert.deepEqual(pkg.dsh.client.inject, [
    '@deepseek-ai/dsh-client-ui-layout',
    '@deepseek-ai/dsh-client-ui-sidebar',
  ])
  const client = readFileSync(path.join(ROOT, '..', 'autoeda-web', 'lib', 'client.js'), 'utf8')
  assert.match(client, /window\.__ModuleLoader__\.load/)
  assert.match(client, /id: '@auto\/dsh-autoeda'/)
  assert.match(client, /name: 'sidebar\.panellist'/)
  assert.match(client, /name: 'main', key: PANEL_ID/)
  assert.match(client, /var VERSIONS_URL = '\/autoeda-wasm\/versions\.json'/)
  assert.match(client, /declaration\.emscripten !== '7\.0\.5'/)
  assert.match(client, /declaration\.kicad !== '10\.0\.5'/)
  assert.match(client, /declaration\.engine !== '0\.1\.0'/)
  assert.match(client, /id: 'autoeda-declaration'/)
  assert.match(client, /engine\.command/)
  assert.match(client, /id: 'autoeda-document'/)
  const worker = readFileSync(path.join(ROOT, '..', 'autoeda-web', 'lib', 'worker.js'), 'utf8')
  assert.match(worker, /importScripts\('\.\/kicad_wasm\.js'\)/)
  assert.match(worker, /importScripts\('\.\/autoeda_engine\.js'\)/)
  assert.match(worker, /self\.createAutoedaEngine/)
  assert.match(worker, /ae_command_json/)
  assert.match(worker, /'engine\.command'/)
  assert.match(worker, /locateFile: \(file\) => new URL\('\.\/' \+ file/)
})

test('wasmAssetFor resolves only the fixed same-origin allowlist', () => {
  const wasmRoot = path.join(ROOT, 'prebuilt', 'kicad-wasm')
  assert.equal(
    wasmAssetFor('/autoeda-wasm/kicad_wasm.wasm').filePath,
    path.join(wasmRoot, 'dist', 'kicad_wasm.wasm'),
  )
  const js = wasmAssetFor('http://127.0.0.1/autoeda-wasm/kicad_wasm.js?v=1')
  assert.equal(js.contentType, 'text/javascript; charset=utf-8')
  assert.equal(
    wasmAssetFor('/autoeda-wasm/sample.kicad_sch').filePath,
    path.join(wasmRoot, 'samples', '8051_min_system.kicad_sch'),
  )
  assert.equal(
    wasmAssetFor('/autoeda-wasm/worker.js').filePath,
    path.join(ROOT, '..', 'autoeda-web', 'lib', 'worker.js'),
  )
  assert.equal(wasmAssetFor('/autoeda-wasm/nope'), undefined)
  assert.equal(wasmAssetFor('/autoeda-wasm/../package.json'), undefined)
  assert.equal(wasmAssetFor('/autoeda-wasm/%2e%2e/package.json'), undefined)
  assert.equal(wasmAssetFor('/autoeda-wasm/kicad_wasm.wasm%00'), undefined)
})

test('wasmAssetFor serves bundled autoeda_engine prebuilt assets separately from kicad-wasm', () => {
  const prebuilt = path.join(ROOT, 'prebuilt', 'autoeda-engine')
  const wasm = wasmAssetFor('/autoeda-wasm/autoeda_engine.wasm')
  assert.equal(wasm.filePath, path.join(prebuilt, 'autoeda_engine.wasm'))
  assert.equal(wasm.contentType, 'application/wasm')

  const loader = wasmAssetFor('http://127.0.0.1/autoeda-wasm/autoeda_engine.js?v=1')
  assert.equal(loader.filePath, path.join(prebuilt, 'autoeda_engine.js'))
  assert.equal(loader.contentType, 'text/javascript; charset=utf-8')

  const versions = wasmAssetFor('/autoeda-wasm/versions.json')
  assert.equal(versions.filePath, path.join(prebuilt, 'versions.json'))
  assert.equal(versions.contentType, 'application/json; charset=utf-8')
})

test('packaged plugin ships self-contained kicad-wasm prebuilt assets', () => {
  const prebuilt = path.join(ROOT, 'prebuilt', 'kicad-wasm')
  for (const relative of [
    path.join('dist', 'kicad_wasm.js'),
    path.join('dist', 'kicad_wasm.wasm'),
    path.join('samples', '8051_min_system.kicad_sch'),
    'LICENSE-GPL-3.0-or-later',
  ]) {
    assert.ok(existsSync(path.join(prebuilt, relative)), 'missing prebuilt file: ' + relative)
  }
  const wasm = wasmAssetFor('/autoeda-wasm/kicad_wasm.wasm')
  assert.equal(wasm.filePath, path.join(prebuilt, 'dist', 'kicad_wasm.wasm'))
  assert.equal(wasm.delivery, 'kicad')
  assert.equal(wasmAssetFor('/autoeda-wasm/kicad_wasm.js').filePath, path.join(prebuilt, 'dist', 'kicad_wasm.js'))
  assert.equal(wasmAssetFor('/autoeda-wasm/sample.kicad_sch').filePath, path.join(prebuilt, 'samples', '8051_min_system.kicad_sch'))
})

test('AUTOEDA_WASM_DIR overrides the bundled kicad-wasm root', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'autoeda-wasm-root-'))
  const previous = process.env.AUTOEDA_WASM_DIR
  process.env.AUTOEDA_WASM_DIR = dir
  t.after(() => {
    if (previous === undefined) delete process.env.AUTOEDA_WASM_DIR
    else process.env.AUTOEDA_WASM_DIR = previous
    rmSync(dir, { recursive: true, force: true })
  })
  assert.equal(
    wasmAssetFor('/autoeda-wasm/kicad_wasm.wasm').filePath,
    path.join(dir, 'dist', 'kicad_wasm.wasm'),
  )
})

test('wasm route serves engine metadata and gives an actionable 503 when prebuilt is missing', async (t) => {
  const engineRoot = mkdtempSync(path.join(os.tmpdir(), 'autoeda-engine-route-'))
  const previous = process.env.AUTOEDA_ENGINE_DIR
  process.env.AUTOEDA_ENGINE_DIR = engineRoot
  t.after(() => {
    if (previous === undefined) delete process.env.AUTOEDA_ENGINE_DIR
    else process.env.AUTOEDA_ENGINE_DIR = previous
    rmSync(engineRoot, { recursive: true, force: true })
  })
  const { ctx } = makeCtx(os.tmpdir())
  const routes = []
  ctx.inject = (deps, callback) => {
    callback({
      effect(factory) { factory() },
      webServer: { register(value) { routes.push(value); return () => {} } },
    })
  }
  const dispose = apply(ctx)
  const route = routes.find((item) => item.kind === 'prefix' && item.path === '/autoeda-wasm')
  assert.ok(route && typeof route.resource === 'function', 'wasm prefix route was not registered')

  const missing = await route.resource(new Request('http://127.0.0.1/autoeda-wasm/versions.json'))
  assert.equal(missing.status, 503)
  assert.match(await missing.text(), /node autoeda-engine\/build\/build\.mjs --clean --publish/)

  const versions = {
    schemaVersion: 1,
    engine: '0.1.0',
    api: 1,
    emscripten: '7.0.5',
    kicad: '10.0.5',
    artifact: 'autoeda_engine.wasm',
    loader: 'autoeda_engine.js',
    license: 'GPL-3.0-or-later',
  }
  writeFileSync(path.join(engineRoot, 'versions.json'), JSON.stringify(versions), 'utf8')
  const ok = await route.resource(new Request('http://127.0.0.1/autoeda-wasm/versions.json'))
  assert.equal(ok.status, 200)
  assert.equal(ok.headers.get('content-type'), 'application/json; charset=utf-8')
  assert.equal(ok.headers.get('cache-control'), 'no-store')
  assert.equal(ok.headers.get('x-content-type-options'), 'nosniff')
  assert.deepEqual(await ok.json(), versions)
  dispose()
})

test('apply() registers the anonymous wasm route when DSH Web injects webServer', async () => {
  const { ctx, registered } = makeCtx(os.tmpdir())
  const routes = []
  const effectLabels = []
  let injectedDeps
  ctx.inject = (deps, callback) => {
    injectedDeps = deps
    callback({
      effect(factory, label) {
        effectLabels.push(label)
        factory()
      },
      webServer: {
        register(value) {
          routes.push(value)
          return () => {}
        },
      },
    })
  }
  const dispose = apply(ctx)
  assert.deepEqual(injectedDeps, ['webServer'])
  assert.deepEqual(effectLabels, ['autoeda: wasm assets route', 'autoeda: session export route'])
  // DSH Remote bridge (issue #19): anonymous same-origin prefix route, registered before the
  // wasm resource route so that last-registered route stays the one manifest tests observe.
  assert.equal(routes.length, 3)
  const bridgeRoute = routes.find((item) => item.kind === 'prefix' && item.path === ENGINE_BRIDGE_ROUTE)
  assert.ok(bridgeRoute, 'remote bridge prefix route missing')
  assert.equal(bridgeRoute.auth, 'anonymous')
  assert.equal(typeof bridgeRoute.handler, 'function')
  assert.equal(bridgeRoute.resource, undefined)
  const route = routes.find((item) => item.kind === 'prefix' && item.path === '/autoeda-wasm')
  assert.ok(route, 'wasm prefix route missing')
  assert.equal(route.auth, 'anonymous')
  assert.equal(typeof route.resource, 'function')

  // Issue #18: the export route is an exact route so it wins over the prefix
  // asset route and hands the raw Node request to the host-side file writer.
  const exportRoute = routes.find((item) => item.path === EXPORT_ROUTE)
  assert.ok(exportRoute, 'session export route missing')
  assert.equal(exportRoute.kind, 'exact')
  assert.equal(exportRoute.path, '/autoeda-wasm/session-export')
  assert.equal(exportRoute.auth, 'anonymous')
  assert.equal(typeof exportRoute.handler, 'function')
  assert.equal(exportRoute.resource, undefined)

  const workerResponse = await route.resource(new Request('http://127.0.0.1/autoeda-wasm/worker.js'))
  assert.equal(workerResponse.status, 200)
  assert.equal(workerResponse.headers.get('content-type'), 'text/javascript; charset=utf-8')
  assert.match(await workerResponse.text(), /importScripts\('\.\/kicad_wasm\.js'\)/)

  const wasmResponse = await route.resource(new Request('http://127.0.0.1/autoeda-wasm/kicad_wasm.wasm'))
  assert.equal(wasmResponse.status, 200)
  assert.equal(wasmResponse.headers.get('content-type'), 'application/wasm')
  assert.equal(wasmResponse.headers.get('cache-control'), 'no-store')
  assert.equal(wasmResponse.headers.get('x-content-type-options'), 'nosniff')
  assert.ok((await wasmResponse.arrayBuffer()).byteLength > 100000)

  const missing = await route.resource(new Request('http://127.0.0.1/autoeda-wasm/nope'))
  assert.equal(missing.status, 404)

  dispose()
  assert.equal(registered.length, 0)
})

test('packed plugin ships kicad-wasm prebuilt and needs no checkout', async (t) => {
  const work = mkdtempSync(path.join(os.tmpdir(), 'autoeda-pack-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  const npmCli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
  const packed = JSON.parse(execFileSync(process.execPath, [
    npmCli, 'pack', '--json', '--pack-destination', work,
  ], { cwd: ROOT, encoding: 'utf8' }))
  const manifest = Object.values(packed)[0]
  assert.ok(manifest && manifest.filename, 'npm pack did not report a tarball')
  const extract = path.join(work, 'extract')
  mkdirSync(extract)
  execFileSync('tar', ['-xzf', path.join(work, manifest.filename), '-C', extract], { stdio: 'ignore' })
  const packageRoot = path.join(extract, 'package')
  assert.equal(existsSync(path.join(work, 'kicad-wasm')), false)

  const packedIndex = await import(pathToFileURL(path.join(packageRoot, 'lib', 'index.js')).href)
  const kicadWasm = packedIndex.wasmAssetFor('/autoeda-wasm/kicad_wasm.wasm')
  assert.equal(
    kicadWasm.filePath,
    path.join(packageRoot, 'prebuilt', 'kicad-wasm', 'dist', 'kicad_wasm.wasm'),
  )
  assert.ok(existsSync(kicadWasm.filePath))

  const routes = []
  const ctx = {
    tools: { register() { return () => {} } },
    workingDirectory: { async ensure() { return work } },
    inject(deps, callback) {
      callback({
        effect(factory) { factory() },
        webServer: { register(value) { routes.push(value); return () => {} } },
      })
    },
  }
  const dispose = packedIndex.apply(ctx)
  const route = routes.find((item) => item.kind === 'prefix' && item.path === '/autoeda-wasm')
  assert.equal(typeof route?.resource, 'function')
  const exportRoute = routes.find((item) => item.kind === 'exact' && item.path === '/autoeda-wasm/session-export')
  assert.equal(typeof exportRoute?.handler, 'function', 'packed plugin must ship the session export route')
  for (const [pathname, expectedType] of [
    ['/autoeda-wasm/kicad_wasm.js', 'text/javascript; charset=utf-8'],
    ['/autoeda-wasm/kicad_wasm.wasm', 'application/wasm'],
    ['/autoeda-wasm/sample.kicad_sch', 'text/plain; charset=utf-8'],
    ['/autoeda-wasm/autoeda_engine.js', 'text/javascript; charset=utf-8'],
    ['/autoeda-wasm/autoeda_engine.wasm', 'application/wasm'],
    ['/autoeda-wasm/versions.json', 'application/json; charset=utf-8'],
  ]) {
    const response = await route.resource(new Request('http://127.0.0.1' + pathname))
    assert.equal(response.status, 200, pathname)
    assert.equal(response.headers.get('content-type'), expectedType, pathname)
  }
  dispose()
})


// ---------------------------------------------------------------------------
// Issue #18: host-side OPFS export endpoint (dsh-autoeda/lib/session-export.js)
// ---------------------------------------------------------------------------

function makeExportBundle(overrides = {}) {
  const bundle = {
    schema: EXPORT_SCHEMA,
    schemaVersion: EXPORT_SCHEMA_VERSION,
    designId: '8051-min-system',
    sessionId: 'session-test-1',
    exportedAt: '2026-12-29T08:00:00.000Z',
    document: {
      title: 'OPFS 恢复验证',
      date: '2026-12-28',
      revision: 'B',
      company: 'AutoEDA x DSH',
      comments: ['generated in browser', 'KiCad TITLE_BLOCK / PAGE_INFO'],
      paper: 'A4',
      portrait: false,
    },
    segments: [
      { name: 'A', color: '#58d8ff', x1: 95, y1: 130, x2: 150, y2: 115 },
      { name: 'B', color: '#ffb45e', x1: 20, y1: 115, x2: 150, y2: 30 },
    ],
    currentSnapshot: { seq: 2, file: 'snapshot-000002.json', checksum: 'ab'.repeat(32), createdAt: '2026-12-29T07:59:00.000Z' },
    timeline: [
      { seq: 1, stageId: '01', stageName: 'SCH', note: 'initial baseline', snapshotSeq: 1, at: '2026-12-29T07:58:00.000Z' },
    ],
    ...overrides,
  }
  bundle.checksum = bundleChecksum(bundle)
  return bundle
}

function makeSessionExportCtx(rootDir, extra = {}) {
  const services = {
    sandboxPolicy: { resolve: () => ({ workspaceRoot: rootDir }) },
    sessions: { get: (id) => (id === 'session-test-1' ? { id, seq: 0 } : undefined) },
    workingDirectory: { host: () => undefined },
    ...extra,
  }
  return {
    ...services,
    get(name) { return services[name] },
  }
}

async function startExportServer(handler) {
  const server = http.createServer((req, res) => { handler(req, res) })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    server,
    url: 'http://127.0.0.1:' + port + EXPORT_ROUTE,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

function postExport(url, body, headers = {}) {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

test('session export writes a checksummed bundle under the session working directory and keeps earlier exports intact', async (t) => {
  const work = mkdtempSync(path.join(os.tmpdir(), 'autoeda-export-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  const handler = createSessionExportHandler(makeSessionExportCtx(work))
  const server = await startExportServer(handler)
  t.after(() => server.close())

  const bundle = makeExportBundle()
  const first = await postExport(server.url, { sessionId: bundle.sessionId, designId: bundle.designId, bundle })
  assert.equal(first.status, 200)
  assert.equal(first.headers.get('cache-control'), 'no-store')
  assert.equal(first.headers.get('content-type'), 'application/json; charset=utf-8')
  const firstText = await first.text()
  const firstJson = JSON.parse(firstText)
  assert.equal(firstJson.ok, true)
  assert.equal(firstJson.schema, EXPORT_SCHEMA)
  assert.equal(firstJson.designId, '8051-min-system')
  assert.equal(firstJson.sessionId, 'session-test-1')
  assert.equal(firstJson.bundleChecksum, bundle.checksum)
  assert.match(firstJson.relativePath, /^autoeda-opfs-exports\/8051-min-system-session-test-1\/bundle-[0-9TZ-]+-[0-9a-f]{12}\.json$/)
  // The response never leaks an absolute host path.
  assert.equal(firstText.includes(work), false)
  assert.equal(JSON.stringify(firstJson).includes('\\\\'), false)
  assert.equal(/[A-Za-z]:[\\/]/.test(firstJson.relativePath), false)

  const diskPath = path.join(work, ...firstJson.relativePath.split('/'))
  assert.ok(existsSync(diskPath), 'export file missing on disk')
  const diskBytes = readFileSync(diskPath)
  assert.equal(diskBytes.length, firstJson.bytes)
  assert.equal(createHash('sha256').update(diskBytes).digest('hex'), firstJson.sha256)
  const written = JSON.parse(diskBytes.toString('utf8'))
  assert.equal(written.checksum, bundle.checksum)
  assert.equal(bundleChecksum(written), bundle.checksum)
  assert.equal(written.document.title, 'OPFS 恢复验证')
  assert.deepEqual(written.segments, bundle.segments)
  assert.deepEqual(written.timeline, bundle.timeline)
  assert.equal(written.currentSnapshot.seq, 2)
  assert.equal(existsSync(path.join(work, EXPORT_DIR, '8051-min-system-session-test-1', firstJson.fileName)), true)

  // A second export gets a fresh name and leaves the first file byte-identical.
  const second = await postExport(server.url, { sessionId: bundle.sessionId, designId: bundle.designId, bundle: makeExportBundle({ exportedAt: '2026-12-29T08:01:00.000Z' }) })
  assert.equal(second.status, 200)
  const secondJson = await second.json()
  assert.notEqual(secondJson.relativePath, firstJson.relativePath)
  assert.deepEqual(readFileSync(diskPath), diskBytes)
  assert.ok(existsSync(path.join(work, ...secondJson.relativePath.split('/'))))
  const leftovers = []
  for (const name of readdirSync(path.join(work, EXPORT_DIR, '8051-min-system-session-test-1'))) {
    if (name.startsWith('.tmp-') || name.endsWith('.part')) leftovers.push(name)
  }
  assert.deepEqual(leftovers, [], 'temporary export files must be renamed or cleaned up')
})

test('session export rejects malformed, oversized, cross-origin and tampered requests without writing', async (t) => {
  const work = mkdtempSync(path.join(os.tmpdir(), 'autoeda-export-reject-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  const handler = createSessionExportHandler(makeSessionExportCtx(work))
  const server = await startExportServer(handler)
  t.after(() => server.close())
  const bundle = makeExportBundle()

  const get = await fetch(server.url, { method: 'GET' })
  assert.equal(get.status, 405)
  assert.equal(get.headers.get('allow'), 'POST')
  assert.equal((await get.json()).error.code, 'export/method-not-allowed')

  const wrongType = await fetch(server.url, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' })
  assert.equal(wrongType.status, 415)
  assert.equal((await wrongType.json()).error.code, 'export/unsupported-media-type')

  const badJson = await postExport(server.url, '{not json')
  assert.equal(badJson.status, 400)
  assert.equal((await badJson.json()).error.code, 'export/invalid-json')

  const traversal = await postExport(server.url, { sessionId: '../escape', designId: bundle.designId, bundle: { ...bundle, sessionId: '../escape', checksum: undefined } })
  assert.equal(traversal.status, 400)
  assert.equal((await traversal.json()).error.code, 'export/bad-session-id')

  const designTraversal = await postExport(server.url, { sessionId: bundle.sessionId, designId: '..', bundle })
  assert.equal(designTraversal.status, 400)
  assert.equal((await designTraversal.json()).error.code, 'export/bad-design-id')

  const tampered = makeExportBundle()
  tampered.document.title = 'tampered after checksum'
  const tamperedResponse = await postExport(server.url, { sessionId: tampered.sessionId, designId: tampered.designId, bundle: tampered })
  assert.equal(tamperedResponse.status, 400)
  assert.equal((await tamperedResponse.json()).error.code, 'export/checksum-mismatch')

  const mismatched = await postExport(server.url, { sessionId: 'session-other', designId: bundle.designId, bundle })
  assert.equal(mismatched.status, 400)
  assert.equal((await mismatched.json()).error.code, 'export/bad-bundle')

  const wrongSchema = await postExport(server.url, { sessionId: bundle.sessionId, designId: bundle.designId, bundle: makeExportBundle({ schema: 'autoeda.export/v0', schemaVersion: 0 }) })
  assert.equal(wrongSchema.status, 400)
  assert.equal((await wrongSchema.json()).error.code, 'export/bad-schema')

  const foreign = await postExport(server.url, { sessionId: bundle.sessionId, designId: bundle.designId, bundle }, { origin: 'http://evil.example' })
  assert.equal(foreign.status, 403)
  assert.equal((await foreign.json()).error.code, 'export/cross-origin')

  const oversized = 'x'.repeat(MAX_BODY_BYTES + 1)
  const tooLarge = await postExport(server.url, JSON.stringify({ sessionId: bundle.sessionId, designId: bundle.designId, bundle, pad: oversized }))
  assert.equal(tooLarge.status, 413)
  assert.equal((await tooLarge.json()).error.code, 'export/too-large')

  assert.equal(existsSync(path.join(work, EXPORT_DIR)), false, 'rejected requests must not create export files')

  const checked = validateExportRequest({ sessionId: bundle.sessionId, designId: bundle.designId, bundle })
  assert.equal(checked.ok, true)
  assert.equal(checked.sha256, createHash('sha256').update(checked.bytes).digest('hex'))
  assert.equal(canonicalJson({ b: 1, a: [2, { d: 4, c: 3 }] }), '{"a":[2,{"c":3,"d":4}],"b":1}')
})

test('session export refuses unknown sessions and non-local exec-host sessions', async (t) => {
  const work = mkdtempSync(path.join(os.tmpdir(), 'autoeda-export-host-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  const bundle = makeExportBundle()

  const unknownHandler = createSessionExportHandler(makeSessionExportCtx(work, { sessions: { get: () => undefined } }))
  const unknownServer = await startExportServer(unknownHandler)
  t.after(() => unknownServer.close())
  const unknown = await postExport(unknownServer.url, { sessionId: bundle.sessionId, designId: bundle.designId, bundle })
  assert.equal(unknown.status, 404)
  assert.equal((await unknown.json()).error.code, 'export/unknown-session')

  const remoteCtx = makeSessionExportCtx(work, {
    workingDirectory: { host: () => ({ id: 'ssh-remote-1', cwd: '/home/remote/project' }) },
  })
  assert.deepEqual(await resolveSessionCwd(remoteCtx, 'session-test-1'), {
    ok: false, status: 403, code: 'export/remote-session',
    message: 'Only local DSH session working directories can receive exports',
  })
  const remoteServer = await startExportServer(createSessionExportHandler(remoteCtx))
  t.after(() => remoteServer.close())
  const remote = await postExport(remoteServer.url, { sessionId: bundle.sessionId, designId: bundle.designId, bundle })
  assert.equal(remote.status, 403)
  assert.equal((await remote.json()).error.code, 'export/remote-session')
  assert.equal(existsSync(path.join(work, EXPORT_DIR)), false)

  // A stored (non-live) session resolves from the persistence header cwd.
  const storedCtx = {
    sandboxPolicy: { resolve: () => ({ workspaceRoot: work }) },
    sessions: { get: () => undefined },
    sessionPersistence: { stat: async (id) => (id === 'session-test-1' ? { header: { cwd: work }, eventCount: 0 } : undefined) },
    get(name) { return this[name] },
  }
  assert.deepEqual(await resolveSessionCwd(storedCtx, 'session-test-1'), { ok: true, rootDir: work })
  assert.equal((await resolveSessionCwd(storedCtx, 'session-missing')).status, 404)
})

test('session export handler never spawns a local process', () => {
  // Strip comments so the module's own "does not spawn" prose is not matched.
  const source = readFileSync(path.join(ROOT, 'lib', 'session-export.js'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
  assert.equal(/child_process|node:child_process|spawn\(|execFile|execSync|fork\(/.test(source), false)
  const index = readFileSync(path.join(ROOT, 'lib', 'index.js'), 'utf8')
  assert.match(index, /kind: 'exact',\s*path: EXPORT_ROUTE,\s*auth: 'anonymous',\s*handler: createSessionExportHandler\(webCtx\)/)
})

// ---- DSH Remote bridge (issue #19): Host agent tools -> the single browser Worker engine --------

/** Real HTTP server around createEngineBridge().handle, standing in for DSH Web's webServer route. */
async function startBridgeServer(bridge) {
  const server = http.createServer((req, res) => { bridge.handle(req, res) })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address()
  const root = 'http://127.0.0.1:' + port + ENGINE_BRIDGE_ROUTE
  const close = () => new Promise(resolve => server.close(resolve))
  return { server, root, close }
}

async function waitFor(predicate, { timeoutMs = 3000, intervalMs = 20 } = {}) {
  const deadline = Date.now() + timeoutMs
  let last
  while (Date.now() < deadline) {
    last = await predicate()
    if (last) return last
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }
  throw new Error('waitFor timed out; last=' + JSON.stringify(last))
}

async function jsonRequest(url, { method = 'GET', body, headers } = {}) {
  const response = await fetch(url, {
    method,
    headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: response.status, body: await response.json() }
}

test('Remote bridge: without an open workbench page every tool answers engine_unavailable and never spawns the sidecar', async () => {
  const bridge = createEngineBridge({
    tools: { execute: async () => { throw new Error('the bridge must not start a second engine') } },
    e2eToken: '',
  })
  let ensured = 0
  const ctx = {
    tools: { register() { return () => {} } },
    workingDirectory: { async ensure() { ensured++; return os.tmpdir() } },
  }
  const tools = new Map(createTools(ctx, { current: bridge }).map(tool => [tool.name, tool]))

  for (const toolName of ['kicad_doctor', 'kicad_validate_schematic']) {
    const value = await tools.get(toolName).execute({}, agentExec())
    assert.equal(value.ok, false, toolName)
    assert.equal(value.source, 'autoeda-bridge', toolName)
    assert.equal(value.error.code, 'engine_unavailable', toolName)
    assert.match(value.error.message, /EDA 工作台/, toolName)
  }
  const generated = await tools.get('kicad_generate_schematic').execute({ design: { title: 'No Page' } }, agentExec())
  assert.equal(generated.ok, false)
  assert.equal(generated.error.code, 'engine_unavailable')

  for (const [toolName, args] of [
    ['kicad_search_symbols', { query: 'led' }],
    ['kicad_export_schematic', { schematic: 'x.kicad_sch' }],
  ]) {
    const value = await tools.get(toolName).execute(args, agentExec())
    assert.equal(value.ok, false, toolName)
    assert.equal(value.source, 'autoeda-bridge', toolName)
    assert.equal(value.error.code, 'browser_unsupported', toolName)
    assert.match(value.error.message, /never starts local python or kicad-cli/, toolName)
  }

  assert.equal(ensured, 0, 'the browser path must not resolve a working directory or spawn python/kicad-cli')
  assert.deepEqual(await bridge.execute({ id: 'x', cmd: 'engine.status' }), engineUnavailable())
  assert.deepEqual(engineUnavailable(), {
    ok: false,
    source: 'autoeda-bridge',
    error: { code: 'engine_unavailable', message: engineUnavailable().error.message },
  })
  bridge.dispose()
  assert.equal((await bridge.execute({ id: 'y', cmd: 'engine.status' })).error.code, 'engine_unavailable')
})

test('Remote bridge: one HTTP long-poll client receives the tool command and returns a structured engine snapshot', async (t) => {
  const bridge = createEngineBridge({ e2eToken: '', pollTimeoutMs: 2000, executeTimeoutMs: 3000 })
  const { root, close } = await startBridgeServer(bridge)
  t.after(async () => { bridge.dispose(); await close() })

  // Nobody is polling yet: the call is answered immediately, never queued for a page that may not exist.
  assert.deepEqual(await bridge.execute({ id: 'early', cmd: 'engine.status' }, { timeoutMs: 1000 }), engineUnavailable())

  const polled = fetch(root + '/poll?clientId=page-A').then(response => response.json())
  await waitFor(async () => (await jsonRequest(root + '/status')).body.connectedClients === 1)
  const status = (await jsonRequest(root + '/status')).body
  assert.equal(status.ok, true)
  assert.equal(status.route, ENGINE_BRIDGE_ROUTE)

  const call = bridge.execute({ id: 'doctor-1', cmd: 'engine.status' }, { timeoutMs: 3000 })
  const poll = await polled
  assert.equal(poll.ok, true)
  assert.equal(poll.command.request.cmd, 'engine.status')
  assert.equal(poll.command.request.id, 'doctor-1')
  assert.match(poll.command.requestId, /^bridge-\d+$/)

  const snapshot = {
    stage: 'schematic',
    snapshotRef: 'snapshot-2',
    ercDrc: {
      erc: { available: false, status: 'not_implemented', errors: null, warnings: null },
      drc: { available: false, status: 'not_implemented', errors: null, warnings: null },
    },
    activeObject: { object: 'KICAD_TITLE_BLOCK', snapshotRef: 'snapshot-2', title: '8051', revision: 'A' },
    nextActions: ['document.get', 'document.set'],
  }
  const envelope = { id: 'doctor-1', cmd: 'engine.status', ok: true, result: snapshot }

  // A different page cannot settle another page's call.
  const wrong = await jsonRequest(root + '/result', {
    method: 'POST',
    body: { clientId: 'page-B', requestId: poll.command.requestId, envelope, status: snapshot },
  })
  assert.deepEqual(wrong.body, { ok: true, delivered: false, reason: 'client_mismatch' })

  const right = await jsonRequest(root + '/result', {
    method: 'POST',
    body: { clientId: 'page-A', requestId: poll.command.requestId, envelope, status: snapshot },
  })
  assert.deepEqual(right.body, { ok: true, delivered: true })

  assert.deepEqual(await call, {
    ok: true,
    source: 'autoeda-bridge',
    id: 'doctor-1',
    cmd: 'engine.status',
    stage: 'schematic',
    snapshotRef: 'snapshot-2',
    ercDrc: snapshot.ercDrc,
    activeObject: snapshot.activeObject,
    nextActions: ['document.get', 'document.set'],
    result: snapshot,
  })

  // A failure envelope from the engine is forwarded as a structured failure, not thrown.
  const secondPoll = fetch(root + '/poll?clientId=page-A').then(response => response.json())
  await waitFor(async () => (await jsonRequest(root + '/status')).body.connectedClients === 1)
  const failing = bridge.execute({ id: 'set-1', cmd: 'document.set', title: 'x' }, { timeoutMs: 3000 })
  const second = await secondPoll
  assert.equal(second.command.request.cmd, 'document.set')
  const failureEnvelope = { id: 'set-1', cmd: 'document.set', ok: false, error: { code: 'document_not_created', message: 'no document' } }
  await jsonRequest(root + '/result', {
    method: 'POST',
    body: { clientId: 'page-A', requestId: second.command.requestId, envelope: failureEnvelope, status: null },
  })
  assert.deepEqual(await failing, {
    ok: false,
    source: 'autoeda-bridge',
    id: 'set-1',
    cmd: 'document.set',
    error: { code: 'document_not_created', message: 'no document' },
  })
})

test('Remote bridge: closing the workbench page settles calls as engine_unavailable instead of waiting or starting another engine', async (t) => {
  const bridge = createEngineBridge({ e2eToken: '', pollTimeoutMs: 5000, executeTimeoutMs: 10_000 })
  const { root, close } = await startBridgeServer(bridge)
  t.after(async () => { bridge.dispose(); await close() })

  // 1. the page goes away (pagehide/unregister) while a call is in flight for it
  const polled = fetch(root + '/poll?clientId=page-C').then(response => response.json())
  await waitFor(async () => (await jsonRequest(root + '/status')).body.connectedClients === 1)
  const call = bridge.execute({ id: 'queued-1', cmd: 'document.get' }, { timeoutMs: 10_000 })
  const poll = await polled
  assert.equal(poll.command.request.id, 'queued-1')
  const unregister = await jsonRequest(root + '/unregister', { method: 'POST', body: { clientId: 'page-C' } })
  assert.deepEqual(unregister.body, { ok: true })
  const settled = await call
  assert.equal(settled.ok, false)
  assert.equal(settled.source, 'autoeda-bridge')
  assert.equal(settled.error.code, 'engine_unavailable')
  assert.match(settled.error.message, /页面已关闭/)
  const afterClose = await bridge.execute({ id: 'after-close', cmd: 'engine.status' }, { timeoutMs: 10_000 })
  assert.equal(afterClose.error.code, 'engine_unavailable')
  assert.equal((await jsonRequest(root + '/status')).body.connectedClients, 0)

  // 2. a long-poll socket that drops is treated as a closed tab too
  const controller = new AbortController()
  const dropped = fetch(root + '/poll?clientId=page-D', { signal: controller.signal }).catch(() => null)
  await waitFor(async () => (await jsonRequest(root + '/status')).body.connectedClients === 1)
  controller.abort()
  await dropped
  await waitFor(async () => (await jsonRequest(root + '/status')).body.connectedClients === 0)
  const gone = await bridge.execute({ id: 'after-drop', cmd: 'engine.status' }, { timeoutMs: 10_000 })
  assert.equal(gone.error.code, 'engine_unavailable')
})

test('Remote bridge: /e2e/tool is disabled without AUTOEDA_E2E_TOKEN and drives ctx.tools.execute only with it', async (t) => {
  const calls = []
  const tools = {
    async execute(batch) {
      calls.push(batch)
      return { results: [{ type: 'tool-result', toolCallId: batch.calls[0].id, value: { echoed: batch.calls[0].name } }] }
    },
  }
  const locked = createEngineBridge({ tools, e2eToken: '' })
  const { root: lockedRoot, close: closeLocked } = await startBridgeServer(locked)
  t.after(async () => { locked.dispose(); await closeLocked() })
  const disabled = await jsonRequest(lockedRoot + '/e2e/tool', { method: 'POST', body: { name: 'kicad_doctor' } })
  assert.equal(disabled.status, 404)
  assert.equal(disabled.body.error.code, 'not_found')
  assert.equal(calls.length, 0)

  const bridge = createEngineBridge({ tools, e2eToken: 'test-e2e-token' })
  const { root, close } = await startBridgeServer(bridge)
  t.after(async () => { bridge.dispose(); await close() })

  const missing = await jsonRequest(root + '/e2e/tool', { method: 'POST', body: { name: 'kicad_doctor' } })
  assert.equal(missing.status, 403)
  const wrong = await jsonRequest(root + '/e2e/tool', {
    method: 'POST', body: { name: 'kicad_doctor' }, headers: { 'x-autoeda-e2e-token': 'nope' },
  })
  assert.equal(wrong.status, 403)
  assert.equal(calls.length, 0)

  const ok = await jsonRequest(root + '/e2e/tool', {
    method: 'POST',
    body: { name: 'kicad_doctor', arguments: { verbose: true } },
    headers: { 'x-autoeda-e2e-token': 'test-e2e-token' },
  })
  assert.equal(ok.status, 200)
  assert.equal(ok.body.ok, true)
  assert.equal(ok.body.outcome.results[0].value.echoed, 'kicad_doctor')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].calls[0].type, 'tool-call')
  assert.equal(calls[0].calls[0].name, 'kicad_doctor')
  assert.deepEqual(JSON.parse(calls[0].calls[0].arguments), { verbose: true })
})

test('Remote bridge: browser-mode tools map onto autoeda_engine commands and report what the WASM engine cannot do', async () => {
  const requests = []
  let nextOutcome = null
  const fakeBridge = {
    async execute(request, options) {
      requests.push({ request, options })
      return typeof nextOutcome === 'function' ? nextOutcome(request) : nextOutcome
    },
  }
  const ctx = {
    tools: { register() { return () => {} } },
    workingDirectory: { async ensure() { throw new Error('the browser bridge path must not touch the working directory') } },
  }
  const tools = new Map(createTools(ctx, { current: fakeBridge }).map(tool => [tool.name, tool]))

  nextOutcome = {
    ok: true,
    source: 'autoeda-bridge',
    cmd: 'engine.status',
    stage: 'schematic',
    snapshotRef: 'snapshot-2',
    ercDrc: { erc: { available: false, status: 'not_implemented' }, drc: { available: false, status: 'not_implemented' } },
    activeObject: { object: 'KICAD_TITLE_BLOCK', snapshotRef: 'snapshot-2' },
    nextActions: ['document.get', 'document.set'],
  }

  const doctor = await tools.get('kicad_doctor').execute({}, agentExec())
  assert.equal(doctor.ok, true)
  assert.equal(requests.at(-1).request.cmd, 'engine.status')
  assert.equal(typeof requests.at(-1).options.timeoutMs, 'number')

  const validated = await tools.get('kicad_validate_schematic').execute({}, agentExec())
  assert.equal(validated.tool, 'kicad_validate_schematic')
  assert.equal(validated.erc.status, 'not_implemented')
  assert.equal(validated.drc.status, 'not_implemented')
  assert.equal(requests.at(-1).request.cmd, 'engine.status')

  // design.rev maps to TITLE_BLOCK.revision; a cold engine retries document.set after document.create.
  const before = requests.length
  let sets = 0
  nextOutcome = request => {
    if (request.cmd === 'document.create') {
      return { ok: true, source: 'autoeda-bridge', cmd: 'document.create', snapshotRef: 'snapshot-1', result: { object: 'KICAD_TITLE_BLOCK', snapshotRef: 'snapshot-1' } }
    }
    if (request.cmd === 'document.set') {
      sets++
      if (sets === 1) return { ok: false, source: 'autoeda-bridge', cmd: 'document.set', error: { code: 'document_not_created', message: 'no document' } }
      return { ok: true, source: 'autoeda-bridge', cmd: 'document.set', snapshotRef: 'snapshot-2', result: { object: 'KICAD_TITLE_BLOCK', snapshotRef: 'snapshot-2' } }
    }
    return { ok: false, source: 'autoeda-bridge', error: { code: 'unexpected_command', message: request.cmd } }
  }
  const generated = await tools.get('kicad_generate_schematic').execute({
    design: {
      title: 'Agent Title', rev: 'B', company: 'Agent Co', date: '2026-12-29', paper: 'A4',
      comments: ['agent edit'], components: [{ ref: 'R1' }], nets: [{ name: 'VCC' }],
    },
  }, agentExec())
  const sent = requests.slice(before).map(item => item.request)
  assert.deepEqual(sent.map(request => request.cmd), ['document.set', 'document.create', 'document.set'])
  assert.equal(sent[0].title, 'Agent Title')
  assert.equal(sent[0].revision, 'B')
  assert.equal(sent[0].company, 'Agent Co')
  assert.equal(sent[0].date, '2026-12-29')
  assert.equal(sent[0].paper, 'A4')
  assert.deepEqual(sent[0].comments, ['agent edit'])
  assert.equal(sent[2].revision, 'B')
  assert.equal(generated.ok, true)
  assert.equal(generated.tool, 'kicad_generate_schematic')
  assert.equal(generated.snapshotRef, 'snapshot-2')
  assert.deepEqual(generated.applied, ['title', 'revision', 'company', 'date', 'paper', 'comments'])
  assert.deepEqual(generated.unsupported, ['components', 'nets'])
  assert.equal(generated.notes.length, 1)
  assert.match(generated.notes[0], /not placed and no local python\/kicad-cli was started/)

  // A design with nothing the WASM TITLE_BLOCK can hold only reports the engine status.
  nextOutcome = {
    ok: true,
    source: 'autoeda-bridge',
    cmd: 'engine.status',
    stage: 'schematic',
    snapshotRef: 'snapshot-2',
    ercDrc: { erc: { available: false, status: 'not_implemented' }, drc: { available: false, status: 'not_implemented' } },
    activeObject: { object: 'KICAD_TITLE_BLOCK', snapshotRef: 'snapshot-2' },
    nextActions: ['document.get', 'document.set'],
  }
  const statusOnly = await tools.get('kicad_generate_schematic').execute({ design: { components: [{ ref: 'R1' }] } }, agentExec())
  assert.equal(statusOnly.ok, true)
  assert.deepEqual(statusOnly.applied, [])
  assert.equal(statusOnly.snapshotRef, 'snapshot-2')
  assert.equal(requests.at(-1).request.cmd, 'engine.status')
})

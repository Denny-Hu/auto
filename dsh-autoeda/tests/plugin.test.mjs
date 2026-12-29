// Tests for the @auto/dsh-autoeda DSH plugin. Run with: node --test tests/plugin.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, existsSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { apply, createTools, runSidecar, runSidecarEvents, AutoedaError, name, inject, wasmAssetFor } from '../lib/index.js'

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
  let route
  ctx.inject = (deps, callback) => {
    callback({
      effect(factory) { factory() },
      webServer: { register(value) { route = value; return () => {} } },
    })
  }
  const dispose = apply(ctx)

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
  let route
  let effectLabel
  let injectedDeps
  ctx.inject = (deps, callback) => {
    injectedDeps = deps
    callback({
      effect(factory, label) {
        effectLabel = label
        factory()
      },
      webServer: {
        register(value) {
          route = value
          return () => {}
        },
      },
    })
  }
  const dispose = apply(ctx)
  assert.deepEqual(injectedDeps, ['webServer'])
  assert.equal(effectLabel, 'autoeda: wasm assets route')
  assert.equal(route.kind, 'prefix')
  assert.equal(route.path, '/autoeda-wasm')
  assert.equal(route.auth, 'anonymous')
  assert.equal(typeof route.resource, 'function')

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

  let route
  const ctx = {
    tools: { register() { return () => {} } },
    workingDirectory: { async ensure() { return work } },
    inject(deps, callback) {
      callback({
        effect(factory) { factory() },
        webServer: { register(value) { route = value; return () => {} } },
      })
    },
  }
  const dispose = packedIndex.apply(ctx)
  assert.equal(typeof route?.resource, 'function')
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

// Tests for the @auto/dsh-autoeda DSH plugin. Run with: node --test tests/plugin.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, existsSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { apply, createTools, runSidecar, AutoedaError, name, inject } from '../lib/index.js'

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

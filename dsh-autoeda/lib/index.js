/**
 * @auto/dsh-autoeda - KiCad schematic auto-design tools for DeepSeek Harness (DSH >= 0.4).
 *
 * The module is a plain ESM DSH/Cordis plugin: it exports `name`, `inject` and
 * `apply(ctx)` and registers five native tools on `ctx.tools`:
 *
 *   kicad_doctor             check kicad-cli + KiCad symbol libraries
 *   kicad_search_symbols     find valid `Library:Symbol` ids in the installed libraries
 *   kicad_generate_schematic JSON design document -> .kicad_sch (+ .kicad_pro), optionally ERC-checked;
 *                            `progressive: true` writes four complete snapshots and drives a running
 *                            KiCad schematic editor to reload each one (NDJSON stage stream)
 *   kicad_validate_schematic ERC + electrical netlist of an existing schematic
 *   kicad_export_schematic   SVG / PDF / netlist / BOM / ERC report via kicad-cli
 *
 * All hardware work is done by the dependency-free Python sidecar in
 * `../python/autoeda` (run as `python -m autoeda <action>` with a JSON request
 * on stdin; most actions answer with one JSON object on stdout, while
 * `generate_progressive` streams newline-delimited JSON stage events ending in
 * one `event: "completed"` line).  The plugin itself has no npm dependencies,
 * so `dsh plugin add ./dsh-autoeda` works directly from a checkout.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createSessionExportHandler, EXPORT_ROUTE } from './session-export.js'

/** Stable Loader identity (must match the row name in cordis.patch.yml). */
export const name = 'autoeda-kicad'

/** Services used by the KiCad tools: the tool registry and the Session working directory. */
export const inject = ['tools', 'workingDirectory']

const HERE = path.dirname(fileURLToPath(import.meta.url))
/** Directory that contains the importable `autoeda` Python package. */
const PYTHON_ROOT = path.resolve(HERE, '..', 'python')

/** Per-tool cooperative timeout budgets in milliseconds. */
const TIMEOUTS = {
  doctor: 60_000,
  search_symbols: 120_000,
  generate: 240_000,
  validate: 240_000,
  export: 300_000,
}

/** Default pause between progressive snapshots so each one is visible in KiCad. */
const DEFAULT_STAGE_DELAY_MS = 1000

/** Error raised for any failure reported by the Python sidecar. */
export class AutoedaError extends Error {
  constructor(message, kind = 'autoeda_error') {
    super(message)
    this.name = 'AutoedaError'
    this.kind = kind
  }
}

function abortError() {
  const error = new Error('The KiCad operation was aborted.')
  error.name = 'AbortError'
  return error
}

/** Interpreter used for the sidecar; override with AUTOEDA_PYTHON when `python` is not on PATH. */
export function pythonCommand() {
  return process.env.AUTOEDA_PYTHON || process.env.DSH_AUTOEDA_PYTHON || 'python'
}

function sidecarEnv() {
  const pythonPath = process.env.PYTHONPATH ? `${PYTHON_ROOT}${path.delimiter}${process.env.PYTHONPATH}` : PYTHON_ROOT
  return { ...process.env, PYTHONPATH: pythonPath, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
}

/**
 * Run one sidecar action and resolve with its `result` value.
 * @param {string} action one of doctor | search_symbols | generate | validate | export
 * @param {object} payload JSON request body (already includes `workdir` when needed)
 * @param {{ signal?: AbortSignal }} options cancellation signal from the DSH tool runtime
 * @returns {Promise<object>} the sidecar's `result` object
 */
export function runSidecar(action, payload, { signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError())
      return
    }
    let child
    try {
      child = spawn(pythonCommand(), ['-u', '-m', 'autoeda', action], {
        cwd: PYTHON_ROOT,
        env: sidecarEnv(),
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (error) {
      reject(new AutoedaError(`could not start "${pythonCommand()}": ${error?.message ?? error}`, 'spawn_error'))
      return
    }

    let stdout = ''
    let stderr = ''
    let settled = false
    const settle = (fn, value) => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', onAbort)
      fn(value)
    }
    const onAbort = () => {
      try { child.kill() } catch { /* already gone */ }
      settle(reject, abortError())
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.stdin.on('error', () => { /* the process may exit before reading stdin */ })
    child.on('error', error => {
      if (error?.name === 'AbortError') settle(reject, abortError())
      else settle(reject, new AutoedaError(`could not start "${pythonCommand()}": ${error?.message ?? error}`, 'spawn_error'))
    })
    child.on('close', code => {
      const text = stdout.trim()
      let response
      if (text) {
        try { response = JSON.parse(text) } catch { response = undefined }
      }
      if (response && response.ok === true) {
        settle(resolve, response.result)
        return
      }
      if (response && response.ok === false) {
        const kind = response.error?.type ?? 'autoeda_error'
        const message = response.error?.message ?? 'the autoeda sidecar reported an unspecified error'
        settle(reject, new AutoedaError(message, kind))
        return
      }
      const detail = (stderr || stdout || '').trim()
      const tail = detail.length > 1500 ? `...${detail.slice(-1500)}` : detail
      settle(reject, new AutoedaError(
        `the autoeda sidecar exited with code ${code} without a JSON response${tail ? `:\n${tail}` : ''}`,
        'sidecar_error',
      ))
    })

    try {
      child.stdin.end(JSON.stringify(payload ?? {}))
    } catch (error) {
      try { child.kill() } catch { /* ignore */ }
      settle(reject, new AutoedaError(`could not send the request to the sidecar: ${error?.message ?? error}`, 'sidecar_error'))
    }
  })
}

/**
 * Run a streaming sidecar action (`generate_progressive`): stdout is newline-delimited JSON, one
 * event per line (`phase`, `stage`, `completed`).  Every non-terminal event is passed to `onEvent`
 * and collected in `stage_log`; the `event:"completed"` line supplies the resolved result.
 * @param {string} action one of generate_progressive
 * @param {object} payload JSON request body (already includes `workdir` when needed)
 * @param {{ signal?: AbortSignal, onEvent?: (event: object) => void }} options cancellation signal and event observer
 * @returns {Promise<object>} the completed result with a `stage_log` array appended
 */
export function runSidecarEvents(action, payload, { signal, onEvent } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError())
      return
    }
    let child
    try {
      child = spawn(pythonCommand(), ['-u', '-m', 'autoeda', action], {
        cwd: PYTHON_ROOT,
        env: sidecarEnv(),
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (error) {
      reject(new AutoedaError(`could not start "${pythonCommand()}": ${error?.message ?? error}`, 'spawn_error'))
      return
    }

    let pending = ''
    let stderr = ''
    let settled = false
    let finalResult
    let failure
    const events = []
    const rawLines = []

    const settle = (fn, value) => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', onAbort)
      fn(value)
    }
    const onAbort = () => {
      try { child.kill() } catch { /* already gone */ }
      settle(reject, abortError())
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    const handleLine = line => {
      const trimmed = line.trim()
      if (!trimmed) return
      let event
      try { event = JSON.parse(trimmed) } catch {
        if (rawLines.length < 50) rawLines.push(trimmed)
        return
      }
      if (event === null || typeof event !== 'object' || Array.isArray(event)) {
        if (rawLines.length < 50) rawLines.push(trimmed)
        return
      }
      if (event.ok === false || event.event === 'error') {
        const detail = event.error && typeof event.error === 'object' ? event.error : {}
        failure = {
          kind: typeof detail.type === 'string' ? detail.type : 'autoeda_error',
          message: typeof detail.message === 'string' ? detail.message : 'the autoeda sidecar reported an error',
        }
        return
      }
      if (event.event === 'completed') {
        if (event.result && typeof event.result === 'object') finalResult = event.result
        return
      }
      events.push(event)
      if (typeof onEvent === 'function') {
        try { onEvent(event) } catch { /* an observer must never break the stream */ }
      }
    }

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      pending += chunk
      let index
      while ((index = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, index)
        pending = pending.slice(index + 1)
        handleLine(line)
      }
    })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.stdin.on('error', () => { /* the process may exit before reading stdin */ })
    child.on('error', error => {
      if (error?.name === 'AbortError') settle(reject, abortError())
      else settle(reject, new AutoedaError(`could not start "${pythonCommand()}": ${error?.message ?? error}`, 'spawn_error'))
    })
    child.on('close', code => {
      if (pending) {
        handleLine(pending)
        pending = ''
      }
      if (failure) {
        settle(reject, new AutoedaError(failure.message, failure.kind))
        return
      }
      if (code === 0 && finalResult !== undefined) {
        settle(resolve, { ...finalResult, stage_log: events })
        return
      }
      const detail = [stderr.trim(), ...rawLines].filter(Boolean).join('\n')
      const tail = detail.length > 1500 ? `...${detail.slice(-1500)}` : detail
      settle(reject, new AutoedaError(
        `the autoeda sidecar exited with code ${code} without a completed result${tail ? `:\n${tail}` : ''}`,
        'sidecar_error',
      ))
    })

    try {
      child.stdin.end(JSON.stringify(payload ?? {}))
    } catch (error) {
      try { child.kill() } catch { /* ignore */ }
      settle(reject, new AutoedaError(`could not send the request to the sidecar: ${error?.message ?? error}`, 'sidecar_error'))
    }
  })
}

/** Resolve the Session working directory the same way the built-in present tool does. */
async function workingDirectoryOf(ctx, exec) {
  if (exec?.agent !== undefined && typeof ctx.workingDirectory?.ensure === 'function') {
    return await ctx.workingDirectory.ensure(exec.agent, exec.signal)
  }
  return process.cwd()
}

// ---- model-facing schemas --------------------------------------------------------------
const OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
}

const DESIGN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['components', 'nets'],
  description: 'The circuit to draw. Every component is placed automatically on a grid unless it has an explicit position; '
    + 'every net connection becomes a net label (or a power symbol for power rails).',
  properties: {
    title: { type: 'string', description: 'Title written into the schematic title block.' },
    paper: { type: 'string', enum: ['A5', 'A4', 'A3', 'A2', 'A1', 'A0'], description: 'Sheet size (default A4). Larger sheets are used automatically when auto-placement overflows.' },
    rev: { type: 'string', description: 'Revision string for the title block, e.g. "A".' },
    company: { type: 'string', description: 'Company line for the title block.' },
    date: { type: 'string', description: 'Date for the title block (default today, YYYY-MM-DD).' },
    comments: { type: 'array', items: { type: 'string' }, description: 'Optional comment lines for the title block.' },
    components: {
      type: 'array',
      description: 'Parts to place. Typical ids: Device:R, Device:C, Device:LED (pin 1 = K cathode, pin 2 = A anode), '
        + 'Device:D, Connector_Generic:Conn_01x02/03/... (pins on the left), power symbols are added automatically.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['lib_id'],
        properties: {
          reference: { type: 'string', description: 'Reference designator such as R1, C1, D1, J1, U1. Required for every part that appears in nets; omit only for parts that stay unwired.' },
          lib_id: { type: 'string', description: 'KiCad symbol id "Library:Symbol" as returned by kicad_search_symbols, e.g. "Device:R".' },
          value: { type: 'string', description: 'Value shown on the schematic, e.g. "1k", "100n", "Red". Defaults to the library value.' },
          footprint: { type: 'string', description: 'Optional footprint id "Library:Footprint", e.g. "Resistor_SMD:R_0603_1608Metric".' },
          position: { type: 'array', items: { type: 'number' }, description: 'Optional [x, y] position in millimetres; omit for automatic grid placement.' },
          rotation: { type: 'integer', enum: [0, 90, 180, 270], description: 'Rotation in degrees (default 0).' },
          mirror: { type: 'string', enum: ['x', 'y'], description: 'Optional mirror axis.' },
          dnp: { type: 'boolean', description: 'Mark the part as do-not-populate.' },
        },
      },
    },
    nets: {
      type: 'array',
      description: 'Electrical nets. Pin names are the symbols\' own pin numbers/names; use kicad_search_symbols or open the '
        + 'symbol in KiCad if unsure. A pin may appear in only one net.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'connections'],
        properties: {
          name: { type: 'string', description: 'Net name, e.g. "LED_A" for a local label or a power rail such as "+3V3", "+5V", "GND", "VCC".' },
          connections: {
            type: 'array',
            items: { type: 'string' },
            description: 'Pins on this net as "REFERENCE:PIN" strings, e.g. ["R1:2", "D1:2"].',
          },
          power: { type: 'boolean', description: 'true forces a power symbol on this net; false forces a plain label; omit to auto-detect standard rails (+3V3, +5V, GND, VCC, ...).' },
        },
      },
    },
  },
}

const TOOL_SCHEMAS = {
  kicad_doctor: {
    description: 'Check that the KiCad toolchain is usable before designing: reports the kicad-cli version found, '
      + 'the installed symbol libraries and the Python sidecar details. Call this first when a KiCad tool reports a missing toolchain.',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
  },
  kicad_search_symbols: {
    description: 'Search the installed KiCad symbol libraries and return candidate "Library:Symbol" ids with descriptions and pin counts. '
      + 'Use it to choose valid lib_id values for kicad_generate_schematic (e.g. query "resistor", "LED", "connector 2 pin", library "Device").',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: {
        query: { type: 'string', description: 'Search text matched against symbol names, keywords and descriptions.' },
        library: { type: 'string', description: 'Optional library nickname to restrict the search, e.g. "Device" or "Connector_Generic".' },
        limit: { type: 'integer', description: 'Maximum number of results (1-100, default 15).' },
      },
    },
  },
  kicad_generate_schematic: {
    description: 'Auto-design a KiCad schematic: takes a JSON design document (components + nets) and writes a real '
      + '.kicad_sch project file into the working directory, placing parts on a grid, wiring every pin to net labels or power symbols, '
      + 'adding PWR_FLAGs for power rails, and running kicad-cli ERC unless verify is false. Returns the output paths, placement, '
      + 'net list and ERC result; fix any reported ERC errors in the design and call again. '
      + 'Set progressive:true to also show the build-up in a running KiCad schematic editor: the engine atomically writes four complete '
      + 'snapshots (design_loaded -> symbols_placed -> nets_connected -> power_flags_added), asks the eeschema window that has the file '
      + 'open to reload after each snapshot (launching it if open_kicad allows and none is open) and returns the stage log. '
      + 'This is snapshot-by-snapshot reload, not wire-by-wire animation. '
      + 'Example design: {"title":"LED","components":[{"reference":"J1","lib_id":"Connector_Generic:Conn_01x02","value":"PWR"},'
      + '{"reference":"R1","lib_id":"Device:R","value":"1k"},{"reference":"D1","lib_id":"Device:LED","value":"Red"}],'
      + '"nets":[{"name":"+3V3","connections":["J1:1","R1:1"]},{"name":"LED_A","connections":["R1:2","D1:2"]},'
      + '{"name":"GND","connections":["J1:2","D1:1"]}]}',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['design'],
      properties: {
        design: DESIGN_SCHEMA,
        output: { type: 'string', description: 'Schematic path inside the working directory (default "autoeda-out/schematic.kicad_sch"). A matching .kicad_pro is created next to it.' },
        verify: { type: 'boolean', description: 'Run kicad-cli ERC on the generated file and include the result (default true).' },
        progressive: { type: 'boolean', description: 'Write four complete snapshots, refresh the KiCad editor after each one and return stages + stage_log + refresh_summary (default false: classic single final write).' },
        stage_delay_ms: { type: 'integer', description: 'Progressive only: pause in milliseconds after each snapshot so it stays visible in the KiCad window (0-10000, default 1000).' },
        refresh_kicad: { type: 'boolean', description: 'Progressive only: reload the running eeschema window that has the file open after every snapshot (default true). Set false to only write snapshots and the progress log.' },
        open_kicad: { type: 'boolean', description: 'Progressive only: launch eeschema with the first snapshot when no matching window is open yet (default true). Windows only for automatic refresh.' },
      },
    },
  },
  kicad_validate_schematic: {
    description: 'Validate an existing .kicad_sch with kicad-cli: runs Electrical Rules Check and exports the electrical netlist, '
      + 'returning ERC error/warning counts, violation details and the resolved nets (which pin ended up on which net). '
      + 'Use it to confirm that a generated or hand-edited schematic is ERC-clean and wired as intended.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['schematic'],
      properties: {
        schematic: { type: 'string', description: 'Schematic path relative to the working directory, e.g. "autoeda-out/schematic.kicad_sch".' },
        severity: { type: 'string', enum: ['all', 'error', 'warning'], description: 'Minimum ERC severity to collect (default "all").' },
      },
    },
  },
  kicad_export_schematic: {
    description: 'Export manufacturing/review artifacts of a .kicad_sch with kicad-cli: SVG and PDF drawings, KiCad XML/S-expression '
      + 'netlists, a grouped BOM CSV and a saved ERC report. Returns the produced file paths relative to the working directory.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['schematic'],
      properties: {
        schematic: { type: 'string', description: 'Schematic path relative to the working directory.' },
        output_dir: { type: 'string', description: 'Output directory inside the working directory (default "autoeda-out/exports").' },
        formats: {
          type: 'array',
          items: { type: 'string', enum: ['svg', 'svg_bw', 'pdf', 'netlist_xml', 'netlist_sexpr', 'bom', 'erc'] },
          description: 'Formats to export (default ["svg", "pdf", "netlist_xml"]).',
        },
      },
    },
  },
}

const COMMON_DESCRIPTION_SUFFIX = ' Paths are relative to the Session working directory; files are only written inside it.'

/** Structured answer for a tool that has no browser-engine implementation yet. */
function browserUnsupported(tool, feature) {
  return {
    ok: false,
    source: 'autoeda-bridge',
    tool,
    error: {
      code: 'browser_unsupported',
      message: tool + ': ' + feature + ' is not available in the browser autoeda_engine.wasm Worker. '
        + 'The browser path never starts local python or kicad-cli.',
    },
  }
}

/**
 * Build the five tool definitions registered in `apply`.
 * @param {object} ctx Cordis context with the injected services.
 * @param {{ current: object | null }} [bridgeState] Set by `apply` once DSH Web injects `webServer`;
 *   when present every tool goes through the Remote bridge instead of the Python sidecar.
 */
export function createTools(ctx, bridgeState) {
  const asRecord = value => (value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {})
  let callSeq = 0
  const nextId = prefix => prefix + '-' + (++callSeq)
  const remoteBridge = () => (bridgeState && bridgeState.current ? bridgeState.current : null)
  const bridgeSuffix = ' In DSH Web this tool is forwarded through the Remote bridge to the single browser autoeda_engine.wasm Worker;'
    + ' when the EDA 工作台 page is closed it answers {ok:false,error:{code:"engine_unavailable"}} and no second engine or local file is used.'

  const doctor = {
    ...TOOL_SCHEMAS.kicad_doctor,
    description: TOOL_SCHEMAS.kicad_doctor.description + COMMON_DESCRIPTION_SUFFIX + bridgeSuffix,
    name: 'kicad_doctor',
    output: OUTPUT,
    timeoutMs: TIMEOUTS.doctor,
    async execute(_args, exec) {
      const remote = remoteBridge()
      if (remote) {
        return await remote.execute(
          { id: nextId('bridge-doctor'), cmd: 'engine.status' },
          { timeoutMs: TIMEOUTS.doctor, signal: exec?.signal },
        )
      }
      return await runSidecar('doctor', {}, { signal: exec?.signal })
    },
  }

  const searchSymbols = {
    ...TOOL_SCHEMAS.kicad_search_symbols,
    description: TOOL_SCHEMAS.kicad_search_symbols.description + COMMON_DESCRIPTION_SUFFIX + bridgeSuffix,
    name: 'kicad_search_symbols',
    output: OUTPUT,
    timeoutMs: TIMEOUTS.search_symbols,
    async execute(rawArgs, exec) {
      const args = asRecord(rawArgs)
      if (remoteBridge()) return browserUnsupported('kicad_search_symbols', 'searching the KiCad symbol libraries')
      const cwd = await workingDirectoryOf(ctx, exec)
      return await runSidecar('search_symbols', {
        workdir: cwd, query: args.query, library: args.library, limit: args.limit,
      }, { signal: exec?.signal })
    },
  }

  const generateSchematic = {
    ...TOOL_SCHEMAS.kicad_generate_schematic,
    description: TOOL_SCHEMAS.kicad_generate_schematic.description + COMMON_DESCRIPTION_SUFFIX + bridgeSuffix,
    name: 'kicad_generate_schematic',
    output: OUTPUT,
    timeoutMs: TIMEOUTS.generate,
    async execute(rawArgs, exec) {
      const args = asRecord(rawArgs)
      const remote = remoteBridge()
      if (remote) {
        const design = asRecord(args.design)
        const update = {}
        if (typeof design.title === 'string') update.title = design.title
        if (typeof design.rev === 'string') update.revision = design.rev
        if (typeof design.company === 'string') update.company = design.company
        if (typeof design.date === 'string') update.date = design.date
        if (typeof design.paper === 'string') update.paper = design.paper
        if (Array.isArray(design.comments) && design.comments.every(item => typeof item === 'string')) update.comments = design.comments
        const applied = Object.keys(update)
        const unsupported = []
        if (Array.isArray(design.components) && design.components.length > 0) unsupported.push('components')
        if (Array.isArray(design.nets) && design.nets.length > 0) unsupported.push('nets')
        const notes = []
        if (unsupported.length > 0) {
          notes.push('browser autoeda_engine.wasm currently implements only KICAD_TITLE_BLOCK+PAGE_INFO: '
            + unsupported.join('/') + ' were not placed and no local python/kicad-cli was started.')
        }
        const options = { timeoutMs: TIMEOUTS.generate, signal: exec?.signal }
        if (applied.length === 0) {
          const status = await remote.execute({ id: nextId('bridge-generate'), cmd: 'engine.status' }, options)
          return { ...status, tool: 'kicad_generate_schematic', applied, unsupported, notes }
        }
        let outcome = await remote.execute({ id: nextId('bridge-generate'), cmd: 'document.set', ...update }, options)
        if (outcome.ok === false && outcome.error && outcome.error.code === 'document_not_created') {
          const created = await remote.execute({ id: nextId('bridge-generate-create'), cmd: 'document.create' }, options)
          if (created.ok !== true) return { ...created, tool: 'kicad_generate_schematic', applied: [], unsupported, notes }
          outcome = await remote.execute({ id: nextId('bridge-generate'), cmd: 'document.set', ...update }, options)
        }
        return { ...outcome, tool: 'kicad_generate_schematic', applied: outcome.ok === true ? applied : [], unsupported, notes }
      }
      const cwd = await workingDirectoryOf(ctx, exec)
      if (args.progressive === true) {
        return await runSidecarEvents('generate_progressive', {
          workdir: cwd,
          design: args.design,
          output: args.output,
          verify: args.verify ?? true,
          stage_delay_ms: args.stage_delay_ms ?? DEFAULT_STAGE_DELAY_MS,
          refresh_kicad: args.refresh_kicad ?? true,
          open_kicad: args.open_kicad ?? true,
        }, { signal: exec?.signal })
      }
      return await runSidecar('generate', {
        workdir: cwd, design: args.design, output: args.output, verify: args.verify ?? true,
      }, { signal: exec?.signal })
    },
  }

  const validateSchematic = {
    ...TOOL_SCHEMAS.kicad_validate_schematic,
    description: TOOL_SCHEMAS.kicad_validate_schematic.description + COMMON_DESCRIPTION_SUFFIX + bridgeSuffix,
    name: 'kicad_validate_schematic',
    output: OUTPUT,
    timeoutMs: TIMEOUTS.validate,
    async execute(rawArgs, exec) {
      const args = asRecord(rawArgs)
      const remote = remoteBridge()
      if (remote) {
        const status = await remote.execute(
          { id: nextId('bridge-validate'), cmd: 'engine.status' },
          { timeoutMs: TIMEOUTS.validate, signal: exec?.signal },
        )
        if (status.ok !== true) return status
        const ercDrc = asRecord(status.ercDrc)
        return { ...status, tool: 'kicad_validate_schematic', erc: ercDrc.erc ?? null, drc: ercDrc.drc ?? null }
      }
      const cwd = await workingDirectoryOf(ctx, exec)
      return await runSidecar('validate', {
        workdir: cwd, schematic: args.schematic, severity: args.severity,
      }, { signal: exec?.signal })
    },
  }

  const exportSchematic = {
    ...TOOL_SCHEMAS.kicad_export_schematic,
    description: TOOL_SCHEMAS.kicad_export_schematic.description + COMMON_DESCRIPTION_SUFFIX + bridgeSuffix,
    name: 'kicad_export_schematic',
    output: OUTPUT,
    timeoutMs: TIMEOUTS.export,
    async execute(rawArgs, exec) {
      const args = asRecord(rawArgs)
      if (remoteBridge()) return browserUnsupported('kicad_export_schematic', 'SVG/PDF/netlist/BOM export')
      const cwd = await workingDirectoryOf(ctx, exec)
      return await runSidecar('export', {
        workdir: cwd, schematic: args.schematic, output_dir: args.output_dir, formats: args.formats,
      }, { signal: exec?.signal })
    },
  }

  return [doctor, searchSymbols, generateSchematic, validateSchematic, exportSchematic]
}

/** Absolute paths to the plugin package and its parent checkout. */
const PACKAGE_ROOT = path.resolve(HERE, '..')
const REPO_ROOT = path.resolve(PACKAGE_ROOT, '..')
const WASM_ROUTE = '/autoeda-wasm'

/** Resolve kicad-wasm assets: explicit override, bundled prebuilt, then checkout fallback. */
export function wasmRoot() {
  if (process.env.AUTOEDA_WASM_DIR) return path.resolve(process.env.AUTOEDA_WASM_DIR)
  const bundled = path.join(PACKAGE_ROOT, 'prebuilt', 'kicad-wasm')
  if (existsSync(path.join(bundled, 'dist', 'kicad_wasm.wasm'))) return bundled
  return path.resolve(path.join(REPO_ROOT, 'kicad-wasm'))
}

/** Resolve the bundled autoeda_engine prebuilt; `AUTOEDA_ENGINE_DIR` may override it in tests. */
export function autoedaEngineRoot() {
  return path.resolve(process.env.AUTOEDA_ENGINE_DIR || path.join(PACKAGE_ROOT, 'prebuilt', 'autoeda-engine'))
}

// A closed allowlist keeps the anonymous route from becoming a filesystem server.
const WASM_ASSETS = new Map([
  ['/autoeda-wasm/worker.js', { bundledWorker: true, delivery: 'bundled', contentType: 'text/javascript; charset=utf-8' }],
  ['/autoeda-wasm/kicad_wasm.js', { relativePath: 'dist/kicad_wasm.js', delivery: 'kicad', contentType: 'text/javascript; charset=utf-8' }],
  ['/autoeda-wasm/kicad_wasm.wasm', { relativePath: 'dist/kicad_wasm.wasm', delivery: 'kicad', contentType: 'application/wasm' }],
  ['/autoeda-wasm/sample.kicad_sch', { relativePath: 'samples/8051_min_system.kicad_sch', delivery: 'kicad', contentType: 'text/plain; charset=utf-8' }],
  ['/autoeda-wasm/samples/8051_min_system.kicad_sch', { relativePath: 'samples/8051_min_system.kicad_sch', delivery: 'kicad', contentType: 'text/plain; charset=utf-8' }],
  ['/autoeda-wasm/autoeda_engine.js', { relativePath: 'autoeda_engine.js', delivery: 'engine', contentType: 'text/javascript; charset=utf-8' }],
  ['/autoeda-wasm/autoeda_engine.wasm', { relativePath: 'autoeda_engine.wasm', delivery: 'engine', contentType: 'application/wasm' }],
  ['/autoeda-wasm/versions.json', { relativePath: 'versions.json', delivery: 'engine', contentType: 'application/json; charset=utf-8' }],
])

/**
 * Resolve one `/autoeda-wasm/*` URL against the fixed asset allowlist.
 * @param {string} pathname URL path or absolute URL
 * @param {{ root?: string, engineRoot?: string }} options override asset roots in tests
 * @returns {{ filePath: string, contentType: string, delivery: string } | undefined}
 */
export function wasmAssetFor(pathname, { root = wasmRoot(), engineRoot = autoedaEngineRoot() } = {}) {
  let key
  try {
    key = decodeURIComponent(new URL(pathname, 'http://autoeda.local').pathname)
  } catch {
    return undefined
  }
  const asset = WASM_ASSETS.get(key)
  if (!asset) return undefined
  const filePath = asset.bundledWorker
    ? path.join(REPO_ROOT, 'autoeda-web', 'lib', 'worker.js')
    : path.resolve(asset.delivery === 'engine' ? engineRoot : root, asset.relativePath)
  return { filePath, contentType: asset.contentType, delivery: asset.delivery }
}

/** Answer one same-origin Worker/WASM/sample request from the allowlist above. */
async function serveWasmAsset(request) {
  const asset = wasmAssetFor(request.url)
  if (!asset) {
    return new Response('Not found\n', {
      status: 404,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
    })
  }
  let bytes
  try {
    bytes = await readFile(asset.filePath)
  } catch (error) {
    if (error?.code === 'ENOENT') {
      const hint = asset.delivery === 'engine'
        ? 'autoeda_engine prebuilt artifact is missing. Run: node autoeda-engine/build/build.mjs --clean --publish\n'
        : 'kicad-wasm assets are missing. Run: powershell -ExecutionPolicy Bypass -File kicad-wasm/build/build.ps1 -Publish\n'
      return new Response(hint, {
        status: 503, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
      })
    }
    const label = asset.delivery === 'engine' ? 'autoeda_engine' : 'kicad-wasm'
    return new Response('Could not read the ' + label + ' asset.\n', {
      status: 500,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
    })
  }
  return new Response(bytes, {
    status: 200,
    headers: {
      'content-type': asset.contentType,
      'content-length': String(bytes.length),
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  })
}
// ---- DSH Remote bridge: Host agent tools -> browser Worker engine ---------------------------

/** Same-origin HTTP route the browser workbench long-polls (see autoeda-web/lib/client.js). */
export const ENGINE_BRIDGE_ROUTE = '/autoeda-bridge'

/** How long one browser long-poll may stay open before the bridge answers "no command". */
const BRIDGE_POLL_TIMEOUT_MS = 20_000
/** How long one tool call waits for the browser Worker before reporting engine_unavailable. */
const BRIDGE_EXECUTE_TIMEOUT_MS = 30_000
/** Largest JSON body the bridge accepts from a page. */
const BRIDGE_MAX_BODY_BYTES = 1_000_000
/** A page that just posted a result (or queued work) may be between two long-polls for this long. */
const BRIDGE_CLIENT_GRACE_MS = 5_000
/** Unreferenced clients are forgotten after this long without a poll, queue entry or pending call. */
const BRIDGE_CLIENT_STALE_MS = 120_000

const BRIDGE_CLIENT_GONE_MESSAGE = '浏览器 EDA 工作台页面的 Remote 通道已断开，autoeda_engine.wasm Worker 已随页面终止；'
  + '请重新打开 EDA 工作台后再调用 EDA 工具。'

const ENGINE_UNAVAILABLE_MESSAGE = 'EDA 工作台页面未打开：请先在 DSH Web 打开 “EDA 工作台”，让浏览器里的 autoeda_engine.wasm Worker 运行后再调用 EDA 工具。'
  + ' Host 不会启动第二份引擎或读取本地文件。'

function asPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null
}

/** Structured failure returned whenever no browser Worker can answer a tool call. */
export function engineUnavailable(message = ENGINE_UNAVAILABLE_MESSAGE) {
  return { ok: false, source: 'autoeda-bridge', error: { code: 'engine_unavailable', message } }
}

/** Fold the browser Worker envelope plus the engine.status snapshot into one structured tool value. */
function normalizeBridgeOutcome(envelope, status) {
  const record = asPlainObject(envelope)
  if (!record) {
    return {
      ok: false,
      source: 'autoeda-bridge',
      id: null,
      cmd: null,
      error: { code: 'bridge_protocol_error', message: 'the browser bridge answered without a command envelope' },
    }
  }
  if (record.ok !== true) {
    const error = asPlainObject(record.error) || { code: 'engine_error', message: 'autoeda_engine returned a failure envelope' }
    return { ok: false, source: 'autoeda-bridge', id: record.id ?? null, cmd: record.cmd ?? null, error }
  }
  const statusRecord = asPlainObject(status) || {}
  const result = asPlainObject(record.result) || {}
  const pick = (key, fallback) => (statusRecord[key] !== undefined ? statusRecord[key] : fallback)
  return {
    ok: true,
    source: 'autoeda-bridge',
    id: record.id ?? null,
    cmd: record.cmd ?? null,
    stage: typeof statusRecord.stage === 'string' ? statusRecord.stage : (typeof result.stage === 'string' ? result.stage : null),
    snapshotRef: pick('snapshotRef', result.snapshotRef ?? null),
    ercDrc: pick('ercDrc', result.ercDrc ?? null),
    activeObject: pick('activeObject', result.activeObject ?? null),
    nextActions: Array.isArray(statusRecord.nextActions) ? statusRecord.nextActions : (Array.isArray(result.nextActions) ? result.nextActions : []),
    result: record.result ?? null,
  }
}

/**
 * Build the Host half of the Remote bridge. Tool calls are queued to whichever page currently
 * long-polls `/autoeda-bridge/poll`; that page executes them on its one autoeda_engine.wasm
 * Worker and posts the envelope back. Without a polling page every call settles as
 * `engine_unavailable` — the Host never starts a second engine or reads a stale file.
 * @param {{ tools?: { execute?: Function }, pollTimeoutMs?: number, executeTimeoutMs?: number, e2eToken?: string }} [options]
 */
export function createEngineBridge(options = {}) {
  const pollTimeoutMs = options.pollTimeoutMs ?? BRIDGE_POLL_TIMEOUT_MS
  const executeTimeoutMs = options.executeTimeoutMs ?? BRIDGE_EXECUTE_TIMEOUT_MS
  const e2eToken = options.e2eToken ?? process.env.AUTOEDA_E2E_TOKEN ?? ''
  const tools = options.tools

  const clients = new Map()
  const pending = new Map()
  let sequence = 0
  let disposed = false

  function writeJson(res, status, body) {
    if (!res || res.writableEnded || res.destroyed) return
    let text
    try { text = JSON.stringify(body) } catch { text = '{"ok":false,"error":{"code":"serialization_error","message":"response is not serializable"}}' }
    try {
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': Buffer.byteLength(text),
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      })
      res.end(text)
    } catch { /* the socket disappeared between the check and the write */ }
  }

  function readJsonBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = []
      let size = 0
      let failed = false
      req.on('data', chunk => {
        if (failed) return
        size += chunk.length
        if (size > BRIDGE_MAX_BODY_BYTES) {
          failed = true
          reject(Object.assign(new Error('request body is too large'), { status: 413 }))
          return
        }
        chunks.push(chunk)
      })
      req.on('end', () => {
        if (failed) return
        const raw = Buffer.concat(chunks).toString('utf8').trim()
        if (!raw) { resolve({}); return }
        let parsed
        try { parsed = JSON.parse(raw) } catch {
          reject(Object.assign(new Error('request body must be JSON'), { status: 400 }))
          return
        }
        const record = asPlainObject(parsed)
        if (!record) {
          reject(Object.assign(new Error('request body must be a JSON object'), { status: 400 }))
          return
        }
        resolve(record)
      })
      req.on('error', error => { if (!failed) { failed = true; reject(error) } })
    })
  }

  function touch(client) {
    client.lastSeen = Date.now()
    return client
  }

  function clientFor(clientId) {
    if (typeof clientId !== 'string' || clientId.length === 0 || clientId.length > 200) return null
    let client = clients.get(clientId)
    if (!client) {
      client = { id: clientId, poll: null, queue: [], lastSeen: Date.now() }
      clients.set(clientId, client)
    }
    return client
  }

  function endPoll(client, payload, status = 200) {
    const poll = client.poll
    if (!poll) return
    client.poll = null
    if (poll.timer) clearTimeout(poll.timer)
    writeJson(poll.res, status, payload)
  }

  function settlePending(requestId, result) {
    const entry = pending.get(requestId)
    if (!entry) return false
    pending.delete(requestId)
    if (entry.timer) clearTimeout(entry.timer)
    if (entry.onAbort && entry.signal) {
      try { entry.signal.removeEventListener('abort', entry.onAbort) } catch { /* ignore */ }
    }
    // A call that timed out or was cancelled must not stay in the page queue and execute later.
    const owner = clients.get(entry.clientId)
    if (owner) {
      const index = owner.queue.findIndex(command => command.requestId === requestId)
      if (index >= 0) owner.queue.splice(index, 1)
    }
    entry.resolve(result)
    return true
  }

  function failClient(clientId, message) {
    for (const requestId of [...pending.keys()]) {
      const entry = pending.get(requestId)
      if (entry && entry.clientId === clientId) settlePending(requestId, engineUnavailable(message))
    }
  }

  function hasPendingFor(clientId) {
    for (const entry of pending.values()) if (entry.clientId === clientId) return true
    return false
  }

  // A page proves it is still open by holding a long-poll, by having a command queued, by having
  // a call in flight (the gap between receiving a command and posting its result), or by having
  // talked to the bridge within the last moments. Any other client is a tab that went away:
  // answering engine_unavailable beats queueing work for a dead page or starting a second engine.
  function clientIsLive(client) {
    if (client.poll) return true
    if (client.queue.length > 0) return true
    if (hasPendingFor(client.id)) return true
    return Date.now() - client.lastSeen < BRIDGE_CLIENT_GRACE_MS
  }

  function pruneClients() {
    const cutoff = Date.now() - BRIDGE_CLIENT_STALE_MS
    for (const [clientId, client] of [...clients]) {
      if (client.poll || client.queue.length > 0 || hasPendingFor(clientId)) continue
      if (client.lastSeen < cutoff) clients.delete(clientId)
    }
  }

  function pickClient() {
    let best = null
    for (const client of clients.values()) {
      if (!clientIsLive(client)) continue
      if (!best) { best = client; continue }
      const hasPoll = client.poll ? 1 : 0
      const bestHasPoll = best.poll ? 1 : 0
      if (hasPoll > bestHasPoll || (hasPoll === bestHasPoll && client.lastSeen > best.lastSeen)) best = client
    }
    return best
  }

  function execute(request, { timeoutMs = executeTimeoutMs, signal } = {}) {
    if (disposed) return Promise.resolve(engineUnavailable('DSH Web 桥已卸载：浏览器 EDA 工作台当前不可用。'))
    if (signal?.aborted) return Promise.resolve(engineUnavailable('EDA 工具调用在等待浏览器工作台之前已被取消。'))
    const client = pickClient()
    if (!client) return Promise.resolve(engineUnavailable())
    const base = asPlainObject(request) || {}
    const requestId = 'bridge-' + (++sequence)
    const command = { requestId, request: { ...base, id: base.id ?? ('bridge-' + sequence) } }
    return new Promise(resolve => {
      const entry = { clientId: client.id, resolve, timer: null, signal, onAbort: null }
      entry.timer = setTimeout(() => {
        settlePending(requestId, engineUnavailable(
          '浏览器 EDA 工作台在 ' + Math.round(timeoutMs / 1000) + ' 秒内没有返回结果：页面可能已关闭或 Worker 无响应。'))
      }, timeoutMs)
      if (typeof entry.timer?.unref === 'function') entry.timer.unref()
      if (signal) {
        entry.onAbort = () => settlePending(requestId, engineUnavailable('EDA 工具调用在等待浏览器工作台时被取消。'))
        signal.addEventListener('abort', entry.onAbort, { once: true })
      }
      pending.set(requestId, entry)
      touch(client)
      if (client.poll) endPoll(client, { ok: true, command })
      else client.queue.push(command)
    })
  }

  async function handlePoll(req, res) {
    const url = new URL(req.url ?? '/', 'http://autoeda.local')
    const clientId = url.searchParams.get('clientId') ?? ''
    if (!clientId || clientId.length > 200) {
      writeJson(res, 400, { ok: false, error: { code: 'invalid_client', message: 'clientId query parameter is required' } })
      return
    }
    if (disposed) {
      writeJson(res, 503, { ok: false, error: { code: 'bridge_disposed', message: 'autoeda bridge is not running' } })
      return
    }
    pruneClients()
    const client = clientFor(clientId)
    touch(client)
    if (client.poll) endPoll(client, { ok: true, command: null })
    const next = client.queue.shift()
    if (next) {
      writeJson(res, 200, { ok: true, command: next })
      return
    }
    const poll = { res, timer: null }
    client.poll = poll
    poll.timer = setTimeout(() => {
      if (client.poll === poll) {
        client.poll = null
        writeJson(res, 200, { ok: true, command: null })
      }
    }, pollTimeoutMs)
    if (typeof poll.timer?.unref === 'function') poll.timer.unref()
    const release = () => {
      if (poll.timer) clearTimeout(poll.timer)
      if (client.poll !== poll) return
      // The bridge never answered this poll, so the page closed or navigated away with it.
      client.poll = null
      if (res.writableEnded) return
      clients.delete(client.id)
      failClient(client.id, BRIDGE_CLIENT_GONE_MESSAGE)
    }
    res.on('close', release)
    res.on('error', release)
  }

  async function handleResult(req, res) {
    const body = await readJsonBody(req)
    const clientId = typeof body.clientId === 'string' ? body.clientId : ''
    const requestId = typeof body.requestId === 'string' ? body.requestId : ''
    if (clientId) {
      const client = clients.get(clientId)
      if (client) touch(client)
    }
    const entry = pending.get(requestId)
    if (!entry) {
      writeJson(res, 200, { ok: true, delivered: false, reason: 'unknown_request' })
      return
    }
    if (entry.clientId !== clientId) {
      writeJson(res, 200, { ok: true, delivered: false, reason: 'client_mismatch' })
      return
    }
    settlePending(requestId, normalizeBridgeOutcome(body.envelope, body.status))
    writeJson(res, 200, { ok: true, delivered: true })
  }

  async function handleUnregister(req, res) {
    const body = await readJsonBody(req)
    const clientId = typeof body.clientId === 'string' ? body.clientId : ''
    const client = clientId ? clients.get(clientId) : undefined
    if (client) {
      if (client.poll) endPoll(client, { ok: true, command: null })
      clients.delete(clientId)
    }
    if (clientId) {
      failClient(clientId, '浏览器 EDA 工作台页面已关闭，autoeda_engine.wasm Worker 已随页面终止；请重新打开 EDA 工作台后再调用 EDA 工具。')
    }
    writeJson(res, 200, { ok: true })
  }

  function stats() {
    let connectedClients = 0
    for (const client of clients.values()) if (client.poll) connectedClients++
    return { connectedClients, knownClients: clients.size, pendingRequests: pending.size }
  }

  function handleStatus(_req, res) {
    writeJson(res, 200, { ok: true, route: ENGINE_BRIDGE_ROUTE, ...stats() })
  }

  // Test-only hook: lets the headless-Chrome acceptance drive a real ctx.tools.execute() batch
  // without an LLM. Disabled unless AUTOEDA_E2E_TOKEN is set in the DSH process environment.
  async function handleE2ETool(req, res) {
    if (!e2eToken) {
      writeJson(res, 404, { ok: false, error: { code: 'not_found', message: 'the bridge test endpoint is disabled' } })
      return
    }
    const supplied = req.headers['x-autoeda-e2e-token']
    if (typeof supplied !== 'string' || supplied !== e2eToken) {
      writeJson(res, 403, { ok: false, error: { code: 'forbidden', message: 'invalid bridge test token' } })
      return
    }
    if (!tools || typeof tools.execute !== 'function') {
      writeJson(res, 503, { ok: false, error: { code: 'tools_unavailable', message: 'ctx.tools.execute is not available in this profile' } })
      return
    }
    const body = await readJsonBody(req)
    const name = typeof body.name === 'string' ? body.name : ''
    if (!name) {
      writeJson(res, 400, { ok: false, error: { code: 'invalid_body', message: 'name is required' } })
      return
    }
    const args = asPlainObject(body.arguments) || {}
    let outcome
    try {
      outcome = await tools.execute({
        calls: [{ type: 'tool-call', id: 'e2e-' + (++sequence), name, arguments: JSON.stringify(args) }],
        signal: AbortSignal.timeout(90_000),
      })
    } catch (error) {
      writeJson(res, 200, { ok: false, error: { code: 'tool_execute_failed', message: error?.message ?? String(error) } })
      return
    }
    writeJson(res, 200, { ok: true, outcome })
  }

  async function handle(req, res) {
    let pathname = ENGINE_BRIDGE_ROUTE
    try { pathname = new URL(req.url ?? '/', 'http://autoeda.local').pathname } catch { /* keep default */ }
    const subpath = pathname === ENGINE_BRIDGE_ROUTE
      ? ''
      : pathname.startsWith(ENGINE_BRIDGE_ROUTE + '/') ? pathname.slice(ENGINE_BRIDGE_ROUTE.length) : pathname
    const method = String(req.method ?? 'GET').toUpperCase()
    try {
      if (subpath === '/poll' && method === 'GET') { await handlePoll(req, res); return }
      if (subpath === '/result' && method === 'POST') { await handleResult(req, res); return }
      if (subpath === '/unregister' && method === 'POST') { await handleUnregister(req, res); return }
      if (subpath === '/status' && method === 'GET') { handleStatus(req, res); return }
      if (subpath === '/e2e/tool' && method === 'POST') { await handleE2ETool(req, res); return }
      writeJson(res, 404, { ok: false, error: { code: 'not_found', message: 'unknown autoeda bridge endpoint: ' + pathname } })
    } catch (error) {
      const status = error?.status === 413 ? 413 : error?.status === 400 ? 400 : 500
      const code = error?.status === 413 ? 'body_too_large' : error?.status === 400 ? 'invalid_body' : 'bridge_error'
      writeJson(res, status, { ok: false, error: { code, message: error?.message ?? String(error) } })
    }
  }

  function dispose() {
    if (disposed) return
    disposed = true
    for (const client of clients.values()) {
      if (client.poll) endPoll(client, { ok: false, error: { code: 'bridge_disposed', message: 'autoeda bridge is shutting down' } }, 503)
    }
    for (const requestId of [...pending.keys()]) {
      settlePending(requestId, engineUnavailable('DSH Web 桥已卸载：浏览器 EDA 工作台当前不可用。'))
    }
    clients.clear()
  }

  return { handle, execute, dispose, stats }
}

/**
 * Register the KiCad tools with a DSH profile context.
 * @param {object} ctx Cordis context with the injected `tools` and `workingDirectory` services.
 */
// Arrow function on purpose: Cordis treats a plain `function` declaration (one with a
// prototype) as a class constructor, which would discard the disposer returned below.
// Arrow/async functions are invoked as plain callbacks so Cordis collects that disposer
// and unregisters the tools when the plugin fiber unloads.
export const apply = (ctx) => {
  // Filled once DSH Web injects `webServer`: every EDA tool then goes through the browser bridge.
  const bridgeState = { current: null }
  const disposers = createTools(ctx, bridgeState).map(tool => ctx.tools.register(tool))
  // Web profiles add `webServer`; other profiles (and the unit-test fake) do not.
  // Keep `inject` unchanged so the five tools remain usable outside DSH Web.
  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], webCtx => {
      webCtx.effect(
        () => {
          const bridge = createEngineBridge({ tools: ctx.tools })
          bridgeState.current = bridge
          // Register the bridge first and keep the wasm resource route last: the resource route
          // stays the one the manifest/package tests observe.
          const disposeBridge = webCtx.webServer.register({
            kind: 'prefix',
            path: ENGINE_BRIDGE_ROUTE,
            auth: 'anonymous',
            handler: (req, res) => bridge.handle(req, res),
          })
          const disposeWasm = webCtx.webServer.register({
            kind: 'prefix',
            path: WASM_ROUTE,
            auth: 'anonymous',
            resource: serveWasmAsset,
          })
          return () => {
            try { if (typeof disposeBridge === 'function') disposeBridge() } catch { /* already disposed */ }
            try { if (typeof disposeWasm === 'function') disposeWasm() } catch { /* already disposed */ }
            bridge.dispose()
            if (bridgeState.current === bridge) bridgeState.current = null
          }
        },
        'autoeda: wasm assets route',
      )
      // Issue #18: explicit export into the local DSH session working directory.
      // An exact route wins over the prefix route above, so only POSTs to this
      // one path reach the filesystem-writing handler (no process is spawned).
      webCtx.effect(
        () => webCtx.webServer.register({
          kind: 'exact',
          path: EXPORT_ROUTE,
          auth: 'anonymous',
          handler: createSessionExportHandler(webCtx),
        }),
        'autoeda: session export route',
      )
    })
  }
  return () => {
    for (const dispose of disposers) {
      try { if (typeof dispose === 'function') dispose() } catch { /* already disposed */ }
    }
  }
}

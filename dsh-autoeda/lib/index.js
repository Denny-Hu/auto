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

/** Build the five tool definitions registered in `apply`. */
export function createTools(ctx) {
  const asRecord = value => (value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {})

  const doctor = {
    ...TOOL_SCHEMAS.kicad_doctor,
    description: TOOL_SCHEMAS.kicad_doctor.description + COMMON_DESCRIPTION_SUFFIX,
    name: 'kicad_doctor',
    output: OUTPUT,
    timeoutMs: TIMEOUTS.doctor,
    async execute(_args, exec) {
      return await runSidecar('doctor', {}, { signal: exec?.signal })
    },
  }

  const searchSymbols = {
    ...TOOL_SCHEMAS.kicad_search_symbols,
    description: TOOL_SCHEMAS.kicad_search_symbols.description + COMMON_DESCRIPTION_SUFFIX,
    name: 'kicad_search_symbols',
    output: OUTPUT,
    timeoutMs: TIMEOUTS.search_symbols,
    async execute(rawArgs, exec) {
      const args = asRecord(rawArgs)
      const cwd = await workingDirectoryOf(ctx, exec)
      return await runSidecar('search_symbols', {
        workdir: cwd, query: args.query, library: args.library, limit: args.limit,
      }, { signal: exec?.signal })
    },
  }

  const generateSchematic = {
    ...TOOL_SCHEMAS.kicad_generate_schematic,
    description: TOOL_SCHEMAS.kicad_generate_schematic.description + COMMON_DESCRIPTION_SUFFIX,
    name: 'kicad_generate_schematic',
    output: OUTPUT,
    timeoutMs: TIMEOUTS.generate,
    async execute(rawArgs, exec) {
      const args = asRecord(rawArgs)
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
    description: TOOL_SCHEMAS.kicad_validate_schematic.description + COMMON_DESCRIPTION_SUFFIX,
    name: 'kicad_validate_schematic',
    output: OUTPUT,
    timeoutMs: TIMEOUTS.validate,
    async execute(rawArgs, exec) {
      const args = asRecord(rawArgs)
      const cwd = await workingDirectoryOf(ctx, exec)
      return await runSidecar('validate', {
        workdir: cwd, schematic: args.schematic, severity: args.severity,
      }, { signal: exec?.signal })
    },
  }

  const exportSchematic = {
    ...TOOL_SCHEMAS.kicad_export_schematic,
    description: TOOL_SCHEMAS.kicad_export_schematic.description + COMMON_DESCRIPTION_SUFFIX,
    name: 'kicad_export_schematic',
    output: OUTPUT,
    timeoutMs: TIMEOUTS.export,
    async execute(rawArgs, exec) {
      const args = asRecord(rawArgs)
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
/**
 * Register the KiCad tools with a DSH profile context.
 * @param {object} ctx Cordis context with the injected `tools` and `workingDirectory` services.
 */
// Arrow function on purpose: Cordis treats a plain `function` declaration (one with a
// prototype) as a class constructor, which would discard the disposer returned below.
// Arrow/async functions are invoked as plain callbacks so Cordis collects that disposer
// and unregisters the tools when the plugin fiber unloads.
export const apply = (ctx) => {
  const disposers = createTools(ctx).map(tool => ctx.tools.register(tool))
  // Web profiles add `webServer`; other profiles (and the unit-test fake) do not.
  // Keep `inject` unchanged so the five tools remain usable outside DSH Web.
  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], webCtx => {
      webCtx.effect(
        () => webCtx.webServer.register({
          kind: 'prefix',
          path: WASM_ROUTE,
          auth: 'anonymous',
          resource: serveWasmAsset,
        }),
        'autoeda: wasm assets route',
      )
    })
  }
  return () => {
    for (const dispose of disposers) {
      try { if (typeof dispose === 'function') dispose() } catch { /* already disposed */ }
    }
  }
}

/**
 * Host-side export endpoint for the AutoEDA OPFS workbench (issue #18).
 *
 * `POST /autoeda-wasm/session-export` accepts the export bundle the browser
 * built from its OPFS state and writes it as a new JSON file inside the DSH
 * session working directory:
 *
 *   <session cwd>/autoeda-opfs-exports/<designId>-<sessionId>/bundle-<stamp>-<nonce>.json
 *
 * Properties this handler keeps:
 *   - no process is spawned (no child_process / python / kicad-cli) — the glue
 *     only validates JSON and writes one file with node:fs;
 *   - the browser never supplies a path: ids are validated, directory names are
 *     sanitized and every resolved target is checked to stay inside the export
 *     directory;
 *   - the session working directory is resolved through DSH's own session and
 *     sandbox services (mirroring `dsh-api-workspace-files/src/scope-auth.ts`),
 *     and only local (non exec-host) sessions may receive an export;
 *   - the bundle carries a SHA-256 checksum over its canonical JSON body; a
 *     mismatched or malformed bundle is rejected with 400 before any write;
 *   - writes go through a unique `.tmp-*` file, are read back and verified, and
 *     are then renamed onto a fresh, never-reused file name, so an earlier
 *     export can never be overwritten or torn.
 */
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

/** Schema id + version of the export bundle produced by the workbench. */
export const EXPORT_SCHEMA = 'autoeda.export/v1'
export const EXPORT_SCHEMA_VERSION = 1
/** Directory (inside the session working directory) that receives exports. */
export const EXPORT_DIR = 'autoeda-opfs-exports'
/** Upper bound for one bundle body; the workbench documents are far smaller. */
export const MAX_BODY_BYTES = 2 * 1024 * 1024
/** Route registered on the DSH web server (exact match, wins over the prefix route). */
export const EXPORT_ROUTE = '/autoeda-wasm/session-export'

const ID_PATTERN = /^[A-Za-z0-9._-]{1,96}$/
const CHECKSUM_PATTERN = /^[0-9a-f]{64}$/
const MAX_SEGMENTS = 4096
const MAX_TIMELINE = 8192

/** Deterministic JSON (sorted keys, undefined dropped) — must match the browser copy. */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']'
  const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort()
  return '{' + keys.map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}'
}

function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex')
}

/** SHA-256 over the canonical JSON body of a bundle (everything except `checksum`). */
export function bundleChecksum(bundle) {
  const body = { ...bundle }
  delete body.checksum
  return sha256Hex(Buffer.from(canonicalJson(body), 'utf8'))
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isSafeId(value) {
  return typeof value === 'string' && ID_PATTERN.test(value) && value !== '.' && value !== '..'
}

function sanitizeSegment(value) {
  const cleaned = String(value).replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '_').slice(0, 96)
  return cleaned.length > 0 ? cleaned : 'x'
}

function isInside(parent, child) {
  const relative = path.relative(parent, child)
  return relative.length > 0 && !relative.startsWith('..') && !path.isAbsolute(relative)
}

function response(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(Buffer.byteLength(body)),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extraHeaders,
  })
  res.end(body)
}

function failure(res, status, code, message, extraHeaders = {}) {
  response(res, status, { ok: false, error: { code, message } }, extraHeaders)
}

/**
 * Validate the structured body of an export request.
 * @returns {{ ok: true, sessionId: string, designId: string, bundle: object, bytes: Buffer, sha256: string }
 *   | { ok: false, status: number, code: string, message: string }}
 */
export function validateExportRequest(body) {
  if (!isPlainObject(body)) return { ok: false, status: 400, code: 'export/bad-request', message: 'Body must be a JSON object' }
  const { sessionId, designId, bundle } = body
  if (!isSafeId(sessionId)) return { ok: false, status: 400, code: 'export/bad-session-id', message: 'sessionId must match [A-Za-z0-9._-]{1,96}' }
  if (!isSafeId(designId)) return { ok: false, status: 400, code: 'export/bad-design-id', message: 'designId must match [A-Za-z0-9._-]{1,96}' }
  if (!isPlainObject(bundle)) return { ok: false, status: 400, code: 'export/bad-bundle', message: 'bundle must be a JSON object' }
  if (bundle.schema !== EXPORT_SCHEMA || bundle.schemaVersion !== EXPORT_SCHEMA_VERSION) {
    return { ok: false, status: 400, code: 'export/bad-schema', message: 'bundle.schema must be ' + EXPORT_SCHEMA + ' version ' + EXPORT_SCHEMA_VERSION }
  }
  if (bundle.designId !== designId) return { ok: false, status: 400, code: 'export/bad-bundle', message: 'bundle.designId does not match designId' }
  if (bundle.sessionId !== sessionId) return { ok: false, status: 400, code: 'export/bad-bundle', message: 'bundle.sessionId does not match sessionId' }
  if (typeof bundle.exportedAt !== 'string' || bundle.exportedAt.length === 0 || bundle.exportedAt.length > 64) {
    return { ok: false, status: 400, code: 'export/bad-bundle', message: 'bundle.exportedAt must be an ISO timestamp string' }
  }
  if (!isPlainObject(bundle.document)) return { ok: false, status: 400, code: 'export/bad-bundle', message: 'bundle.document must be an object' }
  if (!Array.isArray(bundle.segments) || bundle.segments.length > MAX_SEGMENTS) {
    return { ok: false, status: 400, code: 'export/bad-bundle', message: 'bundle.segments must be an array of segments' }
  }
  for (const segment of bundle.segments) {
    if (!isPlainObject(segment)) return { ok: false, status: 400, code: 'export/bad-bundle', message: 'bundle.segments entries must be objects' }
    for (const key of ['x1', 'y1', 'x2', 'y2']) {
      if (typeof segment[key] !== 'number' || !Number.isFinite(segment[key])) {
        return { ok: false, status: 400, code: 'export/bad-bundle', message: 'bundle.segments entries need finite ' + key }
      }
    }
  }
  if (!Array.isArray(bundle.timeline) || bundle.timeline.length > MAX_TIMELINE) {
    return { ok: false, status: 400, code: 'export/bad-bundle', message: 'bundle.timeline must be an array' }
  }
  if (!bundle.timeline.every((entry) => isPlainObject(entry))) {
    return { ok: false, status: 400, code: 'export/bad-bundle', message: 'bundle.timeline entries must be objects' }
  }
  if (bundle.currentSnapshot !== null && bundle.currentSnapshot !== undefined && !isPlainObject(bundle.currentSnapshot)) {
    return { ok: false, status: 400, code: 'export/bad-bundle', message: 'bundle.currentSnapshot must be an object or null' }
  }
  if (typeof bundle.checksum !== 'string' || !CHECKSUM_PATTERN.test(bundle.checksum)) {
    return { ok: false, status: 400, code: 'export/bad-checksum', message: 'bundle.checksum must be a lowercase SHA-256 hex digest' }
  }
  if (bundleChecksum(bundle) !== bundle.checksum) {
    return { ok: false, status: 400, code: 'export/checksum-mismatch', message: 'bundle.checksum does not match the canonical JSON body' }
  }
  const text = JSON.stringify(bundle, null, 2) + '\n'
  const bytes = Buffer.from(text, 'utf8')
  return { ok: true, sessionId, designId, bundle, bytes, sha256: sha256Hex(bytes) }
}

function service(ctx, name) {
  if (!ctx) return undefined
  try {
    if (typeof ctx.get === 'function') {
      const value = ctx.get(name, false)
      if (value !== undefined) return value
    }
  } catch { /* not injected on this context */ }
  try {
    return ctx[name]
  } catch {
    return undefined
  }
}

function rootBinding(localRoot, host) {
  if (host == null) return { host: { kind: 'local' }, rootDir: localRoot }
  return { host: { kind: 'exec-host', id: host.id }, rootDir: host.cwd }
}

function verifiedSnapshot(snapshot, eventCount) {
  if (!snapshot || typeof snapshot !== 'object' || !isPlainObject(snapshot.values) || !isPlainObject(snapshot.meta)) return false
  return ['workingDirectory', 'workingDirectoryHost'].every((key) => {
    const meta = snapshot.meta[key]
    const seq = meta && typeof meta.seq === 'number' ? meta.seq : snapshot.asOfSeq
    return Object.prototype.hasOwnProperty.call(snapshot.values, key) && meta?.error !== true &&
      typeof seq === 'number' && seq >= eventCount - 1
  })
}

function localBindingOrRefuse(binding) {
  if (binding.host.kind !== 'local') {
    return { ok: false, status: 403, code: 'export/remote-session', message: 'Only local DSH session working directories can receive exports' }
  }
  if (typeof binding.rootDir !== 'string' || binding.rootDir.length === 0) {
    return { ok: false, status: 503, code: 'export/host-unavailable', message: 'Session working directory is unavailable' }
  }
  return { ok: true, rootDir: binding.rootDir }
}

/**
 * Resolve the local working directory of one DSH session without activating it.
 * Mirrors `sessionRootOf` in `dsh-api-workspace-files/src/scope-auth.ts`.
 * @returns {Promise<{ ok: true, rootDir: string } | { ok: false, status: number, code: string, message: string }>}
 */
export async function resolveSessionCwd(ctx, sessionId) {
  const sessions = service(ctx, 'sessions')
  const sandboxPolicy = service(ctx, 'sandboxPolicy')
  const live = sessions && typeof sessions.get === 'function' ? sessions.get(sessionId) : undefined
  if (live !== undefined) {
    if (!sandboxPolicy || typeof sandboxPolicy.resolve !== 'function') {
      return { ok: false, status: 503, code: 'export/host-unavailable', message: 'sandboxPolicy is not available' }
    }
    const workspaceRoot = sandboxPolicy.resolve({ session: live }).workspaceRoot
    const workingDirectory = service(ctx, 'workingDirectory')
    if (workingDirectory && typeof workingDirectory.host === 'function') {
      return localBindingOrRefuse(rootBinding(workspaceRoot, workingDirectory.host(live)))
    }
    if (live.seq === 0) return localBindingOrRefuse(rootBinding(workspaceRoot, null))
    return { ok: false, status: 403, code: 'export/host-unavailable', message: 'Session execution host could not be verified' }
  }

  const persistence = service(ctx, 'sessionPersistence')
  if (!persistence || typeof persistence.stat !== 'function') {
    return { ok: false, status: 404, code: 'export/unknown-session', message: 'Session not found: ' + sessionId }
  }
  let stored
  try {
    stored = await persistence.stat(sessionId)
  } catch {
    stored = undefined
  }
  if (stored === undefined) {
    return { ok: false, status: 404, code: 'export/unknown-session', message: 'Session not found: ' + sessionId }
  }
  const fallbackRoot = stored.header?.cwd ?? (sandboxPolicy && sandboxPolicy.workspaceRoot)
  if (typeof fallbackRoot !== 'string' || fallbackRoot.length === 0) {
    return { ok: false, status: 503, code: 'export/host-unavailable', message: 'Session working directory is unavailable' }
  }
  if (stored.eventCount === 0) return localBindingOrRefuse(rootBinding(fallbackRoot, null))

  if (typeof stored.eventCount === 'number') {
    const projections = service(ctx, 'sessionProjections')
    const cached = projections && typeof projections.getProjectionsFromCache === 'function'
      ? projections.getProjectionsFromCache(stored.header, ['workingDirectory', 'workingDirectoryHost'])
      : undefined
    if (cached !== undefined && verifiedSnapshot(cached, stored.eventCount)) {
      return localBindingOrRefuse(rootBinding(cached.values.workingDirectory ?? fallbackRoot, cached.values.workingDirectoryHost))
    }
  }

  const query = service(ctx, 'sessionQuery')
  if (query && typeof query.observeSession === 'function') {
    let observation
    try {
      observation = await query.observeSession(sessionId, {})
      const snapshot = observation.projections
      if (snapshot !== undefined && verifiedSnapshot(snapshot, observation.cursor + 1)) {
        const root = snapshot.values.workingDirectory ?? observation.header?.cwd ?? fallbackRoot
        return localBindingOrRefuse(rootBinding(root, snapshot.values.workingDirectoryHost))
      }
    } catch { /* unreadable observation cannot grant access */ } finally {
      try {
        if (observation && typeof observation[Symbol.asyncDispose] === 'function') await observation[Symbol.asyncDispose]()
        else if (observation && typeof observation[Symbol.dispose] === 'function') observation[Symbol.dispose]()
      } catch { /* already released */ }
    }
  }
  return { ok: false, status: 403, code: 'export/host-unavailable', message: 'Session execution host could not be verified' }
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'])
    if (Number.isFinite(declared) && declared > limit) {
      req.resume()
      reject(Object.assign(new Error('Body exceeds ' + limit + ' bytes'), { status: 413 }))
      return
    }
    const chunks = []
    let total = 0
    let settled = false
    const fail = (error) => {
      if (settled) return
      settled = true
      reject(error)
    }
    req.on('data', (chunk) => {
      if (settled) return
      total += chunk.length
      if (total > limit) {
        req.resume()
        fail(Object.assign(new Error('Body exceeds ' + limit + ' bytes'), { status: 413 }))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (settled) return
      settled = true
      resolve(Buffer.concat(chunks))
    })
    req.on('error', fail)
    req.on('aborted', () => fail(Object.assign(new Error('Request aborted'), { status: 400 })))
  })
}

function originAllowed(req) {
  const origin = req.headers.origin
  if (typeof origin !== 'string' || origin.length === 0) return true
  const host = req.headers.host
  if (typeof host !== 'string' || host.length === 0) return false
  const value = origin.toLowerCase()
  return value === ('http://' + host).toLowerCase() || value === ('https://' + host).toLowerCase()
}

async function handleExport(ctx, req, res) {
  const method = String(req.method || 'GET').toUpperCase()
  if (method !== 'POST') {
    failure(res, 405, 'export/method-not-allowed', 'Use POST', { allow: 'POST' })
    return
  }
  const contentType = String(req.headers['content-type'] || '').toLowerCase()
  if (contentType.split(';')[0].trim() !== 'application/json') {
    failure(res, 415, 'export/unsupported-media-type', 'Content-Type must be application/json')
    req.resume()
    return
  }
  if (!originAllowed(req)) {
    failure(res, 403, 'export/cross-origin', 'Cross-origin exports are not allowed')
    req.resume()
    return
  }
  let raw
  try {
    raw = await readBody(req, MAX_BODY_BYTES)
  } catch (error) {
    failure(res, error.status || 400, error.status === 413 ? 'export/too-large' : 'export/bad-request', error.message)
    return
  }
  let parsed
  try {
    parsed = JSON.parse(raw.toString('utf8'))
  } catch {
    failure(res, 400, 'export/invalid-json', 'Body is not valid JSON')
    return
  }
  const checked = validateExportRequest(parsed)
  if (!checked.ok) {
    failure(res, checked.status, checked.code, checked.message)
    return
  }
  const resolved = await resolveSessionCwd(ctx, checked.sessionId)
  if (!resolved.ok) {
    failure(res, resolved.status, resolved.code, resolved.message)
    return
  }

  const exportRoot = path.resolve(resolved.rootDir, EXPORT_DIR)
  const bundleDir = path.resolve(exportRoot, sanitizeSegment(checked.designId) + '-' + sanitizeSegment(checked.sessionId))
  if (!isInside(exportRoot, bundleDir)) {
    failure(res, 400, 'export/bad-path', 'Refusing an export directory outside ' + EXPORT_DIR)
    return
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const nonce = randomBytes(6).toString('hex')
  const fileName = 'bundle-' + stamp + '-' + nonce + '.json'
  const finalPath = path.resolve(bundleDir, fileName)
  if (!isInside(bundleDir, finalPath)) {
    failure(res, 400, 'export/bad-path', 'Refusing an export file outside the export directory')
    return
  }
  const tmpPath = path.resolve(bundleDir, '.tmp-' + fileName + '-' + process.pid + '.part')
  try {
    await mkdir(bundleDir, { recursive: true })
    await writeFile(tmpPath, checked.bytes, { flag: 'wx' })
    const readback = await readFile(tmpPath)
    if (readback.length !== checked.bytes.length || sha256Hex(readback) !== checked.sha256) {
      throw Object.assign(new Error('Export read-back verification failed'), { status: 500, code: 'export/verify-failed' })
    }
    // The final name carries a timestamp and random nonce and is created with
    // rename onto a name that does not exist, so earlier exports stay intact.
    await rename(tmpPath, finalPath)
  } catch (error) {
    try { await rm(tmpPath, { force: true }) } catch { /* best effort */ }
    failure(res, error.status || 500, error.code || 'export/write-failed', String(error?.message || error))
    return
  }

  const relativePath = [EXPORT_DIR, path.basename(bundleDir), fileName].join('/')
  response(res, 200, {
    ok: true,
    schema: EXPORT_SCHEMA,
    schemaVersion: EXPORT_SCHEMA_VERSION,
    designId: checked.designId,
    sessionId: checked.sessionId,
    fileName,
    relativePath,
    bytes: checked.bytes.length,
    sha256: checked.sha256,
    bundleChecksum: checked.bundle.checksum,
    createdAt: new Date().toISOString(),
  })
}

/**
 * Build the raw Node request handler registered on the DSH web server.
 * @param {object} ctx Cordis context (the webServer-injected context is fine).
 */
export function createSessionExportHandler(ctx) {
  return async function handleAutoedaSessionExport(req, res) {
    try {
      await handleExport(ctx, req, res)
    } catch (error) {
      if (!res.headersSent) failure(res, 500, 'export/internal', String(error?.message || error))
      else { try { res.end() } catch { /* already closed */ } }
    }
  }
}

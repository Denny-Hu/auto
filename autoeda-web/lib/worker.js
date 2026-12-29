// DSH-hosted autoeda worker: KiCad sexpr + kimath geometry (kicad_wasm.js) and
// the autoeda_engine command bus (autoeda_engine.wasm, which embeds KiCad's
// KIGFX::OPENGL_GAL running on a WebGL2 OffscreenCanvas).
//
// The React workbench transfers the #autoeda-scene canvas with
// HTMLCanvasElement.transferControlToOffscreen() and sends it to this worker
// through `gal.attach`. From then on the engine owns the GL context and every
// draw/readback/state query runs here (ADR 0005: single source of truth in the
// worker). Outer messages keep { id, cmd, ...payload }; messages flagged
// `noReply` (high-frequency pointermove / wheel / resize) are never answered.
//
// Issue #18 adds a same-origin OPFS persistence layer (working copy + stage
// snapshots + stage log) that is dispatched BEFORE the WASM modules load, so
// restoring or inspecting persisted state never instantiates an engine.

let modulePromise = null;
let engineModulePromise = null;
let galCanvas = null;

async function getModule() {
  if (!modulePromise) {
    importScripts('./kicad_wasm.js');
    // The worker script lives in web/, the WASM artifacts in dist/ - tell Emscripten
    // where to fetch kicad_wasm.wasm from (default would be relative to worker.js).
    modulePromise = self.createKicadWasm({
      locateFile: (file) => new URL('./' + file, self.location.href).href,
    });
  }
  return modulePromise;
}

async function getEngineModule() {
  if (!engineModulePromise) {
    if (typeof self.createAutoedaEngine !== 'function') {
      importScripts('./autoeda_engine.js');
    }
    engineModulePromise = self.createAutoedaEngine({
      locateFile: (file) => new URL('./' + file, self.location.href).href,
    });
  }
  return engineModulePromise;
}

// The engine's WebGL2 context is created on the transferred OffscreenCanvas;
// its drawing buffer must match the requested width/height before gal.init or
// gal.resize lays out the GAL viewport and reallocates the render targets.
function sizeGalCanvas(msg) {
  const canvas = galCanvas || self.__autoedaGalCanvas;
  const request = msg && msg.request;

  if (!canvas || !request || typeof request !== 'object') return;
  if (request.cmd !== 'gal.init' && request.cmd !== 'gal.resize') return;

  const width = Math.round(Number(request.width));
  const height = Math.round(Number(request.height));

  if (Number.isFinite(width) && width >= 2 && canvas.width !== width) canvas.width = width;
  if (Number.isFinite(height) && height >= 2 && canvas.height !== height) canvas.height = height;
}

const handlers = {
  ping(mod) {
    return { pong: true, version: mod.ccall('kw_wasm_version', 'string', [], []) };
  },

  'geometry.selftest'(mod) {
    return JSON.parse(mod.ccall('kw_geometry_selftest_json', 'string', [], []));
  },

  'geometry.segIntersect'(mod, msg) {
    const keys = ['ax', 'ay', 'bx', 'by', 'cx', 'cy', 'dx', 'dy'];
    const args = keys.map((key) => Number(msg[key]) | 0);
    return JSON.parse(mod.ccall(
      'kw_geometry_seg_intersect_json',
      'string',
      ['number', 'number', 'number', 'number', 'number', 'number', 'number', 'number'],
      args,
    ));
  },

  'geometry.segDistance'(mod, msg) {
    const keys = ['ax', 'ay', 'bx', 'by', 'cx', 'cy', 'dx', 'dy'];
    const args = keys.map((key) => Number(msg[key]) | 0);
    return JSON.parse(mod.ccall(
      'kw_geometry_seg_distance_json',
      'string',
      ['number', 'number', 'number', 'number', 'number', 'number', 'number', 'number'],
      args,
    ));
  },

  'geometry.rotate'(mod, msg) {
    return JSON.parse(mod.ccall(
      'kw_geometry_rotate_json',
      'string',
      ['number', 'number', 'number'],
      [Number(msg.x) | 0, Number(msg.y) | 0, Number(msg.degrees)],
    ));
  },

  'geometry.arcCenter'(mod, msg) {
    return JSON.parse(mod.ccall(
      'kw_geometry_arc_center_json',
      'string',
      ['number', 'number', 'number', 'number', 'number', 'number'],
      [Number(msg.sx) | 0, Number(msg.sy) | 0, Number(msg.mx) | 0, Number(msg.my) | 0,
       Number(msg.ex) | 0, Number(msg.ey) | 0],
    ));
  },
  // Receive the OffscreenCanvas transferred by the React workbench. The GL
  // context is not created here: the real KIGFX::OPENGL_GAL constructor does
  // that during gal.init and resolves `#autoeda-gal` through GL.offscreenCanvases.
  'gal.attach'(mod, msg) {
    const canvas = msg.canvas;

    if (!canvas || typeof canvas.getContext !== 'function') {
      throw new Error('gal.attach requires an OffscreenCanvas transferred from the main thread');
    }

    const width = Math.max(2, Math.round(Number(msg.width) || canvas.width || 2));
    const height = Math.max(2, Math.round(Number(msg.height) || canvas.height || 2));
    canvas.width = width;
    canvas.height = height;
    galCanvas = canvas;
    self.__autoedaGalCanvas = canvas;
    return { attached: true, width, height };
  },

  async 'engine.command'(mod, msg) {
    const engine = await getEngineModule();
    const request = msg.request === undefined ? {} : msg.request;

    sizeGalCanvas(msg);
    const text = typeof request === 'string' ? request : JSON.stringify(request);
    return JSON.parse(engine.ccall('ae_command_json', 'string', ['string'], [text]));
  },

  'sexpr.parse'(mod, msg) {
    const handle = mod.ccall('kw_sexpr_parse', 'number', ['string'], [msg.text]);

    if (!handle) {
      return { ok: false, error: mod.ccall('kw_sexpr_last_error', 'string', [], []) };
    }

    const stats = JSON.parse(mod.ccall('kw_sexpr_stats_json', 'string', ['number'], [handle]));
    const dump = msg.withDump === false
      ? null
      : mod.ccall('kw_sexpr_dump', 'string', ['number'], [handle]);

    mod.ccall('kw_sexpr_release', null, ['number'], [handle]);
    return { ok: true, stats, dump };
  },
};

// ---------------------------------------------------------------------------
// OPFS persistence (issue #18)
//
// Layout (all under the same-origin OPFS root of navigator.storage.getDirectory):
//
//   autoeda-opfs/v1/designs/<design>/sessions/<session>/
//       working-copy.json                    mutable working copy (atomic replace)
//       current.json                         snapshot pointer (atomic replace)
//       snapshots/snapshot-000001.json       immutable, checksummed snapshots
//       snapshots/snapshot-000002.json
//       stages/entry-000001.json             append-only stage log entries
//
// Every record carries a schema + schemaVersion + SHA-256 checksum over its
// canonical JSON body. Writes go to a `.tmp-*` file first, are read back and
// verified, then atomically renamed over the target with FileSystemFileHandle
// .move(). Snapshot files are never overwritten (their sequence keeps growing),
// so a failed/torn write can only ever lose the new snapshot: the previous
// complete snapshot and the pointer to it stay intact.
// ---------------------------------------------------------------------------

const OPFS_SCHEMA = 'autoeda.opfs/v1';
const OPFS_VERSION = 1;
const OPFS_TMP_PREFIX = '.tmp-';
const OPFS_MAX_TEXT = 2 * 1024 * 1024;

function opfsSegment(value, fallback) {
  const raw = typeof value === 'string' ? value.trim() : '';
  const safe = raw.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '_').slice(0, 96);
  return safe.length > 0 ? safe : fallback;
}

function opfsNamespaceParts(designId, sessionId) {
  return [
    'autoeda-opfs', 'v1', 'designs', opfsSegment(designId, 'design'),
    'sessions', opfsSegment(sessionId, 'session'),
  ];
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
  return '{' + keys.map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function sealRecord(record) {
  const body = Object.assign({}, record);
  delete body.checksum;
  return Object.assign(body, { checksum: await sha256Hex(canonicalJson(body)) });
}

async function recordChecksumValid(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return false;
  if (record.schema !== OPFS_SCHEMA || record.schemaVersion !== OPFS_VERSION) return false;
  if (typeof record.checksum !== 'string') return false;
  const body = Object.assign({}, record);
  delete body.checksum;
  return record.checksum === await sha256Hex(canonicalJson(body));
}

function opfsStorage() {
  const storage = self.navigator && self.navigator.storage;
  return storage && typeof storage.getDirectory === 'function' ? storage : null;
}

function isNotFound(error) {
  return Boolean(error) && (error.name === 'NotFoundError' || error.name === 'TypeMismatchError');
}

async function opfsNamespace(designId, sessionId, create) {
  const storage = opfsStorage();
  if (!storage) throw new Error('OPFS unavailable: navigator.storage.getDirectory is not supported');
  const parts = opfsNamespaceParts(designId, sessionId);
  let dir = await storage.getDirectory();
  for (const part of parts) {
    dir = await dir.getDirectoryHandle(part, { create: Boolean(create) });
  }
  return { dir, namespace: parts.join('/'), designKey: parts[3], sessionKey: parts[5] };
}

async function optionalDirectory(dir, name) {
  try {
    return await dir.getDirectoryHandle(name, { create: false });
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

async function readTextFile(dir, name) {
  try {
    const handle = await dir.getFileHandle(name, { create: false });
    const file = await handle.getFile();
    return await file.text();
  } catch (error) {
    if (error && error.name === 'NotFoundError') return null;
    throw error;
  }
}

async function readSealed(dir, name) {
  const text = await readTextFile(dir, name);
  if (text === null) return { record: null, missing: true };
  if (text.length > OPFS_MAX_TEXT) return { record: null, corrupted: name + ': record too large' };
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { record: null, corrupted: name + ': invalid JSON' };
  }
  if (!await recordChecksumValid(parsed)) {
    return { record: null, corrupted: name + ': checksum mismatch' };
  }
  return { record: parsed };
}

/**
 * Temp file -> read-back verify -> atomic rename (`move`) into place.
 * The target is only replaced after the new bytes are complete and verified;
 * on any failure the temp file is removed and the previous target is untouched.
 */
let opfsWriteCounter = 0;

async function writeTextAtomic(dir, name, text) {
  if (text.length > OPFS_MAX_TEXT) throw new Error('OPFS record exceeds ' + OPFS_MAX_TEXT + ' bytes');
  const nonce = (opfsWriteCounter++).toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  const tmpName = OPFS_TMP_PREFIX + name + '-' + nonce + '.part';
  const tmpHandle = await dir.getFileHandle(tmpName, { create: true });
  try {
    const writable = await tmpHandle.createWritable();
    await writable.write(text);
    await writable.close();
    const readback = await (await tmpHandle.getFile()).text();
    if (readback !== text) throw new Error('OPFS read-back verification failed for ' + name);
    if (typeof tmpHandle.move !== 'function') {
      throw new Error('OPFS atomic rename (FileSystemFileHandle.move) is not supported by this browser');
    }
    await tmpHandle.move(dir, name);
    return { name, bytes: new TextEncoder().encode(text).length };
  } catch (error) {
    try { await dir.removeEntry(tmpName); } catch (ignored) { /* best effort */ }
    throw error;
  }
}

function sanitizeDocument(document) {
  const doc = document && typeof document === 'object' ? document : {};
  return {
    title: typeof doc.title === 'string' ? doc.title : '',
    date: typeof doc.date === 'string' ? doc.date : '',
    revision: typeof doc.revision === 'string' ? doc.revision : '',
    company: typeof doc.company === 'string' ? doc.company : '',
    comments: Array.isArray(doc.comments) ? doc.comments.map((item) => String(item)) : [],
    paper: typeof doc.paper === 'string' ? doc.paper : 'A4',
    portrait: doc.portrait === true,
  };
}

function sanitizeSegments(segments) {
  if (!Array.isArray(segments)) return [];
  const out = [];
  for (const item of segments) {
    if (!item || typeof item !== 'object') continue;
    const x1 = Number(item.x1);
    const y1 = Number(item.y1);
    const x2 = Number(item.x2);
    const y2 = Number(item.y2);
    if (![x1, y1, x2, y2].every((value) => Number.isFinite(value))) continue;
    out.push({
      name: typeof item.name === 'string' ? item.name : '',
      color: typeof item.color === 'string' ? item.color : '#58d8ff',
      x1, y1, x2, y2,
    });
  }
  return out;
}

function sanitizePayload(payload) {
  const source = payload && typeof payload === 'object' ? payload : {};
  return { document: sanitizeDocument(source.document), segments: sanitizeSegments(source.segments) };
}

function snapshotMeta(record) {
  return {
    seq: record.seq,
    file: record.file,
    checksum: record.checksum,
    createdAt: record.createdAt,
    label: record.label || '',
    stageId: record.stageId || '',
    stageName: record.stageName || '',
  };
}

function stageMeta(record) {
  return {
    seq: record.seq,
    stageId: record.stageId,
    stageName: record.stageName,
    note: record.note,
    snapshotSeq: record.snapshotSeq === undefined ? null : record.snapshotSeq,
    at: record.at,
    checksum: record.checksum,
  };
}

async function readSnapshotIndex(snapshotsDir, corrupted) {
  const names = [];
  for await (const name of snapshotsDir.keys()) {
    const match = /^snapshot-(\d+)\.json$/.exec(name);
    if (match) names.push({ name, seq: Number(match[1]) });
  }
  names.sort((left, right) => right.seq - left.seq);
  const records = [];
  for (const item of names) {
    const read = await readSealed(snapshotsDir, item.name);
    if (read.corrupted) { corrupted.push(read.corrupted); continue; }
    const record = read.record;
    if (!record || record.kind !== 'snapshot' || record.seq !== item.seq || !record.payload) {
      corrupted.push(item.name + ': unexpected snapshot record');
      continue;
    }
    records.push(Object.assign({ file: item.name }, record));
  }
  return records;
}

async function readTimeline(stagesDir, corrupted) {
  const names = [];
  for await (const name of stagesDir.keys()) {
    const match = /^entry-(\d+)\.json$/.exec(name);
    if (match) names.push({ name, seq: Number(match[1]) });
  }
  names.sort((left, right) => left.seq - right.seq);
  const entries = [];
  for (const item of names) {
    const read = await readSealed(stagesDir, item.name);
    if (read.corrupted) { if (corrupted) corrupted.push(read.corrupted); continue; }
    const record = read.record;
    if (!record || record.kind !== 'stage-entry' || record.seq !== item.seq) {
      if (corrupted) corrupted.push(item.name + ': unexpected stage record');
      continue;
    }
    entries.push(record);
  }
  return entries;
}

async function maxExistingSeq(dir, pattern) {
  let max = 0;
  for await (const name of dir.keys()) {
    const match = pattern.exec(name);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return max;
}

const opfsHandlers = {
  async 'opfs.status'() {
    const storage = opfsStorage();
    let persisted = null;
    let estimate = null;
    if (storage) {
      try { if (typeof storage.persisted === 'function') persisted = await storage.persisted(); } catch (ignored) { /* optional */ }
      try {
        if (typeof storage.estimate === 'function') {
          const value = await storage.estimate();
          estimate = { usage: value.usage || 0, quota: value.quota || 0 };
        }
      } catch (ignored) { /* optional */ }
    }
    return {
      available: Boolean(storage),
      persisted,
      estimate,
      schema: OPFS_SCHEMA,
      schemaVersion: OPFS_VERSION,
      error: storage ? null : 'navigator.storage.getDirectory is not available',
    };
  },

  async 'opfs.load'(msg) {
    const parts = opfsNamespaceParts(msg.designId, msg.sessionId);
    const base = {
      available: Boolean(opfsStorage()),
      exists: false,
      namespace: parts.join('/'),
      designKey: parts[3],
      sessionKey: parts[5],
      workingCopy: null,
      current: null,
      pointer: null,
      snapshots: [],
      timeline: [],
      corrupted: [],
      recoveredFrom: 'fresh',
    };
    if (!base.available) return Object.assign(base, { recoveredFrom: 'unavailable', error: 'OPFS unavailable' });

    let ns;
    try {
      ns = await opfsNamespace(msg.designId, msg.sessionId, false);
    } catch (error) {
      if (isNotFound(error)) return base;
      throw error;
    }

    const corrupted = [];
    let workingCopy = null;
    const wc = await readSealed(ns.dir, 'working-copy.json');
    if (wc.corrupted) corrupted.push(wc.corrupted);
    if (wc.record && wc.record.kind === 'working-copy' && wc.record.payload) workingCopy = wc.record;

    const pointerRead = await readSealed(ns.dir, 'current.json');
    if (pointerRead.corrupted) corrupted.push(pointerRead.corrupted);
    const pointer = pointerRead.record && pointerRead.record.kind === 'current' ? pointerRead.record : null;

    const snapshotsDir = await optionalDirectory(ns.dir, 'snapshots');
    const snapshots = snapshotsDir ? await readSnapshotIndex(snapshotsDir, corrupted) : [];

    let current = null;
    let recoveredFrom = 'fresh';
    if (pointer) {
      const match = snapshots.find((item) =>
        item.seq === pointer.seq && item.checksum === pointer.snapshotChecksum && item.file === pointer.file);
      if (match) {
        current = match;
        recoveredFrom = 'current';
      } else {
        corrupted.push('current.json: target snapshot missing or checksum mismatch');
      }
    }
    if (!current && snapshots.length > 0) {
      current = snapshots[0];
      recoveredFrom = pointer ? 'fallback-snapshot' : 'scan';
    }
    if (!current && workingCopy) recoveredFrom = 'working-copy';

    const stagesDir = await optionalDirectory(ns.dir, 'stages');
    const timeline = stagesDir ? await readTimeline(stagesDir, corrupted) : [];
    if (!current && !workingCopy && corrupted.length > 0) recoveredFrom = 'none';

    return {
      available: true,
      exists: true,
      namespace: ns.namespace,
      designKey: ns.designKey,
      sessionKey: ns.sessionKey,
      workingCopy,
      current,
      pointer,
      snapshots: snapshots.map(snapshotMeta),
      timeline: timeline.map(stageMeta),
      stages: timeline.map(stageMeta),
      corrupted,
      recoveredFrom,
    };
  },

  async 'opfs.saveWorkingCopy'(msg) {
    const ns = await opfsNamespace(msg.designId, msg.sessionId, true);
    const previous = await readSealed(ns.dir, 'working-copy.json');
    const revision = (previous.record && Number(previous.record.revision) || 0) + 1;
    const record = await sealRecord({
      schema: OPFS_SCHEMA,
      schemaVersion: OPFS_VERSION,
      kind: 'working-copy',
      designId: ns.designKey,
      sessionId: ns.sessionKey,
      revision,
      createdAt: new Date().toISOString(),
      payload: sanitizePayload(msg.payload),
    });
    const written = await writeTextAtomic(ns.dir, 'working-copy.json', JSON.stringify(record));
    return {
      ok: true,
      revision,
      checksum: record.checksum,
      createdAt: record.createdAt,
      bytes: written.bytes,
      namespace: ns.namespace,
    };
  },

  async 'opfs.commitSnapshot'(msg) {
    const ns = await opfsNamespace(msg.designId, msg.sessionId, true);
    const snapshotsDir = await ns.dir.getDirectoryHandle('snapshots', { create: true });
    // Sequence numbers are never reused: a new snapshot always gets a fresh file.
    const seq = (await maxExistingSeq(snapshotsDir, /^snapshot-(\d+)\.json$/)) + 1;
    const file = 'snapshot-' + String(seq).padStart(6, '0') + '.json';
    const createdAt = new Date().toISOString();
    const record = await sealRecord({
      schema: OPFS_SCHEMA,
      schemaVersion: OPFS_VERSION,
      kind: 'snapshot',
      designId: ns.designKey,
      sessionId: ns.sessionKey,
      seq,
      file,
      label: typeof msg.label === 'string' ? msg.label : '',
      stageId: typeof msg.stageId === 'string' ? msg.stageId : '01',
      stageName: typeof msg.stageName === 'string' ? msg.stageName : 'SCH',
      createdAt,
      payload: sanitizePayload(msg.payload),
    });
    const written = await writeTextAtomic(snapshotsDir, file, JSON.stringify(record));

    // Only after the snapshot is on disk and verified do we switch the pointer.
    const pointer = await sealRecord({
      schema: OPFS_SCHEMA,
      schemaVersion: OPFS_VERSION,
      kind: 'current',
      designId: ns.designKey,
      sessionId: ns.sessionKey,
      seq,
      file,
      snapshotChecksum: record.checksum,
      updatedAt: createdAt,
    });
    await writeTextAtomic(ns.dir, 'current.json', JSON.stringify(pointer));

    return {
      ok: true,
      seq,
      file,
      checksum: record.checksum,
      createdAt,
      label: record.label,
      stageId: record.stageId,
      stageName: record.stageName,
      bytes: written.bytes,
      namespace: ns.namespace,
    };
  },

  async 'opfs.appendStage'(msg) {
    const ns = await opfsNamespace(msg.designId, msg.sessionId, true);
    const stagesDir = await ns.dir.getDirectoryHandle('stages', { create: true });
    const seq = (await maxExistingSeq(stagesDir, /^entry-(\d+)\.json$/)) + 1;
    const record = await sealRecord({
      schema: OPFS_SCHEMA,
      schemaVersion: OPFS_VERSION,
      kind: 'stage-entry',
      designId: ns.designKey,
      sessionId: ns.sessionKey,
      seq,
      stageId: typeof msg.stageId === 'string' ? msg.stageId : '01',
      stageName: typeof msg.stageName === 'string' ? msg.stageName : 'SCH',
      note: typeof msg.note === 'string' ? msg.note.slice(0, 400) : '',
      snapshotSeq: Number.isFinite(Number(msg.snapshotSeq)) ? Number(msg.snapshotSeq) : null,
      at: new Date().toISOString(),
    });
    await writeTextAtomic(stagesDir, 'entry-' + String(seq).padStart(6, '0') + '.json', JSON.stringify(record));
    const timeline = await readTimeline(stagesDir, []);
    return { ok: true, seq, entry: stageMeta(record), timeline: timeline.map(stageMeta), namespace: ns.namespace };
  },
};

// OPFS mutations are serialized so two in-flight commands can never race on
// the same snapshot sequence or pointer file.
let opfsQueue = Promise.resolve();
function enqueueOpfs(fn) {
  const next = opfsQueue.then(fn, fn);
  opfsQueue = next.catch(() => {});
  return next;
}

// Serialize every message through one queue so OPFS mutations, engine
// commands (init -> input -> wheel -> readback) and GAL canvas sizing are
// applied in the exact order the workbench sent them. A failing message
// reports its own error and never poisons the queue. OPFS commands are
// dispatched before getModule() so inspect/restore never instantiates WASM.
let queue = Promise.resolve();

self.onmessage = (ev) => {
  const data = ev.data || {};
  const noReply = data.noReply === true;

  queue = queue.then(async () => {
    const { id, cmd } = data;

    try {
      const opfsFn = opfsHandlers[cmd];

      if (opfsFn) {
        const result = await enqueueOpfs(() => opfsFn(data));
        if (!noReply) self.postMessage({ id, ok: true, result });
        return;
      }

      const mod = await getModule();
      const fn = handlers[cmd];

      if (!fn) {
        throw new Error('unknown cmd: ' + cmd);
      }

      const result = await fn(mod, data);
      if (!noReply) self.postMessage({ id, ok: true, result });
    } catch (err) {
      if (!noReply) self.postMessage({ id, ok: false, error: String((err && err.message) || err) });
    }
  }).catch(() => {});
};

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

// Serialize the command queue so engine mutations (init -> input -> wheel ->
// readback) are applied in the exact order the workbench sent them. A failing
// message reports its own error and never poisons the queue.
let queue = Promise.resolve();

self.onmessage = (ev) => {
  const data = ev.data || {};
  const noReply = data.noReply === true;

  queue = queue.then(async () => {
    const { id, cmd } = data;

    try {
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

// kicad-wasm M1 web worker (KiCad sexpr + kimath geometry).
//
// Classic worker: pulls in dist/kicad_wasm.js (Emscripten MODULARIZE factory) and
// exposes the JSON command bus: { id, cmd, ...payload }.

let modulePromise = null;

async function getModule() {
  if (!modulePromise) {
    importScripts('../dist/kicad_wasm.js');
    // The worker script lives in web/, the WASM artifacts in dist/ - tell Emscripten
    // where to fetch kicad_wasm.wasm from (default would be relative to worker.js).
    modulePromise = self.createKicadWasm({
      locateFile: (file) => new URL('../dist/' + file, self.location.href).href,
    });
  }
  return modulePromise;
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

self.onmessage = async (ev) => {
  const { id, cmd } = ev.data || {};

  try {
    const mod = await getModule();
    const fn = handlers[cmd];

    if (!fn) {
      throw new Error('unknown cmd: ' + cmd);
    }

    const result = await fn(mod, ev.data);
    self.postMessage({ id, ok: true, result });
  } catch (err) {
    self.postMessage({ id, ok: false, error: String((err && err.message) || err) });
  }
};

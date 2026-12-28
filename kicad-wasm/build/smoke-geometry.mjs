// kicad-wasm M1 geometry smoke test (Node)
//
//   node kicad-wasm/build/smoke-geometry.mjs
//
// Calls the same KiCad libs/kimath WASM exports that the Worker uses and checks both
// the built-in selftest and dynamic C ABI operations.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const wasmRoot = path.resolve(here, '..');
const distJs = path.join(wasmRoot, 'dist', 'kicad_wasm.js');

if (!fs.existsSync(distJs)) {
  console.error('missing ' + distJs + ' - run kicad-wasm/build/build.ps1 first');
  process.exit(2);
}

const require = createRequire(import.meta.url);
const createKicadWasm = require(distJs);
const Module = await createKicadWasm();

const selftest = JSON.parse(Module.ccall('kw_geometry_selftest_json', 'string', [], []));

console.log('wasm :', Module.ccall('kw_wasm_version', 'string', [], []));
console.log('checks:', selftest.tests.length);

for (const test of selftest.tests) {
  console.log(
    '  ' + (test.pass ? 'PASS' : 'FAIL') + ' ' + test.name.padEnd(28) +
    ' expected=' + JSON.stringify(test.expected) +
    ' actual=' + JSON.stringify(test.actual),
  );
}

const n = ['number', 'number', 'number', 'number', 'number', 'number', 'number', 'number'];

const crossing = JSON.parse(Module.ccall(
  'kw_geometry_seg_intersect_json', 'string', n,
  [0, 0, 100, 100, 0, 100, 100, 0],
));

const separated = JSON.parse(Module.ccall(
  'kw_geometry_seg_intersect_json', 'string', n,
  [0, 0, 100, 0, 0, 40, 100, 40],
));

const rotated = JSON.parse(Module.ccall(
  'kw_geometry_rotate_json', 'string', ['number', 'number', 'number'],
  [100, 0, 90],
));

const arc = JSON.parse(Module.ccall(
  'kw_geometry_arc_center_json', 'string', ['number', 'number', 'number', 'number', 'number', 'number'],
  [0, 100, 100, 0, 0, -100],
));

console.log('dynamic intersection:', JSON.stringify(crossing));
console.log('dynamic separation  :', JSON.stringify(separated));
console.log('dynamic rotation    :', JSON.stringify(rotated));
console.log('dynamic arc center  :', JSON.stringify(arc));

const dynamicPass =
  crossing.hit?.[0] === 50 && crossing.hit?.[1] === 50 &&
  separated.hit === null && separated.distance === 40 &&
  rotated.point?.[0] === 0 && rotated.point?.[1] === -100 &&
  arc.center?.[0] === 0 && arc.center?.[1] === 0;

console.log('dynamic ABI:', dynamicPass ? 'PASS' : 'FAIL');
console.log('geometry smoke:', selftest.ok && dynamicPass ? 'PASS' : 'FAIL');

process.exitCode = selftest.ok && dynamicPass ? 0 : 1;
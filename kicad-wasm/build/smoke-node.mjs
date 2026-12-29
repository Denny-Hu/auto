// kicad-wasm M0 smoke test (Node)
//
//   node kicad-wasm/build/smoke-node.mjs [path-to-.kicad_sch]
//
// Loads dist/kicad_wasm.js, feeds a real KiCad S-expression file (default: the committed 8051
// minimum-system schematic fixture) into KiCad's own libs/sexpr parser running
// as WASM, prints tree statistics, then re-parses KiCad's own formatted dump to prove a
// lossless round trip.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const wasmRoot = path.resolve(here, '..');
const repoRoot = path.resolve(wasmRoot, '..');
const distJs = path.join(wasmRoot, 'dist', 'kicad_wasm.js');

if (!fs.existsSync(distJs)) {
  console.error('missing ' + distJs + ' - run kicad-wasm/build/build.ps1 first');
  process.exit(2);
}

const input = path.resolve(
  process.argv[2] ?? path.join(repoRoot, 'autoeda-web', 'samples', '8051_min_system.kicad_sch'),
);

const require = createRequire(import.meta.url);
const createKicadWasm = require(distJs);
const Module = await createKicadWasm();

const version = Module.ccall('kw_wasm_version', 'string', [], []);
console.log('wasm :', version);

const text = fs.readFileSync(input, 'utf8');
console.log('input:', input, '(' + text.length + ' chars)');

const t0 = performance.now();

const handle = Module.ccall('kw_sexpr_parse', 'number', ['string'], [text]);

if (!handle) {
  console.error('parse failed:', Module.ccall('kw_sexpr_last_error', 'string', [], []));
  process.exit(1);
}

const stats = JSON.parse(Module.ccall('kw_sexpr_stats_json', 'string', ['number'], [handle]));
console.log('stats:', JSON.stringify(stats));

const dump = Module.ccall('kw_sexpr_dump', 'string', ['number'], [handle]);
console.log('dump :', dump.length, 'chars |', dump.slice(0, 96).replace(/\s+/g, ' '), '...');

// Round trip: feed KiCad's own formatted output back into the parser.
const handle2 = Module.ccall('kw_sexpr_parse', 'number', ['string'], [dump]);

if (!handle2) {
  console.error('re-parse failed:', Module.ccall('kw_sexpr_last_error', 'string', [], []));
  process.exit(1);
}

const stats2 = JSON.parse(Module.ccall('kw_sexpr_stats_json', 'string', ['number'], [handle2]));
const same = stats.nodes === stats2.nodes && stats.maxDepth === stats2.maxDepth && stats.root === stats2.root;

Module.ccall('kw_sexpr_release', null, ['number'], [handle]);
Module.ccall('kw_sexpr_release', null, ['number'], [handle2]);

console.log('reparse:', JSON.stringify(stats2));
console.log('roundtrip:', same ? 'PASS' : 'FAIL');
console.log('elapsed:', (performance.now() - t0).toFixed(1), 'ms');

process.exitCode = same ? 0 : 1;

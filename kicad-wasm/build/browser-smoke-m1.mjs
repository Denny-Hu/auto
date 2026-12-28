// kicad-wasm M1 headless-Chrome smoke test with a real pointer drag.
//
//   node kicad-wasm/build/browser-smoke-m1.mjs [url]
//
// Verifies:
//   1. the M1 worker command bus runs KiCad kimath selftest in the browser;
//   2. the canvas page renders and exposes the WASM intersection result;
//   3. dispatching real mouse press/move/release events on a draggable endpoint
//      changes the result, proving pointer -> Worker -> C ABI -> kimath round trip;
//   4. the M0 8051 parser still works on the same page.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const url = process.argv[2] ?? 'http://localhost:8765/kicad-wasm/web/?auto=1';

const candidates = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean);

const chrome = candidates.find((p) => fs.existsSync(p));
if (!chrome) {
  console.error('no Chrome/Edge found; set CHROME_PATH');
  process.exit(2);
}

const port = 9800 + Math.floor(Math.random() * 500);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kw-m1-chrome-'));
const proc = spawn(chrome, [
  '--headless=new',
  '--disable-gpu',
  '--no-first-run',
  '--window-size=1360,1000',
  '--remote-debugging-port=' + port,
  '--user-data-dir=' + profile,
  'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getPageTarget() {
  for (let i = 0; i < 120; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = await res.json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page;
    } catch {}
    await sleep(100);
  }
  throw new Error('devtools endpoint not ready');
}

let ws;
let nextId = 1;
const pending = new Map();

function send(method, params = {}) {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}

async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'evaluate failed');
  return r.result?.value;
}

try {
  const target = await getPageTarget();
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      const err = msg.error || msg.result?.exceptionDetails;
      err ? p.reject(new Error(JSON.stringify(err))) : p.resolve(msg.result ?? msg);
    }
  };

  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.navigate', { url });

  let snapshot = null;
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    await sleep(250);
    snapshot = await evaluate(`(() => {
      const s = window.__kicadWasmM1;
      return s && s.selftest && s.parser && s.geomResult ? {
        selftestOk: s.selftest.ok,
        checks: s.selftest.tests.map((t) => ({ name: t.name, pass: t.pass })),
        parserRoot: s.parser.root,
        parserNodes: s.parser.nodes,
        geomResult: s.geomResult,
        status: document.getElementById('status')?.textContent ?? '',
        hit: document.getElementById('hit')?.textContent ?? '',
        distance: document.getElementById('distance')?.textContent ?? '',
        summary: document.getElementById('geometry-summary')?.textContent ?? '',
      } : null;
    })()`);
    if (snapshot?.selftestOk && snapshot?.parserRoot === 'kicad_sch') break;
  }

  if (!snapshot) throw new Error('page did not reach M1 ready state');
  console.log('chrome  :', chrome);
  console.log('status  :', snapshot.status);
  console.log('checks  :', snapshot.checks.filter((t) => t.pass).length + '/' + snapshot.checks.length + ' PASS');
  console.log('summary :', snapshot.summary);
  console.log('parser  :', snapshot.parserRoot + ', nodes=' + snapshot.parserNodes);
  console.log('initial :', JSON.stringify(snapshot.geomResult), snapshot.hit, 'distance=' + snapshot.distance);

  const rect = await evaluate(`(() => {
    const c = document.getElementById('scene');
    const r = c.getBoundingClientRect();
    return { left: r.left, top: r.top, w: c.clientWidth, h: c.clientHeight };
  })()`);

  // Segment A starts at world (20, 30); drag it to (95, 130).
  const toScreen = (wx, wy) => ({
    x: rect.left + 34 + (wx / 180) * (rect.w - 68),
    y: rect.top + 34 + (wy / 140) * (rect.h - 68),
  });
  const from = toScreen(20, 30);
  const to = toScreen(95, 130);

  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', buttons: 1, clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: to.x, y: to.y, button: 'left', buttons: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(500);

  const after = await evaluate(`(() => {
    const s = window.__kicadWasmM1;
    return {
      geomResult: s.geomResult,
      hit: document.getElementById('hit')?.textContent ?? '',
      distance: document.getElementById('distance')?.textContent ?? '',
    };
  })()`);

  console.log('dragged :', JSON.stringify(after.geomResult), after.hit, 'distance=' + after.distance);

  const pointerReacted = after.geomResult.hit === null && after.geomResult.distance > 0;
  const allChecks = snapshot.checks.every((t) => t.pass);
  const pass = allChecks && snapshot.selftestOk && snapshot.parserRoot === 'kicad_sch' &&
    snapshot.geomResult.hit?.[0] === 85 && pointerReacted;

  console.log('geometric pointer roundtrip:', pointerReacted ? 'PASS' : 'FAIL');
  console.log('browser smoke M1:', pass ? 'PASS' : 'FAIL');
  process.exitCode = pass ? 0 : 1;
} finally {
  try { ws?.close(); } catch {}
  try { proc.kill(); } catch {}
}
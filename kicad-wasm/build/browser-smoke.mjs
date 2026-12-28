// kicad-wasm M0 headless-Chrome smoke test (CDP driven, real async waiting).
//
//   node kicad-wasm/build/browser-smoke.mjs [url]
//
// Requires the smoke server (node kicad-wasm/build/serve.mjs) to be running.
// Launches headless Chrome, opens the page with ?auto=1 (loads the 8051 sample and runs
// the WASM parser from a Web Worker), waits for the DOM to show the result, prints it.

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

const port = 9300 + Math.floor(Math.random() * 500);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kw-chrome-'));

const proc = spawn(
  chrome,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--remote-debugging-port=' + port,
    '--user-data-dir=' + profile,
    'about:blank',
  ],
  { stdio: ['ignore', 'ignore', 'pipe'] },
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getPageTarget() {
  for (let i = 0; i < 100; i++) {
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
  return r.result?.value;
}

try {
  const target = await getPageTarget();
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id).resolve(msg.result ?? msg);
      pending.delete(msg.id);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      console.error('page exception:', JSON.stringify(msg.params.exceptionDetails?.text));
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      console.error('page console.error:', msg.params.args?.map((a) => a.value ?? a.description).join(' '));
    }
  };

  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.navigate', { url });

  let status = '';
  const deadline = Date.now() + 45000;

  while (Date.now() < deadline) {
    await sleep(250);
    status = (await evaluate(`document.getElementById('status')?.textContent ?? ''`)) ?? '';
    if (status.includes('\u89e3\u6790\u6210\u529f') || status.includes('\u5931\u8d25') || status.includes('\u51fa\u9519')) break;
  }

  const out = (await evaluate(`document.getElementById('out')?.textContent ?? ''`)) ?? '';
  console.log('chrome :', chrome);
  console.log('status :', status);
  console.log('out    :');
  console.log(out.split('\n').slice(0, 9).join('\n'));

  const pass = status.includes('\u89e3\u6790\u6210\u529f') && out.includes('root    : kicad_sch') && out.includes('maxDepth');

  if (!pass) {
    console.error('browser smoke: FAIL');
    process.exitCode = 1;
  } else {
    console.log('browser smoke: PASS');
  }
} finally {
  try { ws?.close(); } catch {}
  try { proc.kill(); } catch {}
}

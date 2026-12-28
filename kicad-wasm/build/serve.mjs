// Tiny static file server for the kicad-wasm smoke page.
//
//   node kicad-wasm/build/serve.mjs [port]
//   open http://localhost:8765/kicad-wasm/web/
//
// Serves the repository root so the page can reach both kicad-wasm/dist and
// the committed kicad-wasm/samples fixtures.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');
const port = Number(process.argv[2] ?? 8765);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.kicad_sch': 'text/plain; charset=utf-8',
  '.kicad_pcb': 'text/plain; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const server = http.createServer((req, res) => {
  let urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  let filePath = path.join(repoRoot, urlPath);

  if (!filePath.startsWith(repoRoot)) {
    res.writeHead(403).end('forbidden');
    return;
  }

  if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
    filePath = path.join(filePath, 'index.html');
  }

  if (!fs.existsSync(filePath)) {
    res.writeHead(404).end('not found: ' + urlPath);
    return;
  }

  res.writeHead(200, {
    'Content-Type': MIME[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream',
    'Cache-Control': 'no-store',
  });
  fs.createReadStream(filePath).pipe(res);
});

server.listen(port, '127.0.0.1', () => {
  console.log(`kicad-wasm smoke server: http://localhost:${port}/kicad-wasm/web/`);
  console.log(`serving repo root: ${repoRoot}`);
});

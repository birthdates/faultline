import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRESETS, getPreset } from '../scenarios/presets.js';
import { FaultlineEngine, fuzzScenario } from '../core/engine.js';
import { renderScenarioSVG } from '../render/svg.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, '../../web');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
};

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1_000_000) {
        reject(new Error('Body too large'));
      }
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

export function startServer(port = 4173) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

    try {
      if (url.pathname === '/api/presets' && req.method === 'GET') {
        return sendJson(res, 200, { presets: PRESETS });
      }

      if (url.pathname === '/api/run' && req.method === 'POST') {
        const body = await readBody(req);
        const scenario = body.scenario ?? getPreset(body.preset ?? 'split-brain');
        if (!scenario) return sendJson(res, 404, { error: 'Unknown preset' });
        const engine = new FaultlineEngine(scenario, body.seed ?? 42);
        const snap = engine.run(Math.min(1000, Math.max(10, Number(body.ticks ?? scenario.defaultTicks ?? 200))));
        return sendJson(res, 200, snap);
      }

      if (url.pathname === '/api/fuzz' && req.method === 'POST') {
        const body = await readBody(req);
        const scenario = body.scenario ?? getPreset(body.preset ?? 'chaos-storm');
        if (!scenario) return sendJson(res, 404, { error: 'Unknown preset' });
        const report = fuzzScenario(scenario, {
          runs: Math.min(200, Math.max(1, Number(body.runs ?? 30))),
          ticks: Math.min(600, Math.max(20, Number(body.ticks ?? 200))),
          baseSeed: Number(body.baseSeed ?? 1),
        });
        return sendJson(res, 200, report);
      }

      if (url.pathname === '/api/svg' && req.method === 'GET') {
        const preset = getPreset(url.searchParams.get('preset') ?? 'split-brain');
        if (!preset) return sendJson(res, 404, { error: 'Unknown preset' });
        const seed = Number(url.searchParams.get('seed') ?? 42);
        const ticks = Number(url.searchParams.get('ticks') ?? preset.defaultTicks ?? 200);
        const snap = new FaultlineEngine(preset, seed).run(ticks);
        res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
        return res.end(renderScenarioSVG(snap));
      }

      // Serve static files from web/ and src/ (for browser ES module imports)
      let filePath;
      if (url.pathname.startsWith('/engine/')) {
        const rel = url.pathname.replace(/^\/engine\//, '');
        const candidate = path.resolve(__dirname, '..', rel);
        if (!candidate.startsWith(path.resolve(__dirname, '..'))) {
          res.writeHead(403);
          return res.end('Forbidden');
        }
        filePath = candidate;
      } else {
        const rel = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
        const candidate = path.resolve(WEB_DIR, rel);
        if (!candidate.startsWith(WEB_DIR)) {
          res.writeHead(403);
          return res.end('Forbidden');
        }
        filePath = candidate;
      }

      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const ext = path.extname(filePath);
        res.writeHead(200, { 'Content-Type': MIME[ext] ?? 'application/octet-stream' });
        return fs.createReadStream(filePath).pipe(res);
      }

      res.writeHead(404);
      res.end('Not found');
    } catch (err) {
      sendJson(res, 500, { error: err.message });
    }
  });

  server.listen(port, '127.0.0.1', () => {
    console.log(`\n  Faultline Interactive Studio running at http://127.0.0.1:${port}\n`);
  });
  return server;
}

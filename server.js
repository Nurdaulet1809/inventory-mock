// Local test server: static UI + Steam-like mock API (in memory). No external calls, no cookies.
// Listens on 127.0.0.1 only; rejects foreign Host/Origin headers (DNS-rebinding guard).
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { MockSteamApi } = require('./src/mockSteamApi');
const { InventoryServiceSim } = require('./src/invsvc/engine');
const { createSimHandler } = require('./src/invsvc/http');

const ROOT = __dirname;
const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT) || 8080;
const STATIC = { 'index.html': 'text/html; charset=utf-8', 'src/steamFormat.js': 'text/javascript; charset=utf-8', 'src/app.js': 'text/javascript; charset=utf-8', 'src/providers/InventoryProvider.js': 'text/javascript; charset=utf-8', 'src/providers/MockInventoryProvider.js': 'text/javascript; charset=utf-8', 'README.md': 'text/plain; charset=utf-8' };
const BASE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
};

function createHandler(api, port = PORT, simHandler = null) {
  const okHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const send = (res, status, body, headers = {}) => { res.writeHead(status, { ...BASE_HEADERS, ...headers }); res.end(body); };

  return async function handler(req, res) {
    const host = (req.headers && req.headers.host) || '';
    if (!okHosts.has(host)) return send(res, 421, 'Wrong host');
    const origin = req.headers && req.headers.origin;
    if (origin && !okHosts.has(origin.replace(/^http:\/\//, ''))) return send(res, 403, 'Foreign origin');

    const url = new URL(req.url, `http://${host}`);
    if (url.pathname === '/health') return send(res, 200, JSON.stringify({ ok: true, mock: true, external: false }), { 'Content-Type': 'application/json' });

    if (simHandler && url.pathname.startsWith('/sim/')) {
      if (!['GET', 'POST'].includes(req.method)) return send(res, 405, 'Method not allowed');
      let raw = '';
      if (req.method === 'POST') { try { raw = await readRaw(req); } catch (e) { return send(res, 400, JSON.stringify({ success: false, error: e.message }), { 'Content-Type': 'application/json' }); } }
      const r = await simHandler(req.method, url.pathname, Object.fromEntries(url.searchParams), raw, req.headers || {});
      return send(res, r.status, r.body, r.headers);
    }

    if (url.pathname.startsWith('/mock/')) {
      if (!['GET', 'POST'].includes(req.method)) return send(res, 405, 'Method not allowed');
      let body = null;
      if (req.method === 'POST') {
        try { body = await readJson(req); } catch (e) { return send(res, 400, JSON.stringify({ success: false, error: e.message }), { 'Content-Type': 'application/json' }); }
      }
      const r = await api.handle(req.method, url.pathname, Object.fromEntries(url.searchParams), body, req.headers || {});
      if (!r) return send(res, 404, 'Not found');
      return send(res, r.status, r.body, r.headers);
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
    const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
    if (!Object.prototype.hasOwnProperty.call(STATIC, rel)) return send(res, 404, 'Not found');
    fs.readFile(path.join(ROOT, rel), (err, data) => {
      if (err) return send(res, 500, 'Read error');
      send(res, 200, req.method === 'HEAD' ? undefined : data, { 'Content-Type': STATIC[rel] });
    });
  };
}

function readRaw(req) {
  if (req.body !== undefined) return Promise.resolve(typeof req.body === 'string' ? req.body : req.body === null ? '' : JSON.stringify(req.body)); // in-process tests
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 64 * 1024) { reject(new Error('Body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function readJson(req) {
  if (req.body !== undefined) return Promise.resolve(req.body); // in-process tests
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 64 * 1024) { reject(new Error('Body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null); } catch { reject(new Error('Invalid JSON')); } });
    req.on('error', reject);
  });
}

if (require.main === module) {
  const db = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'steam_mock_db.json'), 'utf8'));
  const api = new MockSteamApi(db);
  // Inventory Service simulator: journal is also appended to logs/invsvc-journal.jsonl (local file only)
  const logDir = path.join(ROOT, 'logs'); fs.mkdirSync(logDir, { recursive: true });
  const journalFile = path.join(logDir, 'invsvc-journal.jsonl');
  const sim = new InventoryServiceSim(JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'invsvc_fixture.json'), 'utf8')),
    { journalSink: (e) => fs.appendFile(journalFile, JSON.stringify(e) + '\n', () => {}) });
  http.createServer(createHandler(api, PORT, createSimHandler(sim))).listen(PORT, HOST, () => {
    console.log(`Mock inventory stand (offline): http://${HOST}:${PORT}`);
    console.log(`Inventory Service simulator: http://${HOST}:${PORT}/sim/IInventoryService/<Method>/v1  (журнал: logs/invsvc-journal.jsonl)`);
    console.log('Данные только в памяти; перезапуск сервера = полный сброс. Ctrl+C — остановить.');
  });
}
module.exports = { createHandler, readRaw };

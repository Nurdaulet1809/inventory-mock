'use strict';
// Server handler tested in-process with fake req/res (no sockets; network stays blocked).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHandler } = require('../server');
const { MockSteamApi } = require('../src/mockSteamApi');

const db = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'steam_mock_db.json'), 'utf8'));
const handler = createHandler(new MockSteamApi(db), 8080);
function call(method, url, { host = '127.0.0.1:8080', origin, body } = {}) {
  return new Promise((resolve) => {
    const res = { status: 0, headers: {}, body: '',
      writeHead(s, h) { this.status = s; this.headers = h; },
      end(d) { if (d) this.body = d.toString(); resolve(this); } };
    handler({ method, url, headers: { host, ...(origin ? { origin } : {}) }, body: body === undefined ? null : body }, res);
  });
}

test('S1. / отдаёт интерфейс с CSP, без cookies', async () => {
  const r = await call('GET', '/');
  assert.equal(r.status, 200); assert.match(r.body, /Mock Inventory/);
  assert.match(r.headers['Content-Security-Policy'], /connect-src 'self'/); assert.match(r.headers['Content-Security-Policy'], /script-src 'self';/); assert.equal(r.headers['Set-Cookie'], undefined);
});
test('S2. Белый список статики, обход пути запрещён', async () => {
  assert.equal((await call('GET', '/src/steamFormat.js')).status, 200); assert.equal((await call('GET', '/src/app.js')).status, 200);
  assert.equal((await call('GET', '/mock/img/9000001.svg')).status, 200);
  for (const u of ['/server.js', '/data/steam_mock_db.json', '/src/mockSteamApi.js', '/tools/check-offline.js', '/package.json', '/../server.js', '/%2e%2e/package.json']) assert.equal((await call('GET', u)).status, 404, u);
});
test('S3. Чужой Host и чужой Origin отклоняются', async () => {
  assert.equal((await call('GET', '/', { host: 'evil.example:8080' })).status, 421);
  assert.equal((await call('POST', '/mock/reset', { origin: 'http://evil.example' })).status, 403);
  assert.equal((await call('POST', '/mock/reset', { origin: 'http://127.0.0.1:8080' })).status, 200);
});
test('S4. Мок-API доступен через сервер', async () => {
  const r = await call('GET', '/mock/inventory/test_user/730/2?l=russian&count=2');
  assert.equal(r.status, 200); assert.equal(JSON.parse(r.body).more_items, 1);
});
test('S5. /health сообщает mock: true, external: false', async () => {
  assert.deepEqual(JSON.parse((await call('GET', '/health')).body), { ok: true, mock: true, external: false });
});
test('S6. Неизвестные методы и пути', async () => {
  assert.equal((await call('DELETE', '/mock/reset')).status, 405);
  assert.equal((await call('GET', '/mock/unknown')).status, 404);
  assert.equal((await call('POST', '/')).status, 405);
});

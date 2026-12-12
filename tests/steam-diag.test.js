'use strict';
// steam-diag is tested with stubbed responses only: the test-suite never contacts Steam (no-network preload).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runDiag, print, URL_FIXED } = require('../tools/steam-diag');

const NOW = new Date('2026-11-18T16:53:21Z');
const res = (status, body, headers = {}) => ({ status, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, text: async () => body });
const stub = (r) => { const calls = []; const f = async (url, opt) => { calls.push({ url, opt }); return typeof r === 'function' ? r(opt) : r; }; f.calls = calls; return f; };

test('D1. Ровно один GET на зафиксированный публичный адрес, без ключа, cookies и учётных данных', async () => {
  const f = stub(res(200, '{"servertime":1795020799,"servertimestring":"Wed Nov 18 08:53:19 2026"}'));
  await runDiag({ fetchImpl: f, now: () => NOW });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, 'https://api.steampowered.com/ISteamWebAPIUtil/GetServerInfo/v1/');
  assert.equal(URL_FIXED, f.calls[0].url);
  assert.equal(f.calls[0].opt.method, 'GET'); assert.equal(f.calls[0].opt.credentials, 'omit'); assert.equal(f.calls[0].opt.body, undefined);
  assert.deepEqual(Object.keys(f.calls[0].opt.headers), ['Accept']);
  assert.doesNotMatch(f.calls[0].url, /[?&](key|access_token|steamid)=/i);
});
test('D2. Успешный ответ (как реальный от 18.11.2026): разбор servertime и расхождения часов', async () => {
  const r = await runDiag({ fetchImpl: stub(res(200, '{"servertime":1795020799,"servertimestring":"Wed Nov 18 08:53:19 2026"}', { 'content-type': 'application/json; charset=UTF-8' })), now: () => NOW });
  assert.equal(r.ok, true); assert.equal(r.status, 200);
  assert.equal(r.servertimeUtc, '2026-11-18T16:53:19.000Z'); assert.equal(r.skewSeconds, 2);
  assert.match(print(r), /Итог: OK/);
});
for (const [name, response, code] of [
  ['429 с Retry-After', res(429, 'Too Many Requests', { 'retry-after': '30' }), 'RATE_LIMITED'],
  ['503', res(503, '<html>Service Unavailable</html>'), 'SERVER_ERROR'],
  ['403', res(403, '<html>Forbidden</html>'), 'HTTP_403'],
  ['перенаправление', res(302, '', { location: 'https://example.invalid/' }), 'REDIRECT'],
  ['HTML вместо JSON', res(200, '<html>oops</html>'), 'NOT_JSON'],
  ['другая схема', res(200, '{"response":{}}'), 'UNEXPECTED_SCHEMA'],
]) {
  test(`D3. Ошибка: ${name} → ${code}`, async () => {
    const r = await runDiag({ fetchImpl: stub(response), now: () => NOW });
    assert.equal(r.ok, false); assert.equal(r.error.code, code); assert.match(print(r), /Итог: ОШИБКА/);
  });
}
test('D4. Нет сети и таймаут распознаются', async () => {
  const net = await runDiag({ fetchImpl: async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }); } });
  assert.equal(net.error.code, 'NETWORK'); assert.match(net.error.message, /ENOTFOUND/);
  const slow = await runDiag({ timeoutMs: 30, fetchImpl: (u, o) => new Promise((_, rej) => o.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })))) });
  assert.equal(slow.error.code, 'TIMEOUT');
});
test('D5. Диагностика изолирована: её не подключают сервер, страница, клиент и запуск сценариев', () => {
  const root = path.join(__dirname, '..');
  for (const f of ['server.js', 'index.html', 'src/app.js', 'tools/run-scenarios.js', 'src/providers/MockInventoryProvider.js']) {
    assert.doesNotMatch(fs.readFileSync(path.join(root, f), 'utf8'), /steam-diag|api\.steampowered\.com/, f);
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.ok(!pkg.scripts.test.includes('tools/steam-diag.js'), 'npm test не запускает реальную диагностику');
  assert.equal(pkg.scripts['diag:steam'], 'node tools/steam-diag.js');
  assert.doesNotMatch(pkg.scripts.start, /steam-diag/);
});

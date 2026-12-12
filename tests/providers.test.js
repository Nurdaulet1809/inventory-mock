'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { InventoryProvider, STATUS, ACTION_TYPES } = require('../src/providers/InventoryProvider');
const { MockInventoryProvider } = require('../src/providers/MockInventoryProvider');
const { SteamInventoryProvider, ENABLED } = require('../src/providers/SteamInventoryProvider');
const { MockSteamApi, REQUEST_TYPES } = require('../src/mockSteamApi');
const { createHandler } = require('../server');

const DB = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'steam_mock_db.json'), 'utf8'));

// in-process fetch: relative /mock/* paths go straight to the mock API object (no sockets)
function setup() {
  const api = new MockSteamApi(DB);
  const calls = [];
  const fetchImpl = async (url, opt = {}) => {
    calls.push(url);
    const u = new URL(url, 'http://local');
    const h = {}; for (const [k, v] of Object.entries(opt.headers || {})) h[k.toLowerCase()] = v;
    const r = await api.handle(opt.method || 'GET', u.pathname, Object.fromEntries(u.searchParams), opt.body ? JSON.parse(opt.body) : null, h);
    return { status: r.status, ok: r.status < 300, headers: { get: (k) => r.headers[k] }, json: async () => JSON.parse(r.body) };
  };
  let token = null;
  const provider = new MockInventoryProvider({ fetchImpl, getToken: () => token });
  const login = async (u = 'test_user', p = 'test-only-123') => { token = (await (await fetchImpl('/mock/login', { method: 'POST', body: JSON.stringify({ username: u, password: p }) })).json()).token; };
  const raw = async (method, p, body) => (await fetchImpl(p, { method, headers: token ? { Authorization: 'Bearer ' + token } : {}, body: body ? JSON.stringify(body) : undefined })).json();
  return { api, provider, login, raw, calls, fetchImpl };
}

test('P1. Контракт: InventoryProvider абстрактный, типы действий совпадают с сервером', async () => {
  const base = new InventoryProvider();
  await assert.rejects(() => base.getInventoryPage('x'), /not implemented/);
  await assert.rejects(() => base.submitActionRequest({}), /not implemented/);
  assert.deepEqual(ACTION_TYPES, REQUEST_TYPES);
});
test('P2. Заявка: черновик → согласие → отправлена → принята; решение принимает сервер', async () => {
  const { provider, login } = setup(); await login();
  const r = provider.createActionRequest('sell', { assetid: '100000000001', price: 2875000 }, 'Продать AK-47');
  assert.equal(r.status, STATUS.DRAFT); assert.match(r.clientRequestId, /^CR-\d{4}$/);
  await provider.confirmActionRequest(r, 'Согласен');
  assert.deepEqual(r.history.map((h) => h.status), ['draft', 'consented', 'submitted', 'accepted']);
  assert.equal(r.consent.given, true); assert.match(r.serverRequestId, /^REQ-\d{4}$/); assert.equal(r.decision.by, 'server');
  assert.equal(r.result.net, 2500000);
});
test('P3. Согласие не гарантирует результат: сервер отклоняет по проверке (трейд-лок)', async () => {
  const { provider, login, api } = setup(); await login();
  const r = provider.createActionRequest('sell', { assetid: '100000000002', price: 5000 }, 'Продать StatTrak');
  await provider.confirmActionRequest(r, 'Согласен');
  assert.equal(r.status, STATUS.REJECTED); assert.equal(r.decision.by, 'server_validation'); assert.equal(r.decision.code, 'TRADE_HOLD');
  assert.ok([...api.assets.keys()].includes('100000000002'), 'предмет остался на месте');
});
test('P4. Политика сервера: reject_all и limits отклоняют заявки с согласием', async () => {
  const { provider, login, raw, api } = setup(); await login();
  await raw('POST', '/mock/policy', { mode: 'limits' });
  const big = provider.createActionRequest('sell', { assetid: '100000000001', price: 200000000 }, 'Дорого'); await provider.confirmActionRequest(big, 'ok');
  assert.equal(big.decision.code, 'POLICY_PRICE_LIMIT'); assert.equal(big.decision.by, 'server_policy');
  const knife = provider.createActionRequest('delete', { assetid: '100000000010' }, 'Удалить нож'); await provider.confirmActionRequest(knife, 'ok');
  assert.equal(knife.decision.code, 'POLICY_REVIEW_REQUIRED');
  const cheap = provider.createActionRequest('delete', { assetid: '100000000014' }, 'Удалить граффити'); await provider.confirmActionRequest(cheap, 'ok');
  assert.equal(cheap.status, STATUS.ACCEPTED);
  await raw('POST', '/mock/policy', { mode: 'reject_all' });
  const any = provider.createActionRequest('delete', { assetid: '100000000013' }, 'Удалить'); await provider.confirmActionRequest(any, 'ok');
  assert.equal(any.decision.code, 'POLICY_REJECT_ALL'); assert.ok(api.assets.has('100000000013'));
});
test('P5. Отмена в диалоге: заявка «отменена», на сервер ничего не уходит', async () => {
  const { provider, login, calls } = setup(); await login();
  const before = calls.length;
  const r = provider.createActionRequest('delete', { assetid: '100000000003' }, 'Удалить'); provider.cancelActionRequest(r);
  assert.equal(r.status, STATUS.CANCELLED); assert.equal(calls.length, before);
  await assert.rejects(() => provider.confirmActionRequest(r, 'ok'), /cancelled/);
});
test('P6. Сервер не рассматривает заявку без согласия; повторная доставка — то же решение', async () => {
  const { login, raw, api } = setup(); await login();
  const noConsent = await raw('POST', '/mock/requests', { clientRequestId: 'CR-0001', type: 'delete', payload: { assetid: '100000000003' } });
  assert.equal(noConsent.code, 'CONSENT_REQUIRED'); assert.ok(api.assets.has('100000000003'));
  const body = { clientRequestId: 'CR-0002', type: 'delete', payload: { assetid: '100000000003' }, consent: { given: true, at: new Date().toISOString() } };
  const a = await raw('POST', '/mock/requests', body), b = await raw('POST', '/mock/requests', body);
  assert.equal(a.status, 'accepted'); assert.equal(b.replayed, true); assert.equal(b.requestId, a.requestId);
  assert.equal(api.actionRequests.size, 1);
  for (const bad of [{ ...body, clientRequestId: 'x' }, { ...body, clientRequestId: 'CR-0003', type: 'steal' }]) assert.equal((await raw('POST', '/mock/requests', bad)).success, false);
});
test('P7. Заявки и решения видны в журнале сервера', async () => {
  const { provider, login, raw } = setup(); await login();
  const r = provider.createActionRequest('sell', { assetid: '100000000002', price: 5000 }, 'x'); await provider.confirmActionRequest(r, 'ok');
  const log = (await raw('GET', '/mock/changelog')).changelog;
  assert.ok(log.some((e) => e.action === 'request_rejected' && e.id === r.serverRequestId && /ограничение/.test(e.reason)));
  assert.equal((await raw('GET', '/mock/requests')).requests[0].consentAt, r.consent.at);
});
test('P8. Ошибка доставки — статус failed, а не «принята»', async () => {
  const p = new MockInventoryProvider({ fetchImpl: async () => ({ status: 503, ok: false, json: async () => { throw new Error('html'); } }) });
  const r = p.createActionRequest('delete', { assetid: '1' }, 'x'); await p.confirmActionRequest(r, 'ok');
  assert.equal(r.status, STATUS.FAILED); assert.equal(r.decision.by, 'transport');
});
test('P9. MockInventoryProvider обращается только к относительным /mock/* путям', async () => {
  const { provider } = setup();
  assert.throws(() => provider._path('https://example.org/x'), /only call relative \/mock/);
  assert.throws(() => provider._path('/sim/IInventoryService/AddItem/v1'), /only call relative \/mock/);
  assert.equal(provider.info().enabled, true);
});
test('P10. SteamInventoryProvider отключён, без сетевого кода, не отдаётся сервером', async () => {
  assert.equal(ENABLED, false);
  assert.throws(() => new SteamInventoryProvider(), /disabled/);
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'providers', 'SteamInventoryProvider.js'), 'utf8');
  assert.doesNotMatch(src.replace(/^\s*\/\/.*$/gm, ''), /fetch|XMLHttpRequest|require\(['"](https?|net|tls)['"]\)|https?:\/\/|process\.env/);
  const handler = createHandler(new MockSteamApi(DB), 8080);
  const res = await new Promise((resolve) => { const r = { writeHead(s) { this.status = s; }, end() { resolve(this); } }; handler({ method: 'GET', url: '/src/providers/SteamInventoryProvider.js', headers: { host: '127.0.0.1:8080' } }, r); });
  assert.equal(res.status, 404);
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.doesNotMatch(html, /SteamInventoryProvider/);
});

test('P11. Чтения через провайдер: сессия, лоты, обмены, осмотр, журнал', async () => {
  const { provider, login } = setup(); await login();
  assert.equal((await provider.getSession()).username, 'test_user');
  const r = provider.createActionRequest('sell', { assetid: '100000000001', price: 11500 }, 'x'); await provider.confirmActionRequest(r, 'ok');
  assert.equal((await provider.listMarketListings())[0].state, 'needs_confirmation');
  assert.deepEqual(await provider.listTradeOffers(), []);
  assert.equal((await provider.inspectItem('100000000005')).paintwear, 0.01);
  assert.ok((await provider.getJournal()).some((e) => e.action === 'request_accepted'));
});
test('P12. Вход в MockInventoryProvider: только test_*, токен в памяти, выход очищает', async () => {
  const { fetchImpl, calls } = setup();
  const provider = new MockInventoryProvider({ fetchImpl }); // as in the UI: session token kept inside the provider
  const n = calls.length;
  await assert.rejects(() => provider.signInTestAccount('real_login', 'x'), /Только тестовые/);
  assert.equal(calls.length, n, 'не-тестовый логин отклонён локально, без запроса');
  await assert.rejects(() => provider.signInTestAccount('test_user', 'wrong'), /Неверные/);
  await provider.signInTestAccount('test_user', 'test-only-123'); assert.equal(provider.signedIn, true);
  await provider.signOut(); assert.equal(provider.signedIn, false);
  await assert.rejects(() => provider.getSession(), /Требуется вход/);
});
test('P13. Контракт чтения есть в базовом классе; Steam-заглушка его не реализует', async () => {
  for (const m of ['getSession', 'listMarketListings', 'listTradeOffers', 'inspectItem', 'getJournal']) {
    await assert.rejects(() => InventoryProvider.prototype[m].call(new InventoryProvider()), /not implemented/, m);
  }
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'providers', 'MockInventoryProvider.js'), 'utf8');
  const paths = [...src.matchAll(/['`](\/[a-z][^'`]*)['`]/gi)].map((m) => m[1]);
  assert.ok(paths.length > 5 && paths.every((p) => p.startsWith('/mock/')), 'все пути mock-провайдера — /mock/*: ' + paths.join(' '));
});

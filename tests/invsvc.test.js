'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { InventoryServiceSim, MODES } = require('../src/invsvc/engine');
const { createSimHandler, parseForm } = require('../src/invsvc/http');
const { parseBundle, parseExchange, parsePromo } = require('../src/invsvc/recipes');
const { createHandler } = require('../server');
const { MockSteamApi } = require('../src/mockSteamApi');

const FX_TEXT = fs.readFileSync(path.join(__dirname, '..', 'data', 'invsvc_fixture.json'), 'utf8');
const FX = JSON.parse(FX_TEXT);
const P1 = '90000000000000001', A = 9990001, TOK = { authorization: 'Bearer sim-publisher-token' };
const mk = (opts = {}) => new InventoryServiceSim(FX, { sleep: async () => {}, ...opts });

// full server stack, in-process (fake req/res, no sockets)
const sim = mk();
const server = createHandler(new MockSteamApi(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'steam_mock_db.json'), 'utf8'))), 8080, createSimHandler(sim));
function http(method, url, { body = null, headers = {} } = {}) {
  return new Promise((resolve) => {
    const res = { status: 0, headers: {}, body: '', writeHead(s, h) { this.status = s; this.headers = h; }, end(d) { if (d) this.body = d.toString(); resolve(this); } };
    server({ method, url, headers: { host: '127.0.0.1:8080', ...headers }, body }, res);
  });
}

test('I1. Грамматики из документации: bundle, exchange, promo', () => {
  assert.deepEqual(parseBundle('101x1;102x5;103'), [{ itemdefid: 101, quantity: 1 }, { itemdefid: 102, quantity: 5 }, { itemdefid: 103, quantity: 1 }]);
  assert.equal(parseExchange('100,101;102x5;103x3,104x3').length, 3);
  assert.deepEqual(parseExchange('type:tree*3,quality:fancy')[0], [{ kind: 'tag', name: 'type', value: 'tree', quantity: 3 }, { kind: 'tag', name: 'quality', value: 'fancy', quantity: 1 }]);
  assert.deepEqual(parsePromo('owns:440;played:570/15;manual;ach:WIN').map((r) => r.kind), ['owns', 'played', 'manual', 'ach']);
  assert.throws(() => parseBundle('abc'), SyntaxError); assert.throws(() => parsePromo('bogus:1'), SyntaxError);
});
test('I2. Формы: itemdefid[0], itemdefid[1] → массив', () => {
  assert.deepEqual(parseForm('appid=1&itemdefid[1]=20&itemdefid[0]=10'), { appid: '1', itemdefid: ['10', '20'] });
});
test('I3. Через сервер: GET-методы только GET, POST-методы только POST', async () => {
  assert.equal((await http('POST', '/sim/IInventoryService/GetInventory/v1', { body: '', headers: TOK })).status, 405);
  assert.equal((await http('GET', `/sim/IInventoryService/AddItem/v1?appid=${A}&steamid=${P1}&itemdefid[0]=100`, { headers: TOK })).status, 405);
  assert.equal((await http('GET', '/sim/IInventoryService/StealItems/v1', { headers: TOK })).status, 404);
});
test('I4. Через сервер: успех, x-eresult, журнал, неподдерживаемый content-type', async () => {
  const r = await http('GET', `/sim/IInventoryService/GetInventory/v1?appid=${A}&steamid=${P1}`, { headers: TOK });
  assert.equal(r.status, 200); assert.equal(r.headers['x-eresult'], '1');
  const body = JSON.parse(r.body); assert.equal(typeof body.response.item_json, 'string', 'item_json — строка с JSON-массивом [DOC]');
  assert.equal(JSON.parse(body.response.item_json).length, 7);
  assert.equal((await http('POST', '/sim/IInventoryService/AddItem/v1', { body: '<x/>', headers: { ...TOK, 'content-type': 'text/xml' } })).status, 415);
});
test('I5. Ключ API отклоняется и не попадает в журнал', async () => {
  const s = mk(); const lines = []; s.journalSink = (e) => lines.push(JSON.stringify(e));
  const r = await s.call('GetInventory', { appid: A, steamid: P1, key: 'SECRET-LOOKING-VALUE' }, { token: 'sim-publisher-token' });
  assert.equal(r.code, 'KEY_NOT_ACCEPTED');
  assert.ok(!lines.join('\n').includes('SECRET-LOOKING-VALUE')); assert.ok(!JSON.stringify(s.journal).includes('SECRET-LOOKING-VALUE'));
});
test('I6. Токены не выдаются через API: нет маршрутов для получения ключей/токенов', async () => {
  for (const u of ['/sim/control/token', '/sim/IInventoryService/GetToken/v1', '/sim/control/keys']) {
    const r = await http('GET', u, { headers: TOK }); assert.ok([404, 405].includes(r.status), u);
  }
  assert.ok(!JSON.stringify(sim.journal).includes('sim-publisher-token'), 'токен не пишется в журнал');
});
test('I7. Каждый вызов (и отказ) пишется в журнал с исходом', async () => {
  const s = mk();
  await s.call('GetInventory', { appid: A, steamid: P1 }, { token: 'sim-publisher-token' });
  await s.call('AddItem', { appid: A, steamid: P1, itemdefid: [100] }, { token: 'sim-readonly-token' });
  await s.call('AddItem', { appid: A, steamid: P1, itemdefid: [100] }, { token: 'sim-publisher-token' });
  const j = s.journal.slice(1);
  assert.deepEqual(j.map((e) => [e.method, e.outcome, e.code || null]), [['GetInventory', 'ok', null], ['AddItem', 'error', 'FORBIDDEN'], ['AddItem', 'ok', null]]);
  assert.equal(j[2].changes.length, 1); assert.equal(j[2].changes[0].before, null); assert.equal(j[2].actor, 'test_publisher');
});
test('I8. Сброс возвращает фикстуру; фикстура на диске не меняется', async () => {
  const s = mk();
  await s.call('ConsumeItem', { appid: A, steamid: P1, itemid: '7000000004', quantity: 5 }, { token: 'sim-publisher-token' });
  assert.equal(s.items.get('7000000004').state, 'removed');
  s.reset(); assert.equal(s.items.get('7000000004').quantity, 5); assert.equal(s.journal.length, 1);
  assert.equal(fs.readFileSync(path.join(__dirname, '..', 'data', 'invsvc_fixture.json'), 'utf8'), FX_TEXT);
});
test('I9. Детерминизм: одинаковый seed — одинаковые генераторы и itemid; другой seed — свой результат', async () => {
  const roll = async (seed) => { const s = mk(); s.reset({ seed }); const out = []; for (let i = 0; i < 12; i++) { const r = await s.call('AddItem', { appid: A, steamid: P1, itemdefid: [301] }, { token: 'sim-publisher-token' }); out.push(JSON.parse(r.body.response.item_json)[0].itemdefid); } return out.join(','); };
  assert.equal(await roll(42), await roll(42));
  const seeds = await Promise.all([1, 2, 3, 4, 5].map(roll)); assert.ok(new Set(seeds).size > 1, 'разные seed дают разные последовательности');
});
test('I10. Режим «задержка» реально ждёт; «временная ошибка» даёт Retry-After', async () => {
  const s = new InventoryServiceSim(FX); s.setScenario({ mode: 'delay', delayMs: 120 });
  const t = Date.now(); await s.call('GetInventory', { appid: A, steamid: P1 }, { token: 'sim-publisher-token' }); assert.ok(Date.now() - t >= 110);
  await http('POST', '/sim/control/scenario', { body: JSON.stringify({ mode: 'temporary_error', times: 1 }) });
  const r = await http('GET', `/sim/IInventoryService/GetInventory/v1?appid=${A}&steamid=${P1}`, { headers: TOK });
  assert.equal(r.status, 503); assert.equal(r.headers['Retry-After'], '1'); assert.equal(r.headers['X-Sim-Error-Code'], 'TEMPORARY_ERROR');
  assert.equal((await http('GET', `/sim/IInventoryService/GetInventory/v1?appid=${A}&steamid=${P1}`, { headers: TOK })).status, 200, 'times:1 — дальше снова успех');
});
test('I11. Управление: все режимы доступны, неверные параметры отклоняются', async () => {
  assert.deepEqual(MODES, ['success', 'empty_inventory', 'insufficient_items', 'version_conflict', 'invalid_operation', 'delay', 'temporary_error']);
  for (const bad of [{ mode: 'hack' }, { mode: 'delay', delayMs: 99999 }, { mode: 'success', methods: ['Nope'] }, { mode: 'success', times: 0 }]) {
    assert.equal((await http('POST', '/sim/control/scenario', { body: JSON.stringify(bad) })).status, 400, JSON.stringify(bad));
  }
  const r = JSON.parse((await http('POST', '/sim/control/reset', { body: JSON.stringify({ seed: 7, clock: '2027-01-01T00:00:00Z' }) })).body);
  assert.deepEqual([r.seed, r.clock], [7, '2027-01-01T00:00:00.000Z']);
  assert.equal(JSON.parse((await http('GET', '/sim/control/journal?since=0')).body).journal.length, 0);
});
test('I12. Фикстура: тестовые идентификаторы, без реальных SteamID и ключей', () => {
  for (const u of FX.users) assert.doesNotMatch(u.steamid, /^7656119/);
  assert.doesNotMatch(FX_TEXT, /steamLoginSecure|access_token|api_key|7656119\d{10}/i);
  for (const t of Object.keys(FX.tokens)) assert.match(t, /^sim-/);
});

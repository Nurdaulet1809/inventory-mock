'use strict';
// Offline tests of the client-side simulator (MockSteamInventoryClient). Local stubs only:
// in-process InventoryServiceSim on fake data, no network (tests/no-network.js + fetch counter), no appID/keys.
// Passing tests confirm the SIMULATOR's model of the public docs — NOT the behaviour of the real Steam API.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { InventoryServiceSim } = require('../src/invsvc/engine');
const { MockSteamInventoryClient, CLIENT_METHODS, NOT_ON_GAMESERVER, STEAMWORKS_ONLY, NOT_MODELLED } = require('../src/invsvc/clientSdk');

const FX = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'invsvc_fixture.json'), 'utf8'));
const P1 = '90000000000000001';
let net = 0; const rf = globalThis.fetch; globalThis.fetch = (...a) => { net++; return rf(...a); };
function mk(opts = {}) {
  const sim = new InventoryServiceSim(FX, { sleep: async () => {} });
  const c = new MockSteamInventoryClient({ backend: sim, identity: { steamid: P1, token: 'sim-client1-token' }, ...opts });
  return { sim, c };
}
const done = async (c, h) => { await c.runCallbacks(); return c.GetResultStatus(h); };

test('C0. Конструктор: только локальный бэкенд, тестовая личность, без чужих appID', () => {
  const sim = new InventoryServiceSim(FX);
  assert.throws(() => new MockSteamInventoryClient({ backend: {}, identity: { steamid: P1, token: 'sim-x' } }), /local InventoryServiceSim/);
  assert.throws(() => new MockSteamInventoryClient({ backend: sim, identity: { steamid: '76561197960287930', token: 'sim-x' } }), /fake test identity/);
  assert.throws(() => new MockSteamInventoryClient({ backend: { appid: 730, call() {} }, identity: { steamid: P1, token: 'sim-x' } }), /other apps/);
  assert.ok(CLIENT_METHODS.length >= 30);
});

test('C1. Дескриптор результата: pending → ok; GetResultItems до готовности — отказ; DestroyResult', async () => {
  const { c } = mk();
  const h = c.GetAllItems();
  assert.ok(h > 0); assert.equal(c.GetResultStatus(h), 'pending');
  assert.equal(c.GetResultItems(h), 0); assert.equal(c.lastError.code, 'NOT_READY');
  const fired = await c.runCallbacks();
  assert.deepEqual(fired, [{ type: 'ResultReady', handle: h, status: 'ok' }]);
  const r = c.GetResultItems(h); assert.equal(r.ok, true); assert.equal(r.items.length, 7);
  assert.deepEqual(c.GetResultItems(h, 3), { ok: false, required: 7 }, 'массив должен быть достаточного размера');
  assert.ok(c.GetResultTimestamp(h) > 1795000000);
  assert.equal(c.CheckResultSteamID(h, P1), true); assert.equal(c.CheckResultSteamID(h, '90000000000000002'), false);
  c.DestroyResult(h);
  assert.equal(c.GetResultStatus(h), 'invalid'); assert.equal(c.GetResultItems(h), 0); assert.equal(c.GetResultTimestamp(h), 0);
  assert.equal(c.GetResultStatus(999), 'invalid');
});

test('C2. GetAllItems: пустой инвентарь и временная ошибка через режимы симулятора', async () => {
  const { c, sim } = mk();
  sim.setScenario({ mode: 'empty_inventory', times: 1 });
  const e = c.GetAllItems(); assert.equal(await done(c, e), 'ok'); assert.deepEqual(c.GetResultItems(e).items, []);
  sim.setScenario({ mode: 'temporary_error', times: 1 });
  const t = c.GetAllItems(); assert.equal(await done(c, t), 'TEMPORARY_ERROR'); assert.deepEqual(c.GetResultItems(t).items, []);
});

test('C3. GetItemsByID: ввод, свои предметы, чужие отброшены', async () => {
  const { c } = mk();
  for (const bad of [[], ['x'], 'id', ['0']]) { assert.equal(c.GetItemsByID(bad), 0); assert.equal(c.lastError.code, 'INVALID_INPUT'); }
  const h = c.GetItemsByID(['7000000001', '7000000008']);
  assert.equal(await done(c, h), 'ok'); assert.deepEqual(c.GetResultItems(h).items.map((i) => i.itemId), ['7000000001']);
});

test('C4. Описания предметов: до загрузки — false/null; LoadItemDefinitions → колбэк; чтение свойств', async () => {
  const { c } = mk();
  assert.equal(c.GetItemDefinitionIDs(), false); assert.equal(c.lastError.code, 'DEFS_NOT_LOADED');
  assert.equal(c.GetItemDefinitionProperty(200, 'exchange'), null);
  assert.equal(c.LoadItemDefinitions(), true);
  assert.deepEqual(await c.runCallbacks(), [{ type: 'DefinitionUpdate' }]);
  assert.equal(c.GetItemDefinitionIDs().length, 13);
  assert.equal(c.GetItemDefinitionProperty(200, 'exchange'), '100x2,101;103x3');
  assert.match(c.GetItemDefinitionProperty(200), /exchange/);
  assert.equal(c.GetItemDefinitionProperty(999, 'name'), null);
});

test('C5. ConsumeItem: частично, нехватка, ввод; клиент меняет только свой инвентарь', async () => {
  const { c } = mk();
  const h = c.ConsumeItem('7000000004', 2); assert.equal(await done(c, h), 'ok'); assert.equal(c.GetResultItems(h).items[0].quantity, 3);
  const no = c.ConsumeItem('7000000004', 9); assert.equal(await done(c, no), 'INSUFFICIENT_ITEMS');
  const all = c.ConsumeItem('7000000004', 3); assert.equal(await done(c, all), 'ok'); assert.deepEqual(c.GetResultItems(all).items[0].flags, { removed: true, consumed: true, noTrade: false });
  assert.equal(c.ConsumeItem('7000000004', 0), 0); assert.equal(c.ConsumeItem('abc', 1), 0);
  const foreign = mk({ });
  foreign.c.identity = { steamid: '90000000000000002', token: 'sim-client1-token' };
  const f = foreign.c.ConsumeItem('7000000009', 1); assert.equal(await done(foreign.c, f), 'FORBIDDEN', 'токен клиента не даёт менять чужой инвентарь');
});

test('C6. ExchangeItems: ровно один выход с количеством 1; рецепт; нет рецепта', async () => {
  const { c } = mk();
  assert.equal(c.ExchangeItems([{ itemDefId: 200 }, { itemDefId: 201 }], [{ itemId: '7000000001', quantity: 1 }]), 0);
  assert.equal(c.ExchangeItems([{ itemDefId: 200, quantity: 2 }], [{ itemId: '7000000001', quantity: 1 }]), 0);
  assert.equal(c.ExchangeItems([{ itemDefId: 200 }], []), 0);
  const ok = c.ExchangeItems([{ itemDefId: 200 }], [{ itemId: '7000000001', quantity: 1 }, { itemId: '7000000002', quantity: 1 }, { itemId: '7000000003', quantity: 1 }]);
  assert.equal(await done(c, ok), 'ok'); assert.equal(c.GetResultItems(ok).items.at(-1).itemDefId, 200);
  const bad = c.ExchangeItems([{ itemDefId: 200 }], [{ itemId: '7000000006', quantity: 1 }]);
  assert.equal(await done(c, bad), 'NO_MATCHING_RECIPE');
});

test('C7. TransferItemQuantity: разделение и объединение одного itemdef; разные itemdef — отказ', async () => {
  const { c } = mk();
  const s = c.TransferItemQuantity('7000000004', 2); assert.equal(await done(c, s), 'ok');
  const newId = c.GetResultItems(s).items[1].itemId;
  const m = c.TransferItemQuantity(newId, 2, '7000000004'); assert.equal(await done(c, m), 'ok'); assert.equal(c.GetResultItems(m).items[1].quantity, 5);
  const d = c.TransferItemQuantity('7000000001', 1, '7000000003'); assert.equal(await done(c, d), 'INVALID_OPERATION');
  assert.equal(c.TransferItemQuantity('7000000004', 0), 0);
});

test('C8. Промо: AddPromoItem, AddPromoItems, GrantPromoItems (успех и без выдачи), доступные промо', async () => {
  const { c } = mk();
  const e = c.RequestEligiblePromoItemDefinitionsIDs(P1);
  assert.equal(c.GetEligiblePromoItemDefinitionIDs(e), null, 'до колбэка — null');
  assert.deepEqual(await c.runCallbacks(), [{ type: 'EligiblePromoItemDefIDs', handle: e, status: 'ok' }]);
  assert.deepEqual(c.GetEligiblePromoItemDefinitionIDs(e).sort(), [400, 401, 402]);
  assert.equal(c.RequestEligiblePromoItemDefinitionsIDs('123'), 0); assert.equal(c.lastError.code, 'INVALID_STEAMID');
  const g = c.GrantPromoItems(); assert.equal(await done(c, g), 'ok'); assert.deepEqual(c.GetResultItems(g).items.map((i) => i.itemDefId).sort(), [401, 402]);
  const g2 = c.GrantPromoItems(); assert.equal(await done(c, g2), 'ok'); assert.deepEqual(c.GetResultItems(g2).items, [], 'успех, даже если выдавать нечего');
  const one = c.AddPromoItem(400); assert.equal(await done(c, one), 'ok');
  const again = c.AddPromoItem(400); assert.equal(await done(c, again), 'INVALID_OPERATION');
  const fresh = mk(); const many = fresh.c.AddPromoItems([400, 401]); assert.equal(await done(fresh.c, many), 'ok');
  assert.deepEqual(fresh.c.GetResultItems(many).items.map((i) => i.itemDefId), [400, 401]);
  assert.equal(c.AddPromoItem(0), 0); assert.equal(c.AddPromoItems([]), 0);
});

test('C9. Транзакция свойств: типы значений, удаление, повторная отправка, неверные значения', async () => {
  const { c } = mk();
  const u = c.StartUpdateProperties();
  assert.equal(c.SetProperty(u, '7000000001', 'fx', 'glow'), true);
  assert.equal(c.SetProperty(u, '7000000001', 'lvl', 3), true);
  assert.equal(c.SetProperty(u, '7000000001', 'hot', true), true);
  assert.equal(c.SetProperty(u, '7000000001', 'w', 0.25), true);
  assert.equal(c.SetProperty(u, '7000000001', 'bad name', 1), false);
  assert.equal(c.SetProperty(u, '7000000001', 'obj', {}), false);
  const h = c.SubmitUpdateProperties(u); assert.equal(await done(c, h), 'ok');
  assert.equal(c.GetResultItemProperty(h, 0, 'fx'), 'glow'); assert.equal(c.GetResultItemProperty(h, 0, 'lvl'), '3');
  assert.equal(c.GetResultItemProperty(h, 0), 'fx,lvl,hot,w'); assert.equal(c.GetResultItemProperty(h, 5, 'fx'), null);
  assert.equal(c.SubmitUpdateProperties(u), 0, 'повторная отправка той же транзакции');
  assert.equal(c.SetProperty(u, '7000000001', 'x', 1), false, 'после отправки транзакция закрыта');
  const u2 = c.StartUpdateProperties(); assert.equal(c.RemoveProperty(u2, '7000000001', 'fx'), true);
  const h2 = c.SubmitUpdateProperties(u2); assert.equal(await done(c, h2), 'ok'); assert.equal(c.GetResultItemProperty(h2, 0, 'fx'), null);
  assert.equal(c.SubmitUpdateProperties(c.StartUpdateProperties()), 0, 'пустая транзакция');
});

test('C10. Режим игрового сервера: перечисленные в документации методы возвращают 0', async () => {
  const { c } = mk({ gameServer: true });
  for (const m of NOT_ON_GAMESERVER.filter((x) => !STEAMWORKS_ONLY.includes(x))) {
    const args = { GetItemsByID: [['7000000001']], ConsumeItem: ['7000000001', 1], ExchangeItems: [[{ itemDefId: 200 }], [{ itemId: '7000000001', quantity: 1 }]], TransferItemQuantity: ['7000000004', 1], AddPromoItem: [400], AddPromoItems: [[400]], GrantPromoItems: [] }[m];
    assert.equal(c[m](...args), 0, m); assert.equal(c.lastError.code, 'NOT_ON_GAMESERVER', m);
  }
  const h = c.GetAllItems(); assert.equal(await done(c, h), 'ok', 'GetAllItems в списке не значится');
});

test('C11. Методы, требующие Steamworks, и немоделируемые — всегда 0 с причиной', () => {
  const { c } = mk();
  for (const m of STEAMWORKS_ONLY) { assert.equal(c[m](), 0, m); assert.equal(c.lastError.code, 'STEAMWORKS_REQUIRED', m); }
  for (const m of NOT_MODELLED) { assert.equal(c[m](), 0, m); assert.equal(c.lastError.code, 'NOT_MODELLED', m); }
});

test('C12. Серверные операции клиенту недоступны: выдача AddItem и Consolidate', async () => {
  const sim = new InventoryServiceSim(FX);
  const add = await sim.call('AddItem', { appid: 9990001, steamid: P1, itemdefid: [100] }, { token: 'sim-client1-token' });
  assert.equal(add.code, 'FORBIDDEN');
  const con = await sim.call('Consolidate', { appid: 9990001, steamid: P1, itemdefid: [103] }, { token: 'sim-client1-token' });
  assert.equal(con.code, 'FORBIDDEN');
});

test('C13. Сеть не использовалась', () => { assert.equal(net, 0); });

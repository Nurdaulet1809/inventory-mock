'use strict';
// Unit tests of Steam-Inventory-style operations through MockInventoryProvider.
// Backend = local in-process simulator (src/invsvc/engine.js) on fake data; NO network:
//   * fetchImpl given to the provider throws and counts calls (must stay 0)
//   * globalThis.fetch is wrapped and counted (must stay 0)
//   * tests run with tests/no-network.js preloaded (any http/https/net use throws)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { InventoryServiceSim } = require('../src/invsvc/engine');
const { MockInventoryProvider } = require('../src/providers/MockInventoryProvider');
const { InventoryProvider, LOCAL_OPS, STEAMWORKS_ONLY } = require('../src/providers/InventoryProvider');
const { SteamInventoryProvider, REQUIREMENTS } = require('../src/providers/SteamInventoryProvider');

const FX = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'invsvc_fixture.json'), 'utf8'));
const P1 = '90000000000000001';
let netCalls = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = (...a) => { netCalls++; return realFetch(...a); };
const noFetch = () => { netCalls++; throw new Error('network must not be used'); };

function mk({ token = 'sim-publisher-token', steamid = P1, sleep = async () => {} } = {}) {
  const sim = new InventoryServiceSim(FX, { sleep });
  const p = new MockInventoryProvider({ fetchImpl: noFetch, inventoryService: sim, identity: { steamid, token } });
  return { sim, p };
}
const code = (c) => (e) => { assert.equal(e.code, c, `${e.code}: ${e.message}`); return true; };

// ---------------- contract & isolation ----------------
test('M0. Контракт: все локальные операции есть в базовом классе и реализованы в Mock', () => {
  const { p } = mk();
  for (const op of LOCAL_OPS) {
    assert.equal(typeof InventoryProvider.prototype[op], 'function', op);
    assert.notEqual(MockInventoryProvider.prototype[op], InventoryProvider.prototype[op], `Mock реализует ${op}`);
    assert.equal(typeof p[op], 'function');
  }
});
test('M0b. Провайдер принимает только локальный бэкенд и тестовую личность', () => {
  const sim = new InventoryServiceSim(FX);
  assert.throws(() => new MockInventoryProvider({ fetchImpl: noFetch, inventoryService: () => {}, identity: { steamid: P1, token: 'sim-publisher-token' } }), /local in-process backend/);
  assert.throws(() => new MockInventoryProvider({ fetchImpl: noFetch, inventoryService: sim, identity: { steamid: '76561197960287930', token: 'sim-publisher-token' } }), /fake test identity/);
  assert.throws(() => new MockInventoryProvider({ fetchImpl: noFetch, inventoryService: sim, identity: { steamid: P1, token: 'real-key' } }), /fake test identity/);
  for (const appid of [730, 480]) assert.throws(() => new MockInventoryProvider({ fetchImpl: noFetch, inventoryService: { appid, call() {} }, identity: { steamid: P1, token: 'sim-x' } }), /другому приложению/);
  const plain = new MockInventoryProvider({ fetchImpl: noFetch });
  return assert.rejects(() => plain.getAllItems(), code('NO_LOCAL_BACKEND'));
});

// ---------------- getAllItems ----------------
test('M1. getAllItems: успех (7 предметов), пустой инвентарь, временная ошибка, задержка', async () => {
  const { sim, p } = mk();
  const r = await p.getAllItems();
  assert.equal(r.items.length, 7); assert.ok(r.items.every((i) => i.accountid === P1 && i.appid === 9990001));
  sim.setScenario({ mode: 'empty_inventory', times: 1 }); assert.deepEqual((await p.getAllItems()).items, []);
  sim.setScenario({ mode: 'temporary_error', times: 1 });
  await assert.rejects(() => p.getAllItems(), (e) => e.code === 'TEMPORARY_ERROR' && e.http === 503 && e.retryable === true);
  assert.equal((await p.getAllItems()).items.length, 7, 'после times:1 — снова успех');
  const slow = mk({ sleep: (ms) => new Promise((res) => setTimeout(res, ms)) });
  slow.sim.setScenario({ mode: 'delay', delayMs: 60 }); const t = Date.now();
  assert.equal((await slow.p.getAllItems()).items.length, 7); assert.ok(Date.now() - t >= 55);
});
test('M1b. getAllItems: личность игрока читает только свой инвентарь', async () => {
  const self = mk({ token: 'sim-player1-token' });
  assert.equal((await self.p.getAllItems()).items.length, 7);
  const other = mk({ token: 'sim-player1-token', steamid: '90000000000000002' });
  await assert.rejects(() => other.p.getAllItems(), code('FORBIDDEN'));
});

// ---------------- getItemsByID ----------------
test('M2. getItemsByID: вход, успех, чужие/неизвестные id отброшены', async () => {
  const { p } = mk();
  for (const bad of [[], 'x', ['abc'], ['0'], Array(101).fill('7000000001')]) await assert.rejects(() => p.getItemsByID(bad), code('INVALID_INPUT'), JSON.stringify(bad).slice(0, 30));
  const r = await p.getItemsByID(['7000000001', '7000000008', '7999999999']);
  assert.deepEqual(r.items.map((i) => i.itemid), ['7000000001']);
});

// ---------------- getItemDefinitions / getQuantity ----------------
test('M3. getItemDefinitions: все, фильтр, неверный вход', async () => {
  const { p } = mk();
  assert.equal((await p.getItemDefinitions()).items.length, 13);
  const f = await p.getItemDefinitions([200]); assert.equal(f.items[0].exchange, '100x2,101;103x3');
  await assert.rejects(() => p.getItemDefinitions('200'), code('INVALID_INPUT'));
  await assert.rejects(() => p.getItemDefinitions([-1]), code('INVALID_INPUT'));
});
test('M4. getQuantity: суммы по типам, неизвестный itemdef — отказ, пустой режим — нули', async () => {
  const { sim, p } = mk();
  const q = Object.fromEntries((await p.getQuantity([100, 102, 103])).items.map((x) => [x.itemdefid, x.quantity]));
  assert.deepEqual(q, { 100: 2, 102: 5, 103: 3 });
  await assert.rejects(() => p.getQuantity([999]), code('UNKNOWN_ITEMDEF'));
  await assert.rejects(() => p.getQuantity([]), code('INVALID_INPUT'));
  sim.setScenario({ mode: 'empty_inventory', times: 1 }); assert.equal((await p.getQuantity([102])).items[0].quantity, 0);
});

// ---------------- addItems (trusted-server semantics) ----------------
test('M5. addItems: набор раскрывается, requestid идемпотентен, права и лицензия проверяются', async () => {
  const { p, sim } = mk();
  const r = await p.addItems([300], { requestId: '501' });
  assert.equal(r.replayed, false); assert.deepEqual(r.items.map((i) => i.itemdefid).sort(), ['100', '100', '101', '102']);
  const again = await p.addItems([300], { requestId: '501' }); assert.equal(again.replayed, true);
  assert.equal(sim.journal.filter((e) => e.method === 'AddItem' && e.outcome === 'ok' && e.changes.length).length, 1, 'повтор ничего не создал');
  await assert.rejects(() => p.addItems([999]), code('UNKNOWN_ITEMDEF'));
  await assert.rejects(() => p.addItems([]), code('INVALID_INPUT'));
  await assert.rejects(() => p.addItems([100], { requestId: 'x' }), code('INVALID_INPUT'));
  await assert.rejects(() => mk({ token: 'sim-readonly-token' }).p.addItems([100]), code('FORBIDDEN'));
  await assert.rejects(() => mk({ steamid: '90000000000000003' }).p.addItems([100]), code('NO_APP_LICENSE'));
  sim.setScenario({ mode: 'invalid_operation', times: 1 }); await assert.rejects(() => p.addItems([100]), code('INVALID_OPERATION'));
});

// ---------------- consumeItem ----------------
test('M6. consumeItem: частично, полностью (removed), нехватка, повтор, конфликт, ввод', async () => {
  const { p, sim } = mk();
  assert.equal((await p.consumeItem('7000000004', 2)).items[0].quantity, 3);
  await assert.rejects(() => p.consumeItem('7000000004', 4), code('INSUFFICIENT_ITEMS'));
  const all = await p.consumeItem('7000000004', 3, { requestId: '777' });
  assert.equal(all.items[0].state, 'removed');
  assert.equal((await p.consumeItem('7000000004', 3, { requestId: '777' })).replayed, true);
  await assert.rejects(() => p.consumeItem('7000000004', 1), code('INVALID_OPERATION'));
  await assert.rejects(() => p.consumeItem('7000000008', 1), code('ITEM_NOT_FOUND'));
  for (const [id, q] of [['x', 1], ['7000000001', 0], ['7000000001', 1.5], ['7000000001', -1]]) await assert.rejects(() => p.consumeItem(id, q), code('INVALID_INPUT'));
  sim.setScenario({ mode: 'version_conflict', times: 1 }); await assert.rejects(() => p.consumeItem('7000000001', 1), code('VERSION_CONFLICT'));
});

// ---------------- exchangeItems ----------------
test('M7. exchangeItems: рецепт по itemdef, по тегам, нет рецепта, нехватка, ввод', async () => {
  const { p } = mk();
  const r = await p.exchangeItems({ materials: [{ itemId: '7000000005', quantity: 1 }, { itemId: '7000000006', quantity: 1 }, { itemId: '7000000007', quantity: 1 }], outputItemDefId: 200 });
  const out = r.items.find((i) => i.itemdefid === '200'); assert.equal(out.origin, 'exchange'); assert.equal(out.trade_restricted_until, '20261125T000000Z');
  assert.equal((await p.exchangeItems({ materials: [{ itemId: '7000000004', quantity: 5 }], outputItemDefId: 201 })).items.at(-1).itemdefid, '201');
  await assert.rejects(() => p.exchangeItems({ materials: [{ itemId: '7000000001', quantity: 1 }], outputItemDefId: 200 }), code('NO_MATCHING_RECIPE'));
  await assert.rejects(() => p.exchangeItems({ materials: [{ itemId: '7000000001', quantity: 1 }], outputItemDefId: 100 }), code('NO_MATCHING_RECIPE'));
  await assert.rejects(() => p.exchangeItems({ materials: [{ itemId: '7000000001', quantity: 9 }], outputItemDefId: 200 }), code('INSUFFICIENT_ITEMS'));
  for (const spec of [{}, { materials: [], outputItemDefId: 200 }, { materials: [{ itemId: '7000000001', quantity: 1 }, { itemId: '7000000001', quantity: 1 }], outputItemDefId: 200 }, { materials: [null], outputItemDefId: 200 }, { materials: [{ itemId: '7000000001', quantity: 1 }], outputItemDefId: 'x' }]) {
    await assert.rejects(() => p.exchangeItems(spec), code('INVALID_INPUT'), JSON.stringify(spec));
  }
});

// ---------------- transferItemQuantity ----------------
test('M8. transferItemQuantity: разделить, объединить, разные itemdef, нехватка, ввод', async () => {
  const { p } = mk();
  const split = await p.transferItemQuantity('7000000004', 2);
  const newId = split.items[1].itemid; assert.deepEqual(split.items.map((i) => i.quantity), [3, 2]);
  const merge = await p.transferItemQuantity(newId, 2, '7000000004');
  assert.equal(merge.items[0].state, 'removed'); assert.equal(merge.items[1].quantity, 5);
  await assert.rejects(() => p.transferItemQuantity('7000000001', 1, '7000000003'), code('INVALID_OPERATION'));
  await assert.rejects(() => p.transferItemQuantity('7000000004', 9), code('INSUFFICIENT_ITEMS'));
  await assert.rejects(() => p.transferItemQuantity('7000000001', 1), code('INVALID_OPERATION'), 'нельзя «разделить» всю стопку');
  await assert.rejects(() => p.transferItemQuantity('7000000004', 1, '7000000004'), code('INVALID_INPUT'));
  await assert.rejects(() => p.transferItemQuantity('7000000004', 0), code('INVALID_INPUT'));
});

// ---------------- consolidate ----------------
test('M9. consolidate: без force пропускает ограниченные, с force объединяет, ввод', async () => {
  const { p } = mk();
  assert.equal((await p.consolidate([103])).items.length, 2);
  const f = await p.consolidate([103], { force: true });
  assert.ok(f.items.some((i) => i.quantity === 3 && i.trade_restricted_until));
  await assert.rejects(() => p.consolidate([]), code('INVALID_INPUT'));
  await assert.rejects(() => p.consolidate([999]), code('UNKNOWN_ITEMDEF'));
});

// ---------------- updateItemProperties ----------------
test('M10. updateItemProperties: типы значений, удаление, конфликт timestamp, лимит, ввод', async () => {
  const { p, sim } = mk();
  const ts = Math.floor(new Date(FX.clock).getTime() / 1000) + 100;
  const r = await p.updateItemProperties([{ itemId: '7000000001', name: 'fx', value: 'glow' }, { itemId: '7000000001', name: 'lvl', value: 3 }, { itemId: '7000000001', name: 'hot', value: true }, { itemId: '7000000001', name: 'w', value: 0.5 }], { timestamp: ts });
  assert.deepEqual(JSON.parse(r.items[0].dynamic_props), { fx: 'glow', lvl: 3, hot: true, w: 0.5 });
  const rm = await p.updateItemProperties([{ itemId: '7000000001', name: 'fx', remove: true }], { timestamp: ts + 10 });
  assert.equal(JSON.parse(rm.items[0].dynamic_props).fx, undefined);
  await assert.rejects(() => p.updateItemProperties([{ itemId: '7000000001', name: 'x', value: 1 }], { timestamp: ts - 200 }), code('VERSION_CONFLICT'));
  for (const [u, o] of [[[], { timestamp: ts }], [[{ itemId: '7000000001', name: 'bad name', value: 1 }], { timestamp: ts }], [[{ itemId: '7000000001', name: 'x', value: {} }], { timestamp: ts }], [[{ itemId: '7000000001', name: 'x', value: 1 }], {}], [[{ itemId: '7000000001', name: 'x', value: NaN }], { timestamp: ts }]]) {
    await assert.rejects(() => p.updateItemProperties(u, o), code('INVALID_INPUT'));
  }
  let limited = null;
  for (let i = 0; i < 12 && !limited; i++) { try { await p.updateItemProperties([{ itemId: '7000000002', name: 'n', value: i }], { timestamp: ts + 50 }); } catch (e) { limited = e; } }
  assert.equal(limited.code, 'RATE_LIMITED'); assert.equal(limited.retryable, true);
  assert.ok(sim.journal.some((e) => e.method === 'ModifyItems' && e.code === 'RATE_LIMITED'));
});

// ---------------- promo ----------------
test('M11. addPromoItem / addPromoItems / grantPromoItems: правила promo, однократность, ввод', async () => {
  const { p } = mk();
  const g = await p.grantPromoItems(); assert.deepEqual(g.items.map((i) => i.itemdefid).sort(), ['401', '402']);
  assert.deepEqual((await p.grantPromoItems()).items, [], 'повторно ничего не выдаётся');
  assert.equal((await p.addPromoItem(400)).items[0].itemdefid, '400');
  await assert.rejects(() => p.addPromoItem(400), code('INVALID_OPERATION'));
  await assert.rejects(() => p.addPromoItem(100), code('INVALID_OPERATION'));
  await assert.rejects(() => p.addPromoItem(0), code('INVALID_INPUT'));
  await assert.rejects(() => mk({ steamid: '90000000000000002' }).p.addPromoItem(402), code('INVALID_OPERATION'));
  const fresh = mk(); await assert.rejects(() => fresh.p.addPromoItems([400, 100]), code('INVALID_OPERATION'));
  await assert.rejects(() => fresh.p.addPromoItems([]), code('INVALID_INPUT'));
});

// ---------------- methods that need Steamworks ----------------
test('M12. Методы, требующие Steamworks, в Mock не «притворяются»: STEAMWORKS_REQUIRED с условиями', async () => {
  const { p } = mk();
  for (const op of Object.keys(STEAMWORKS_ONLY)) {
    await assert.rejects(() => p[op](), (e) => e.code === 'STEAMWORKS_REQUIRED' && e.requirements.common.length >= 3 && e.requirements.needs.length >= 1, op);
  }
  const sp = await p.startPurchase().catch((e) => e); assert.equal(sp.requirements.sandbox, true);
  assert.deepEqual(Object.entries(STEAMWORKS_ONLY).filter(([, v]) => v.sandbox).map(([k]) => k), ['startPurchase']);
});
test('M13. SteamInventoryProvider выключен; для каждой операции перечислены условия', async () => {
  assert.throws(() => new SteamInventoryProvider(), /disabled/);
  for (const op of [...LOCAL_OPS, ...Object.keys(STEAMWORKS_ONLY)]) assert.ok(Array.isArray(REQUIREMENTS[op]) && REQUIREMENTS[op].length, op);
  const fake = Object.create(SteamInventoryProvider.prototype);
  await assert.rejects(() => fake.consumeItem('1', 1), (e) => e.code === 'NOT_IMPLEMENTED' && e.requirements.needs.length > 0);
});

// ---------------- no network ----------------
test('M14. Ни одного сетевого вызова за все тесты провайдера', () => {
  assert.equal(netCalls, 0);
});

test('M15. Именованный предмет AK-47 | Inheritance: определение, выдача, удаление через провайдер', async () => {
  const { p } = mk();
  const def = (await p.getItemDefinitions([110])).items[0];
  assert.equal(def.name, 'AK-47 | Inheritance');
  assert.equal(def.market_hash_name, 'AK-47 | Inheritance (Minimal Wear)');
  const added = await p.addItems([110], { requestId: '70110' });
  assert.equal(added.items.length, 1); assert.equal(added.items[0].itemdefid, '110');
  const itemid = added.items[0].itemid;
  assert.equal((await p.addItems([110], { requestId: '70110' })).replayed, true, 'идемпотентно');
  assert.deepEqual((await p.getItemsByID([itemid])).items.map((i) => i.itemid), [itemid]);
  const del = await p.consumeItem(itemid, 1);
  assert.equal(del.items[0].state, 'removed');
  assert.deepEqual((await p.getItemsByID([itemid])).items, [], 'после удаления не возвращается');
  await assert.rejects(() => p.consumeItem(itemid, 1), (e) => e.code === 'INVALID_OPERATION');
});

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { MockSteamApi, OFFER } = require('../src/mockSteamApi');
const SF = require('../src/steamFormat');

const DB_PATH = path.join(__dirname, '..', 'data', 'steam_mock_db.json');
const DB_TEXT = fs.readFileSync(DB_PATH, 'utf8');
const DB = JSON.parse(DB_TEXT);
const NOW = new Date('2026-11-18T12:00:00Z');
const mk = () => new MockSteamApi(DB, { now: () => NOW, timeoutDelayMs: 30, delayMs: 20 });
const call = async (api, m, p, q, b, token) => {
  const r = await api.handle(m, p, q || {}, b || null, token ? { authorization: 'Bearer ' + token } : {});
  return { ...r, json: (() => { try { return JSON.parse(r.body); } catch { return undefined; } })() };
};
const login = async (api, u = 'test_user', p = 'test-only-123') => (await call(api, 'POST', '/mock/login', {}, { username: u, password: p })).json.token;
const inv = (api, u = 'test_user', q = {}) => call(api, 'GET', `/mock/inventory/${u}/730/2`, { l: 'russian', count: 75, ...q });
const ids = async (api, u = 'test_user') => SF.parseInventory((await inv(api, u)).json, NOW).items.map((i) => i.assetid).sort();

// ---- Формат Steam ----
test('Ф1. Ответ инвентаря: assets + descriptions + total + success', async () => {
  const r = await inv(mk());
  assert.equal(r.status, 200);
  const j = r.json;
  assert.equal(j.success, 1); assert.equal(j.total_inventory_count, 30); assert.equal(j.assets.length, 30);
  assert.deepEqual(Object.keys(j.assets[0]).sort(), ['amount', 'appid', 'assetid', 'classid', 'contextid', 'instanceid']);
  assert.equal(j.assets[0].assetid, '100000000031', 'новые assetid идут первыми');
  assert.equal(j.descriptions.length, 20, 'одинаковые предметы — одно описание');
});
test('Ф2. Теги AK-47 | Наследство: Rarity_Ancient_Weapon, WearCategory1, weapon_ak47, normal', async () => {
  const d = (await inv(mk())).json.descriptions.find((x) => x.classid === '9000001');
  const tag = (c) => d.tags.find((t) => t.category === c).internal_name;
  assert.equal(d.market_hash_name, 'AK-47 | Inheritance (Minimal Wear)');
  assert.equal(tag('Rarity'), 'Rarity_Ancient_Weapon'); assert.equal(tag('Exterior'), 'WearCategory1');
  assert.equal(tag('Weapon'), 'weapon_ak47'); assert.equal(tag('Quality'), 'normal');
  assert.equal(d.tradable, 1); assert.equal(d.marketable, 1); assert.equal(d.market_tradable_restriction, 7);
});
test('Ф3. Разбор: StatTrak™ с ограничением — tradable/marketable = false, есть текст ограничения', async () => {
  const items = SF.parseInventory((await inv(mk())).json, NOW).items;
  const st = items.find((i) => i.assetid === '100000000002');
  assert.equal(st.statTrak, true); assert.equal(st.tradable, false); assert.equal(st.marketable, false);
  assert.match(st.holdText, /после 2099-01-01/); assert.equal(st.exterior, 'Поношенное');
  const medal = items.find((i) => i.assetid === '100000000009');
  assert.equal(medal.tradable, false); assert.equal(medal.marketable, false);
});
test('Ф4. Постраничная загрузка: count=3 → 10 страниц без пересечений', async () => {
  const api = mk(); const seen = []; let start; let pages = 0;
  do {
    const j = (await inv(api, 'test_user', { count: 3, ...(start ? { start_assetid: start } : {}) })).json;
    seen.push(...j.assets.map((a) => a.assetid)); start = j.more_items ? j.last_assetid : null; pages++;
  } while (start);
  assert.equal(pages, 10); assert.equal(seen.length, 30); assert.equal(new Set(seen).size, 30);
});
test('Ф5. Пустой инвентарь: нет ключей assets/descriptions, total 0', async () => {
  const j = (await inv(mk(), 'test_empty')).json;
  assert.deepEqual(j, { total_inventory_count: 0, success: 1, rwgrsn: -2 });
  assert.deepEqual(SF.parseInventory(j).items, []);
});
test('Ф6. Закрытый инвентарь: 403 и тело null', async () => {
  const r = await inv(mk(), 'test_private');
  assert.equal(r.status, 403); assert.equal(r.body, 'null');
  assert.throws(() => SF.parseInventory(null), /закрыт/);
});
test('Ф7. Неверный appid/contextid → 400', async () => {
  assert.equal((await call(mk(), 'GET', '/mock/inventory/test_user/440/2')).status, 400);
});

// ---- Сбои ----
test('С1. 429: первые 2 запроса отклонены с Retry-After, третий успешен', async () => {
  const api = mk(); await call(api, 'POST', '/mock/scenario', {}, { mode: 'rate_limit' });
  const a = await inv(api), b = await inv(api), c = await inv(api);
  assert.deepEqual([a.status, b.status, c.status], [429, 429, 200]); assert.equal(a.headers['Retry-After'], '1');
});
for (const [mode, check] of [
  ['server_error', (r) => r.status === 500],
  ['success_false', (r) => r.status === 200 && r.json.success === false],
  ['bad_json', (r) => r.status === 200 && r.json === undefined],
]) {
  test(`С2. Сбой ${mode}`, async () => {
    const api = mk(); await call(api, 'POST', '/mock/scenario', {}, { mode }); assert.ok(check(await inv(api)));
  });
}
test('С3. Таймаут: ответ приходит с задержкой', async () => {
  const api = mk(); await call(api, 'POST', '/mock/scenario', {}, { mode: 'timeout' });
  const t = Date.now(); await inv(api); assert.ok(Date.now() - t >= 25);
});
test('С4. Нет описания для части предметов: разбор не падает, отдаёт список пропущенных', async () => {
  const api = mk(); await call(api, 'POST', '/mock/scenario', {}, { mode: 'missing_descriptions' });
  const p = SF.parseInventory((await inv(api)).json, NOW);
  assert.deepEqual(p.missing.sort(), ['100000000015', '100000000016', '100000000017']); assert.equal(p.items.length, 27);
});
test('С5. Неизвестный сценарий отклоняется', async () => {
  assert.equal((await call(mk(), 'POST', '/mock/scenario', {}, { mode: 'hack' })).status, 400);
});

// ---- Вход ----
test('В1. Вход: только test_*, неверный пароль — 401, без токена действия — 401', async () => {
  const api = mk();
  assert.equal((await call(api, 'POST', '/mock/login', {}, { username: 'real_login', password: 'x' })).status, 403);
  assert.equal((await call(api, 'POST', '/mock/login', {}, { username: 'test_user', password: 'bad' })).status, 401);
  assert.match(await login(api), /^mock-session-test_user-/);
  assert.equal((await call(api, 'POST', '/mock/market/sellitem', {}, { assetid: '100000000001', price: 100 })).status, 401);
  assert.equal((await call(api, 'GET', '/mock/me', {}, null, 'forged-token')).status, 401);
});

// ---- Торговая площадка ----
test('Р1. Комиссия: 5% Steam + 10% игры, минимум 1; покупатель 115,00 ₸ → продавцу 100,00 ₸', () => {
  assert.deepEqual(SF.netFromBuyerPrice(11500), { net: 10000, steam: 500, game: 1000, buyerPays: 11500 });
  assert.equal(SF.netFromBuyerPrice(3).net, 1);
  assert.throws(() => SF.netFromBuyerPrice(2), RangeError);
});
test('Р2. Продажа: лот → подтверждение → покупка; предмет уходит сразу, деньги — после покупки', async () => {
  const api = mk(); const t = await login(api);
  const r = (await call(api, 'POST', '/mock/market/sellitem', {}, { assetid: '100000000001', price: 2875000 }, t)).json;
  assert.equal(r.requires_confirmation, 1); assert.equal(r.net, 2500000);
  assert.ok(!(await ids(api)).includes('100000000001'));
  assert.equal((await call(api, 'POST', '/mock/simulate/buy_listing', {}, { listingid: r.listingid })).status, 400, 'без подтверждения не купить');
  assert.equal((await call(api, 'POST', '/mock/confirm', {}, { type: 'listing', id: r.listingid }, t)).status, 200);
  assert.equal((await call(api, 'POST', '/mock/simulate/buy_listing', {}, { listingid: r.listingid })).status, 200);
  assert.equal((await call(api, 'GET', '/mock/me', {}, null, t)).json.wallet, 2500000);
});
test('Р3. Снятие лота: предмет возвращается с новым assetid', async () => {
  const api = mk(); const t = await login(api);
  const { listingid } = (await call(api, 'POST', '/mock/market/sellitem', {}, { assetid: '100000000005', price: 500000 }, t)).json;
  const r = (await call(api, 'POST', '/mock/market/removelisting', {}, { listingid }, t)).json;
  assert.notEqual(r.assetid, '100000000005');
  const list = await ids(api); assert.ok(list.includes(r.assetid)); assert.ok(!list.includes('100000000005'));
});
test('Р4. Запреты продажи: ограничение, не для площадки, чужой предмет, низкая цена', async () => {
  const api = mk(); const t = await login(api);
  const sell = async (assetid, price = 10000) => (await call(api, 'POST', '/mock/market/sellitem', {}, { assetid, price }, t)).json.code;
  assert.equal(await sell('100000000002'), 'TRADE_HOLD');
  assert.equal(await sell('100000000009'), 'NOT_MARKETABLE');
  assert.equal(await sell('100000000004'), 'NOT_OWNER');
  assert.equal(await sell('100000000001', 2), 'BAD_PRICE');
});

// ---- Обмены ----
test('О1. Обмен: создание → подтверждение → принятие партнёром; новые assetid и ограничение 7 дней', async () => {
  const api = mk(); const t = await login(api);
  const o = (await call(api, 'POST', '/mock/tradeoffer/new', {}, { partner: 'test_partner', give: ['100000000001'], receive: ['100000000004'] }, t)).json;
  assert.equal(o.needs_mobile_confirmation, true);
  assert.equal((await call(api, 'POST', '/mock/simulate/respond_offer', {}, { tradeofferid: o.tradeofferid, accept: true })).status, 400, 'без подтверждения не принять');
  await call(api, 'POST', '/mock/confirm', {}, { type: 'offer', id: o.tradeofferid }, t);
  const acc = (await call(api, 'POST', '/mock/simulate/respond_offer', {}, { tradeofferid: o.tradeofferid, accept: true })).json;
  assert.equal(acc.state, OFFER.Accepted);
  const newAk = acc.mapping['100000000001'], newM4 = acc.mapping['100000000004'];
  assert.ok((await ids(api, 'test_partner')).includes(newAk));
  const mine = SF.parseInventory((await inv(api)).json, NOW).items;
  const m4 = mine.find((i) => i.assetid === newM4);
  assert.equal(m4.name, 'M4A4 | Макетный'); assert.equal(m4.tradable, false, 'после обмена действует ограничение');
  assert.equal(new Date(m4.holdUntil) - NOW, 7 * 864e5);
});
test('О2. Отклонение и отмена: предметы остаются у владельцев', async () => {
  const api = mk(); const t = await login(api);
  const a = (await call(api, 'POST', '/mock/tradeoffer/new', {}, { partner: 'test_partner', receive: ['100000000004'] }, t)).json;
  assert.equal(a.needs_mobile_confirmation, false, 'если ничего не отдаёшь — подтверждение не нужно');
  assert.equal((await call(api, 'POST', '/mock/simulate/respond_offer', {}, { tradeofferid: a.tradeofferid, accept: false })).json.state, OFFER.Declined);
  const b = (await call(api, 'POST', '/mock/tradeoffer/new', {}, { partner: 'test_partner', give: ['100000000005'] }, t)).json;
  assert.equal((await call(api, 'POST', '/mock/tradeoffer/cancel', {}, { tradeofferid: b.tradeofferid }, t)).status, 200);
  assert.ok((await ids(api)).includes('100000000005')); assert.ok((await ids(api, 'test_partner')).includes('100000000004'));
});
test('О3. Запреты обмена: ограничение, не обменивается, сам себе, не test_*, закрытый инвентарь, пусто', async () => {
  const api = mk(); const t = await login(api);
  const offer = async (b) => (await call(api, 'POST', '/mock/tradeoffer/new', {}, b, t)).json.code;
  assert.equal(await offer({ partner: 'test_partner', give: ['100000000002'] }), 'TRADE_HOLD');
  assert.equal(await offer({ partner: 'test_partner', give: ['100000000009'] }), 'NOT_TRADABLE');
  assert.equal(await offer({ partner: 'test_user', give: ['100000000001'] }), 'SELF');
  assert.equal(await offer({ partner: 'real_friend', give: ['100000000001'] }), 'BAD_PARTNER');
  assert.equal(await offer({ partner: 'test_private', receive: ['x'] }), 'PRIVATE');
  assert.equal(await offer({ partner: 'test_partner' }), 'EMPTY');
});
test('О4. Предмет продан, пока висит обмен → при принятии обмен отменяется', async () => {
  const api = mk(); const t = await login(api);
  const o = (await call(api, 'POST', '/mock/tradeoffer/new', {}, { partner: 'test_partner', give: ['100000000001'] }, t)).json;
  await call(api, 'POST', '/mock/confirm', {}, { type: 'offer', id: o.tradeofferid }, t);
  await call(api, 'POST', '/mock/market/sellitem', {}, { assetid: '100000000001', price: 10000 }, t);
  assert.equal((await call(api, 'POST', '/mock/simulate/respond_offer', {}, { tradeofferid: o.tradeofferid, accept: true })).json.code, 'ITEMS_GONE');
});

// ---- Журнал и сброс ----
test('Ж1. Журнал фиксирует до/после, reset возвращает исходное состояние', async () => {
  const api = mk(); const t = await login(api);
  await call(api, 'POST', '/mock/market/sellitem', {}, { assetid: '100000000001', price: 11500 }, t);
  const log = (await call(api, 'GET', '/mock/changelog')).json.changelog;
  assert.equal(log[0].action, 'market_list');
  assert.ok(log[0].before.test_user.inventory.includes('100000000001')); assert.ok(!log[0].after.test_user.inventory.includes('100000000001'));
  await call(api, 'POST', '/mock/reset');
  assert.equal((await ids(api)).length, 30); assert.equal((await call(api, 'GET', '/mock/changelog')).json.changelog.length, 0);
});
test('Ж2. Файл моков на диске не меняется; в нём нет признаков реальных данных Steam', () => {
  assert.equal(fs.readFileSync(DB_PATH, 'utf8'), DB_TEXT);
  assert.doesNotMatch(DB_TEXT, /steamLoginSecure|sessionid|7656119\d{10}|access_token|refresh_token|api_key/i);
});
test('Ж3. Сеть в тестах заблокирована', async () => {
  await assert.rejects(async () => fetch('https://steamcommunity.com/inventory/1/730/2'), /NETWORK BLOCKED/);
});

// ---- v4: профиль, изображения, удаление, режимы ответа ----
test('V1. Профиль: публичные поля, без пароля и кошелька', async () => {
  const j = (await call(mk(), 'GET', '/mock/profile/test_user')).json;
  assert.equal(j.displayName, 'Тестовый игрок'); assert.equal(j.level, 12); assert.equal(j.itemCount, 30); assert.equal(j.mock, true);
  assert.equal(j.mockPassword, undefined); assert.equal(j.wallet, undefined);
  assert.equal((await call(mk(), 'GET', '/mock/profile/nobody')).status, 404);
});
test('V2. Изображения-заглушки: SVG для предметов и аватаров, без внешних ссылок', async () => {
  const api = mk();
  for (const u of ['/mock/img/9000001.svg', '/mock/img/9000010.svg', '/mock/img/9000007.svg', '/mock/img/avatar-test_user.svg']) {
    const r = await call(api, 'GET', u);
    assert.equal(r.status, 200, u); assert.equal(r.headers['Content-Type'], 'image/svg+xml');
    assert.doesNotMatch(r.body.replace('http://www.w3.org/2000/svg', ''), /https?:|href=/, u);
  }
  assert.equal((await call(api, 'GET', '/mock/img/123.svg')).status, 404);
  const d = (await inv(api)).json.descriptions[0];
  assert.match(d.icon_url, /^\/mock\/img\/\d+\.svg$/);
});
test('V3. Типы и качество: нож и перчатки ★, сувенир, StatTrak™', async () => {
  const items = SF.parseInventory((await inv(mk())).json, NOW).items;
  const by = (n) => items.find((i) => i.name.includes(n));
  assert.equal(by('Нож-бабочка').quality, '★'); assert.equal(by('Нож-бабочка').category, 'Нож');
  assert.equal(by('перчатки').category, 'Перчатки');
  assert.equal(by('Сувенирный').quality, 'Сувенир');
  assert.equal(by('Galil').quality, 'StatTrak™'); assert.equal(by('Galil').sortName, 'Galil AR | Отладка');
  const cats = new Set(items.map((i) => i.category));
  for (const c of ['Винтовка', 'Пистолет', 'Пистолет-пулемёт', 'Снайперская винтовка', 'Нож', 'Перчатки', 'Агент', 'Наклейка', 'Контейнер', 'Ключ', 'Граффити', 'Набор музыки', 'Коллекционный предмет']) assert.ok(cats.has(c), c);
});
test('V4. Удаление: только с confirm, пишется в журнал, откатывается reset', async () => {
  const api = mk(); const t = await login(api);
  assert.equal((await call(api, 'POST', '/mock/item/delete', {}, { assetid: '100000000010' }, t)).json.code, 'NEEDS_CONFIRM');
  assert.equal((await call(api, 'POST', '/mock/item/delete', {}, { assetid: '100000000004', confirm: true }, t)).json.code, 'NOT_OWNER');
  assert.equal((await call(api, 'POST', '/mock/item/delete', {}, { assetid: '100000000010', confirm: true })).status, 401);
  assert.equal((await call(api, 'POST', '/mock/item/delete', {}, { assetid: '100000000010', confirm: true }, t)).status, 200);
  assert.ok(!(await ids(api)).includes('100000000010'));
  const e = (await call(api, 'GET', '/mock/changelog')).json.changelog.at(-1);
  assert.equal(e.action, 'item_deleted'); assert.equal(e.name, '★ Нож-бабочка | Тестовый узор');
  await call(api, 'POST', '/mock/reset'); assert.ok((await ids(api)).includes('100000000010'));
});
test('V5. Режим «Пустой результат»: пустой ответ для любого профиля', async () => {
  const api = mk(); await call(api, 'POST', '/mock/scenario', {}, { mode: 'empty' });
  assert.deepEqual((await inv(api)).json, { total_inventory_count: 0, success: 1, rwgrsn: -2 });
});
test('V6. Режим «Задержка»: ответ успешный, но с паузой', async () => {
  const api = mk(); await call(api, 'POST', '/mock/scenario', {}, { mode: 'delay' });
  const t = Date.now(); const r = await inv(api);
  assert.ok(Date.now() - t >= 15); assert.equal(r.json.total_inventory_count, 30);
  assert.deepEqual((await call(api, 'GET', '/mock/scenario')).json.scenario, 'delay');
});

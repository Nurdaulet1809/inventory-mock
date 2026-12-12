'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { MockBackend } = require('../src/mockBackend');

const D = path.join(__dirname, '..', 'data');
const read = (f) => fs.readFileSync(path.join(D, f), 'utf8');
const ITEMS = JSON.parse(read('mock_items.json'));
const USERS = JSON.parse(read('mock_users.json'));
const FILES_BEFORE = { items: read('mock_items.json'), users: read('mock_users.json') };

const backend = (opts) => new MockBackend(ITEMS, USERS, opts);
const loggedIn = (user = 'test_user', pass = 'test-only-123', opts) => {
  const b = backend(opts); b.login(user, pass); return b;
};

// --- A. Вход тестового пользователя ---
test('A1. Вход test_user с моковым паролем', () => {
  const b = backend();
  assert.deepEqual(b.login('test_user', 'test-only-123'), { username: 'test_user' });
  assert.match(b.session.token, /^mock-session-/);
});
test('A2. Неверный моковый пароль отклоняется', () => {
  assert.throws(() => backend().login('test_user', 'wrong'), /invalid mock credentials/);
});
test('A3. Не-тестовые логины отклоняются сразу', () => {
  assert.throws(() => backend().login('real_steam_login', 'whatever'), /only mock test_\* accounts/);
});
test('A4. Без входа инвентарь недоступен; выход сбрасывает сессию', async () => {
  const b = backend();
  await assert.rejects(() => b.loadInventory(), /not logged in/);
  b.login('test_user', 'test-only-123'); b.logout();
  assert.equal(b.session, null);
});

// --- B. Просмотр инвентаря ---
test('B1. Загружается 5 предметов test_user, включая 2× AK-47 | Наследство', async () => {
  const inv = await loggedIn().loadInventory();
  assert.equal(inv.length, 5);
  assert.equal(inv.filter((i) => i.name === 'AK-47 | Наследство').length, 2);
});
test('B2. Загрузка возвращает копии: правка результата не меняет моки', async () => {
  const b = loggedIn();
  const inv = await b.loadInventory();
  inv[0].name = 'HACKED';
  assert.equal((await b.loadInventory())[0].name, 'AK-47 | Наследство');
});

// --- C. Фильтрация и сортировка ---
test('C1. Фильтры: редкость, оружие, StatTrak, только обмениваемые, поиск', async () => {
  const inv = await loggedIn().loadInventory();
  const ids = (l) => l.map((i) => i.id).sort();
  assert.deepEqual(ids(MockBackend.filter(inv, { rarity: 'covert' })), ['mock-0001', 'mock-0002']);
  assert.deepEqual(ids(MockBackend.filter(inv, { weapon: 'AWP' })), ['mock-0005']);
  assert.deepEqual(ids(MockBackend.filter(inv, { statTrak: true })), ['mock-0002', 'mock-0006']);
  assert.equal(MockBackend.filter(inv, { tradableOnly: true }).length, 4);
  assert.equal(MockBackend.filter(inv, { query: ' НАСЛЕДСТВО ' }).length, 2);
  assert.equal(MockBackend.filter(inv, { rarity: 'covert', statTrak: true }).length, 1);
  assert.equal(MockBackend.filter(inv, { query: 'нет такого' }).length, 0);
});
test('C2. Сортировка: редкость, цена, float, имя; неизвестный ключ — ошибка', async () => {
  const inv = await loggedIn().loadInventory();
  const ids = (l) => l.map((i) => i.id);
  assert.deepEqual(ids(MockBackend.sort(inv, 'rarity')), ['mock-0001', 'mock-0002', 'mock-0005', 'mock-0003', 'mock-0006']);
  assert.deepEqual(ids(MockBackend.sort(inv, 'price', 'asc')), ['mock-0006', 'mock-0003', 'mock-0005', 'mock-0001', 'mock-0002']);
  assert.equal(MockBackend.sort(inv, 'float', 'asc')[0].id, 'mock-0005');
  assert.equal(MockBackend.sort(inv, 'name', 'asc')[0].name, 'AK-47 | Наследство');
  assert.throws(() => MockBackend.sort(inv, 'magic'), /unknown sort/);
});

// --- D. Карточка предмета ---
test('D1. Карточка AK-47 | Наследство', () => {
  assert.deepEqual(loggedIn().itemCard('mock-0001'), {
    id: 'mock-0001', title: 'AK-47 | Наследство', rarity: 'Тайное', wear: 'Немного поношенное',
    float: 0.0712, mockPrice: 100, tradable: true, actions: { sell: true, trade: true, delete: true },
  });
});
test('D2. Карточка StatTrak™ с трейд-локом: продажа и обмен недоступны', () => {
  const c = loggedIn().itemCard('mock-0002');
  assert.equal(c.title, 'StatTrak™ AK-47 | Наследство');
  assert.deepEqual(c.actions, { sell: false, trade: false, delete: true });
});
test('D3. Чужой предмет открыть нельзя', () => {
  assert.throws(() => loggedIn().itemCard('mock-0004'), /not in inventory/);
});

// --- E. Пустой инвентарь ---
test('E1. test_empty: пустой список, фильтр и сортировка не падают', async () => {
  const inv = await loggedIn('test_empty', 'test-only-789').loadInventory();
  assert.deepEqual(inv, []);
  assert.deepEqual(MockBackend.filter(inv, { rarity: 'covert' }), []);
  assert.deepEqual(MockBackend.sort(inv), []);
});

// --- F. Ошибки загрузки ---
for (const [mode, re] of [
  ['not_found', /не найден/], ['bad_json', SyntaxError], ['bad_schema', /unknown rarity/],
  ['timeout', /время ожидания/], ['server_error', /500/],
]) {
  test(`F. Ошибка загрузки: ${mode}`, async () => {
    await assert.rejects(() => loggedIn(undefined, undefined, { failMode: mode }).loadInventory(), re);
  });
}

// --- G. Продажа / обмен / удаление (только локальная имитация) ---
test('G1. Продажа: предмет уходит из инвентаря, мок-кошелёк +100', () => {
  const b = loggedIn();
  const e = b.sell('mock-0001');
  assert.deepEqual(e.before.test_user, { wallet: 0, inventory: ['mock-0001', 'mock-0002', 'mock-0003', 'mock-0005', 'mock-0006'] });
  assert.deepEqual(e.after.test_user, { wallet: 100, inventory: ['mock-0002', 'mock-0003', 'mock-0005', 'mock-0006'] });
});
test('G2. Продажа и обмен предмета с трейд-локом запрещены', () => {
  const b = loggedIn();
  assert.throws(() => b.sell('mock-0002'), /trade lock/);
  assert.throws(() => b.trade('mock-0002', 'test_partner'), /trade lock/);
  assert.equal(b.changelog.length, 0);
});
test('G3. Обмен: AK-47 | Наследство переходит к test_partner', () => {
  const b = loggedIn();
  const e = b.trade('mock-0001', 'test_partner');
  assert.deepEqual(e.before.test_partner.inventory, ['mock-0004']);
  assert.deepEqual(e.after.test_partner.inventory, ['mock-0004', 'mock-0001']);
  assert.ok(!e.after.test_user.inventory.includes('mock-0001'));
});
test('G4. Обмен с несуществующим / не-тестовым / самим собой — ошибка', () => {
  const b = loggedIn();
  assert.throws(() => b.trade('mock-0001', 'real_friend'), /unknown mock user/);
  assert.throws(() => b.trade('mock-0001', 'test_user'), /yourself/);
});
test('G5. Удаление разрешено даже с трейд-локом и пишется в журнал', () => {
  const b = loggedIn();
  const e = b.delete('mock-0002');
  assert.equal(e.action, 'delete');
  assert.equal(e.after.test_user.inventory.length, 4);
  assert.throws(() => b.delete('mock-0002'), /not in inventory/);
});
test('G6. Откат: undo по шагам и reset целиком', async () => {
  const b = loggedIn();
  b.sell('mock-0001'); b.trade('mock-0005', 'test_partner'); b.delete('mock-0003');
  assert.equal(b.changelog.length, 3);
  b.undo(); // delete
  assert.ok(b.users.get('test_user').inventory.includes('mock-0003'));
  b.undo(); // trade
  assert.deepEqual(b.users.get('test_partner').inventory, ['mock-0004']);
  b.reset();
  assert.equal(b.users.get('test_user').wallet, 0);
  assert.equal(b.users.get('test_user').inventory.length, 5);
  assert.equal(b.changelog.length, 0);
  assert.throws(() => b.undo(), /nothing to undo/);
});

// --- H. Безопасность ---
test('H1. Файлы моков на диске не изменились после всех действий', () => {
  const b = loggedIn();
  b.sell('mock-0001'); b.delete('mock-0003');
  assert.equal(read('mock_items.json'), FILES_BEFORE.items);
  assert.equal(read('mock_users.json'), FILES_BEFORE.users);
});
test('H2. В моках нет ничего похожего на реальные токены, cookies или Steam ID', () => {
  const all = FILES_BEFORE.items + FILES_BEFORE.users;
  assert.doesNotMatch(all, /steamLoginSecure|sessionid|7656119\d{10}|access_token|refresh_token/i);
});
test('H3. Сеть заблокирована', async () => {
  await assert.rejects(async () => fetch('https://steamcommunity.com/inventory'), /NETWORK BLOCKED/);
});

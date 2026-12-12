'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Inventory, wearFromFloat } = require('../src/inventory');

const DATA_PATH = path.join(__dirname, '..', 'data', 'mock_items.json');
// Fixed fixture for these unit tests: first 3 mock items, capacity 5
const load = () => {
  const doc = JSON.parse(fs.readFileSync(DATA_PATH, 'utf8'));
  return new Inventory({ capacity: 5, items: doc.items.slice(0, 3) });
};
const AK = 'AK-47 | Наследство';

test('1. Загрузка: AK-47 | Наследство есть в моковом инвентаре', () => {
  const inv = load();
  assert.equal(inv.items.filter((i) => i.name === AK).length, 2);
});

test('2. Отображаемое имя: износ и StatTrak™', () => {
  const inv = load();
  assert.equal(inv.displayName(inv.items[0]), 'AK-47 | Наследство (Немного поношенное)');
  assert.equal(inv.displayName(inv.items[1]), 'StatTrak™ AK-47 | Наследство (Поношенное)');
});

test('3. Границы износа по float', () => {
  assert.equal(wearFromFloat(0), 'Прямо с завода');
  assert.equal(wearFromFloat(0.07), 'Немного поношенное');
  assert.equal(wearFromFloat(0.15), 'После полевых испытаний');
  assert.equal(wearFromFloat(0.38), 'Поношенное');
  assert.equal(wearFromFloat(0.45), 'Закалённое в боях');
  assert.throws(() => wearFromFloat(1.2), RangeError);
});

test('4. Поиск: регистр и пробелы', () => {
  const inv = load();
  assert.equal(inv.search('  наследство ').length, 2);
  assert.equal(inv.search('ak-47').length, 2);
  assert.equal(inv.search('несуществующий').length, 0);
});

test('5. Сортировка по редкости: Тайное сверху, внутри по float', () => {
  const ids = load().sortByRarity().map((i) => i.id);
  assert.deepEqual(ids, ['mock-0001', 'mock-0002', 'mock-0003']);
});

test('6. Трейд-лок: заблокированный предмет нельзя передать', () => {
  const inv = load();
  assert.equal(inv.isTradable('mock-0001'), true);
  assert.equal(inv.isTradable('mock-0002'), false);
  assert.equal(inv.isTradable('mock-0002', new Date('2100-01-01')), true);
});

test('7. Добавление ещё одной AK-47 | Наследство', () => {
  const inv = load();
  inv.add({ id: 'mock-0004', name: AK, weapon: 'AK-47', skin: 'Наследство', rarity: 'covert', float: 0.2 });
  assert.equal(inv.search(AK).length, 3);
});

test('8. Дубликат id отклоняется', () => {
  const inv = load();
  assert.throws(() => inv.add({ ...inv.items[0] }), /duplicate id/);
});

test('9. Переполнение инвентаря', () => {
  const inv = load(); // capacity 5, 3 items
  const mk = (n) => ({ id: `x${n}`, name: AK, weapon: 'AK-47', skin: 'Наследство', rarity: 'covert', float: 0.1 });
  inv.add(mk(1)).add(mk(2));
  assert.throws(() => inv.add(mk(3)), /inventory full/);
});

test('10. Битые данные отклоняются', () => {
  const inv = load();
  assert.throws(() => inv.add({ id: 'bad', name: AK, weapon: 'AK-47', skin: 'Наследство', rarity: 'legendary', float: 0.1 }), /unknown rarity/);
  assert.throws(() => inv.add({ id: 'bad2', name: AK, weapon: 'AK-47', skin: 'Наследство', rarity: 'covert', float: -1 }), RangeError);
  assert.throws(() => inv.add({ id: 'bad3', weapon: 'AK-47' }), /missing field/);
});

test('11. Удаление и откат через snapshot', () => {
  const inv = load();
  const snap = inv.snapshot();
  inv.remove('mock-0001');
  assert.equal(inv.search(AK).length, 1);
  assert.throws(() => inv.remove('mock-0001'), /not found/);
  const restored = Inventory.restore(snap);
  assert.equal(restored.search(AK).length, 2);
});

test('12. Сеть заблокирована, файл моков не изменён тестами', async () => {
  await assert.rejects(async () => fetch('https://steamcommunity.com'), /NETWORK BLOCKED/);
  assert.throws(() => require('https').get('https://api.steampowered.com'), /NETWORK BLOCKED/);
  const before = fs.readFileSync(DATA_PATH, 'utf8');
  load().remove('mock-0001');
  assert.equal(fs.readFileSync(DATA_PATH, 'utf8'), before);
});

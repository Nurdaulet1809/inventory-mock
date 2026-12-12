// Pure inventory logic for the mock UI. No network, no Steam.
'use strict';

const RARITY_ORDER = ['consumer', 'industrial', 'milspec', 'restricted', 'classified', 'covert'];
const RARITY_LABEL = {
  consumer: 'Ширпотреб', industrial: 'Промышленное', milspec: 'Армейское',
  restricted: 'Запрещённое', classified: 'Засекреченное', covert: 'Тайное',
};

function wearFromFloat(f) {
  if (typeof f !== 'number' || Number.isNaN(f) || f < 0 || f > 1) throw new RangeError('float must be 0..1');
  if (f < 0.07) return 'Прямо с завода';
  if (f < 0.15) return 'Немного поношенное';
  if (f < 0.38) return 'После полевых испытаний';
  if (f < 0.45) return 'Поношенное';
  return 'Закалённое в боях';
}

function validateItem(it) {
  for (const k of ['id', 'name', 'weapon', 'skin', 'rarity']) {
    if (!it || typeof it[k] !== 'string' || !it[k]) throw new TypeError(`missing field: ${k}`);
  }
  if (!RARITY_ORDER.includes(it.rarity)) throw new TypeError(`unknown rarity: ${it.rarity}`);
  wearFromFloat(it.float);
  return true;
}

class Inventory {
  constructor({ capacity, items = [] }) {
    this.capacity = capacity;
    this.items = [];
    items.forEach((i) => this.add(i));
  }
  add(item) {
    validateItem(item);
    if (this.items.length >= this.capacity) throw new Error('inventory full');
    if (this.items.some((i) => i.id === item.id)) throw new Error(`duplicate id: ${item.id}`);
    this.items.push({ ...item });
    return this;
  }
  remove(id) {
    const n = this.items.length;
    this.items = this.items.filter((i) => i.id !== id);
    if (this.items.length === n) throw new Error(`not found: ${id}`);
    return this;
  }
  isTradable(id, now = new Date()) {
    const it = this.items.find((i) => i.id === id);
    if (!it) throw new Error(`not found: ${id}`);
    return !it.tradeLockedUntil || new Date(it.tradeLockedUntil) <= now;
  }
  search(q) {
    const s = q.trim().toLowerCase();
    return this.items.filter((i) => i.name.toLowerCase().includes(s));
  }
  sortByRarity(desc = true) {
    const r = (i) => RARITY_ORDER.indexOf(i.rarity);
    return [...this.items].sort((a, b) => (desc ? r(b) - r(a) : r(a) - r(b)) || a.float - b.float);
  }
  displayName(item) {
    return (item.statTrak ? 'StatTrak™ ' : '') + `${item.name} (${wearFromFloat(item.float)})`;
  }
  snapshot() { return JSON.stringify({ capacity: this.capacity, items: this.items }); }
  static restore(json) { return new Inventory(JSON.parse(json)); }
}

if (typeof module !== 'undefined') module.exports = { Inventory, wearFromFloat, validateItem, RARITY_LABEL };
if (typeof window !== 'undefined') Object.assign(window, { Inventory, wearFromFloat, validateItem, RARITY_LABEL });

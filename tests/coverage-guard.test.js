'use strict';
// Guard: the original Inventory Service coverage (scenarios 01–08: 9 methods, 85 call steps) must not shrink
// and must keep passing. New coverage may only be added on top of it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runOnce } = require('../tools/run-scenarios');

const BASELINE = { GetInventory: 17, GetItemDefs: 2, GetQuantity: 3, AddItem: 17, AddPromoItem: 8, ConsumeItem: 12, ExchangeItem: 8, ModifyItems: 14, Consolidate: 4 };
const DIR = path.join(__dirname, '..', 'scenarios');
const ORIGINAL = fs.readdirSync(DIR).filter((f) => /^0[1-8]_.*\.json$/.test(f)).sort();

test('G1. Базовый охват сохранён: 8 сценариев, 9 методов, 85 шагов с прежним распределением', () => {
  assert.equal(ORIGINAL.length, 8);
  const counts = {};
  for (const f of ORIGINAL) for (const s of JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')).steps) if (s.call) counts[s.call.method] = (counts[s.call.method] || 0) + 1;
  assert.deepEqual(counts, BASELINE);
  assert.equal(Object.values(counts).reduce((a, b) => a + b, 0), 85);
});
test('G2. Все 85 базовых шагов проходят', async () => {
  let ok = 0, total = 0; const failed = [];
  for (const f of ORIGINAL) {
    const sc = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
    const { results } = await runOnce(sc);
    sc.steps.forEach((s, i) => { if (!s.call) return; total++; if (results[i].ok) ok++; else failed.push(`${f}/${results[i].id}: ${results[i].detail}`); });
  }
  assert.deepEqual(failed, []); assert.equal(ok, 85); assert.equal(total, 85);
});

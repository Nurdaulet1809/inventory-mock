// Repeatable scenario runner for the Inventory Service simulator. Runs fully in-process (no sockets, no network).
// Usage: node tools/run-scenarios.js [scenarios/03_*.json ...]
// Each scenario is run twice from a fresh reset with its seed/clock; the two journals must be identical.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { InventoryServiceSim } = require('../src/invsvc/engine');
const { createSimHandler } = require('../src/invsvc/http');

const ROOT = path.join(__dirname, '..');
const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'invsvc_fixture.json'), 'utf8'));
const files = require.main !== module ? [] : process.argv.slice(2).length ? process.argv.slice(2) : fs.readdirSync(path.join(ROOT, 'scenarios')).filter((f) => f.endsWith('.json')).sort().map((f) => path.join(ROOT, 'scenarios', f));

async function runOnce(sc) {
  const sim = new InventoryServiceSim(fixture, { sleep: async () => {} }); // delays are recorded, not waited
  const h = createSimHandler(sim);
  sim.reset({ seed: sc.seed, clock: sc.clock });
  const results = [];
  for (const [i, step] of sc.steps.entries()) {
    const id = step.id || `step${i + 1}`;
    if (step.control) {
      const [k, v] = Object.entries(step.control)[0];
      const r = await h('POST', `/sim/control/${k}`, {}, JSON.stringify(v), {});
      results.push({ id, ok: r.status === 200, detail: r.status === 200 ? `control ${k}` : r.body }); continue;
    }
    const { method, token = 'sim-publisher-token', params = {}, as = 'form' } = step.call;
    const verb = method.startsWith('Get') ? 'GET' : 'POST';
    const headers = token ? { authorization: `Bearer ${token}` } : {};
    let query = {}, raw = '';
    if (verb === 'GET') query = flatten(params);
    else if (as === 'json') { raw = JSON.stringify(params); headers['content-type'] = 'application/json'; }
    else if (as === 'input_json') { raw = new URLSearchParams({ input_json: JSON.stringify(params) }).toString(); headers['content-type'] = 'application/x-www-form-urlencoded'; }
    else { raw = new URLSearchParams(flatten(params)).toString(); headers['content-type'] = 'application/x-www-form-urlencoded'; }
    const r = await h(verb, `/sim/IInventoryService/${method}/v1`, query, raw, headers);
    const body = JSON.parse(r.body);
    const problems = check(step.expect || {}, r, body, sim);
    const entry = sim.journal.at(-1); // journal record of exactly this call
    results.push({ id, ok: !problems.length, method, token, params, expect: step.expect || {}, http: r.status, code: r.headers['X-Sim-Error-Code'] || null, entry,
      detail: problems.join('; ') || `${method} → HTTP ${r.status}${r.headers['X-Sim-Error-Code'] ? ' ' + r.headers['X-Sim-Error-Code'] : ''}` });
  }
  const digest = crypto.createHash('sha256').update(JSON.stringify(sim.journal)).digest('hex').slice(0, 16);
  return { results, digest, journal: sim.journal };
}

function flatten(params) { // arrays -> name[0], name[1] (documented form syntax)
  const o = {};
  for (const [k, v] of Object.entries(params)) {
    if (Array.isArray(v)) v.forEach((x, i) => (o[`${k}[${i}]`] = String(x)));
    else o[k] = typeof v === 'object' ? JSON.stringify(v) : String(v);
  }
  return o;
}

function check(exp, r, body, sim) {
  const p = [], resp = body.response || {};
  const items = resp.item_json ? JSON.parse(resp.item_json) : resp.itemdef_json ? JSON.parse(resp.itemdef_json) : [];
  if (exp.http !== undefined && r.status !== exp.http) p.push(`http ${r.status} ≠ ${exp.http}`);
  if (exp.success !== undefined && resp.success !== exp.success) p.push(`success ${resp.success} ≠ ${exp.success}`);
  if (exp.code !== undefined && (r.headers['X-Sim-Error-Code'] || null) !== exp.code) p.push(`code ${r.headers['X-Sim-Error-Code'] || 'none'} ≠ ${exp.code}`);
  if (exp.replayed !== undefined && resp.replayed !== exp.replayed) p.push(`replayed ${resp.replayed} ≠ ${exp.replayed}`);
  if (exp.errorIncludes && !(resp.error || '').includes(exp.errorIncludes)) p.push(`error "${resp.error}" не содержит "${exp.errorIncludes}"`);
  if (exp.items) {
    if (exp.items.count !== undefined && items.length !== exp.items.count) p.push(`items ${items.length} ≠ ${exp.items.count}`);
    for (const want of exp.items.some || []) if (!items.some((it) => Object.entries(want).every(([k, v]) => String(it[k]) === String(v)))) p.push(`нет элемента ${JSON.stringify(want)}`);
    for (const [k, allowed] of Object.entries(exp.items.everyIn || {})) if (!items.every((it) => allowed.map(String).includes(String(it[k])))) p.push(`${k} вне ${allowed}`);
  }
  if (exp.inventory) {
    const { steamid, count, quantityOf } = exp.inventory;
    const live = [...sim.items.values()].filter((i) => i.owner === steamid && i.state === '');
    if (count !== undefined && live.length !== count) p.push(`в инвентаре ${live.length} ≠ ${count}`);
    for (const [def, q] of Object.entries(quantityOf || {})) { const got = live.filter((i) => String(i.itemdefid) === def).reduce((s, i) => s + i.quantity, 0); if (got !== q) p.push(`itemdef ${def}: ${got} ≠ ${q}`); }
  }
  if (exp.journalLast) { const e = sim.journal.at(-1); for (const [k, v] of Object.entries(exp.journalLast)) if (JSON.stringify(e[k]) !== JSON.stringify(v)) p.push(`journal.${k} ${JSON.stringify(e[k])} ≠ ${JSON.stringify(v)}`); }
  return p;
}

async function main() {
  let total = 0, failed = 0; const report = [];
  for (const f of files) {
    const sc = JSON.parse(fs.readFileSync(f, 'utf8'));
    const a = await runOnce(sc), b = await runOnce(sc);
    const repeatable = a.digest === b.digest;
    console.log(`\n▶ ${sc.name}  (seed ${sc.seed}, ${path.basename(f)})`);
    for (const r of a.results) { total++; if (!r.ok) failed++; console.log(`  ${r.ok ? 'PASS' : 'FAIL'} ${r.id}: ${r.detail}`); }
    total++; if (!repeatable) failed++;
    console.log(`  ${repeatable ? 'PASS' : 'FAIL'} повторяемость: журнал прогона 1 = прогона 2 (sha256 ${a.digest})`);
    report.push({ scenario: sc.name, file: path.basename(f), repeatable, digest: a.digest, results: a.results.map(({ entry, params, expect, token, ...r }) => r) });
  }
  fs.mkdirSync(path.join(ROOT, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'logs', 'scenario-report.json'), JSON.stringify({ total, failed, report }, null, 2));
  console.log(`\n${total - failed}/${total} passed · отчёт: logs/scenario-report.json`);
  process.exit(failed ? 1 : 0);
}

if (require.main === module) main();
module.exports = { runOnce, fixture };

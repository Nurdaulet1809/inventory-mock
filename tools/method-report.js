// Builds docs/METHOD_TEST_REPORT.md: for every Inventory Service method covered by the LOCAL simulator,
// lists each scenario step — what the test does, who calls it, what is expected, the actual result,
// and exactly which simulated data changed (from the simulator journal). Runs in-process, no network.
//   node tools/method-report.js
'use strict';
const fs = require('fs');
const path = require('path');
const { runOnce } = require('./run-scenarios');
const { METHODS } = require('../src/invsvc/engine');

const ROOT = path.join(__dirname, '..');
const ROLE = { 'sim-publisher-token': 'тестовый «издатель» (чтение+запись)', 'sim-readonly-token': 'только чтение', 'sim-player1-token': 'игрок test_player_1 (только свой инвентарь)', null: 'без токена', 'guessed-token': 'неизвестный токен' };
const short = (o) => { const s = JSON.stringify(o); return s.length > 160 ? s.slice(0, 157) + '…' : s; };
const esc = (s) => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');

function describeChanges(entry) {
  if (!entry || entry.outcome !== 'ok') return 'нет (запрос отклонён, состояние не изменено)';
  if (!entry.changes || !entry.changes.length) return 'нет (только чтение)';
  return entry.changes.map((c) => {
    if (!c.before) return `+ создан ${c.itemid} (itemdef ${c.after.itemdefid} ×${c.after.quantity})`;
    const parts = [];
    if (c.before.quantity !== c.after.quantity) parts.push(`кол-во ${c.before.quantity}→${c.after.quantity}`);
    if (c.before.state !== c.after.state) parts.push(`state «${c.before.state}»→«${c.after.state}»`);
    if (JSON.stringify(c.before.props) !== JSON.stringify(c.after.props)) parts.push(`свойства ${JSON.stringify(c.before.props)}→${JSON.stringify(c.after.props)}`);
    return `${c.itemid}: ${parts.join(', ') || 'без видимых изменений'}`;
  }).join('; ');
}
function describeExpect(e) {
  const p = [];
  if (e.http !== undefined) p.push(`HTTP ${e.http}`);
  if (e.success !== undefined) p.push(`success=${e.success}`);
  if (e.code) p.push(`код ${e.code}`);
  if (e.replayed !== undefined) p.push(`replayed=${e.replayed}`);
  if (e.items) p.push(`предметы ${short(e.items)}`);
  if (e.inventory) p.push(`инвентарь ${short(e.inventory)}`);
  if (e.errorIncludes) p.push(`текст ошибки ⊃ «${e.errorIncludes}»`);
  return p.join(', ') || '—';
}

(async () => {
  const files = fs.readdirSync(path.join(ROOT, 'scenarios')).filter((f) => f.endsWith('.json')).sort();
  const byMethod = Object.fromEntries(METHODS.map((m) => [m, []]));
  const controls = [];
  for (const f of files) {
    const sc = JSON.parse(fs.readFileSync(path.join(ROOT, 'scenarios', f), 'utf8'));
    const { results } = await runOnce(sc);
    sc.steps.forEach((step, i) => {
      const r = results[i];
      if (step.control) { controls.push({ file: f, id: r.id, control: step.control }); return; }
      byMethod[r.method].push({ file: f, ...r });
    });
  }
  const L = [];
  L.push('# Отчёт: локальные тесты методов Inventory Service');
  L.push('');
  L.push(`Сгенерировано: \`node tools/method-report.js\`, ${new Date().toISOString().slice(0, 10)}.`);
  L.push('');
  L.push('Все проверки выполняются **локально в симуляторе** (`src/invsvc`) на тестовых данных `data/invsvc_fixture.json`:');
  L.push('- вымышленный appid 9990001, пользователи `9000000000000000N`, тестовые токены;');
  L.push('- запросов к Steam нет;');
  L.push('- каждое «изменение» — это изменение копии фикстуры в памяти, которая сбрасывается перед каждым сценарием;');
  L.push('- файл фикстуры на диске не меняется.');
  L.push('');
  L.push('| Метод | Шагов | Пройдено | Изменяют данные | Отказы (ожидаемые) |');
  L.push('|---|---|---|---|---|');
  for (const m of METHODS) {
    const st = byMethod[m];
    L.push(`| ${m} | ${st.length} | ${st.filter((s) => s.ok).length}/${st.length} | ${st.filter((s) => s.entry && s.entry.outcome === 'ok' && s.entry.changes && s.entry.changes.length).length} | ${st.filter((s) => s.entry && s.entry.outcome === 'error').length} |`);
  }
  for (const m of METHODS) {
    L.push('', `## ${m}`, '', '| Сценарий / шаг | Кто вызывает | Что делает тест (параметры) | Ожидание | Результат | Какие данные изменены |', '|---|---|---|---|---|---|');
    for (const s of byMethod[m]) {
      const result = `${s.ok ? '✅' : '❌'} HTTP ${s.http}${s.code ? ' ' + s.code : ''}${s.entry && s.entry.replayed ? ' (повтор requestid)' : ''}`;
      L.push(`| ${esc(s.file.replace('.json', ''))} / ${esc(s.id)} | ${esc(ROLE[s.token] || s.token)} | \`${esc(short(s.params))}\` | ${esc(describeExpect(s.expect))} | ${esc(result)} | ${esc(describeChanges(s.entry))} |`);
    }
  }
  L.push('', '## Управляющие шаги (не методы Steam)', '', 'Переключают режим ответа или время симулятора; данные предметов не меняют.', '');
  for (const c of controls) L.push(`- ${c.file.replace('.json', '')} / ${c.id}: \`${short(c.control)}\``);
  const out = path.join(ROOT, 'docs', 'METHOD_TEST_REPORT.md');
  fs.writeFileSync(out, L.join('\n') + '\n');
  const all = Object.values(byMethod).flat();
  console.log(`docs/METHOD_TEST_REPORT.md: ${METHODS.length} методов, ${all.length} шагов, пройдено ${all.filter((s) => s.ok).length}`);
  process.exit(all.every((s) => s.ok) ? 0 : 1);
})();

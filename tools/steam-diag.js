// Manual Steam connectivity diagnostic — the ONLY file in this project allowed to contact Steam.
//
//   npm run diag:steam        (or double-click steam-diag.bat)
//
// What it does: exactly ONE read-only GET to a public Steam Web API method that needs no key and no login:
//   https://api.steampowered.com/ISteamWebAPIUtil/GetServerInfo/v1/
// It prints the HTTP status, key headers, the body, parses servertime and compares it with the local clock.
//
// What it never does: send API keys, tokens, cookies, account data or SteamIDs; call inventory or any
// state-changing method; retry in a loop. The URL is hard-coded and cannot be changed by arguments or env.
// It is not imported by server.js, index.html, src/app.js or the test-suite (checked by tools/check-offline.js).
'use strict';
const fs = require('fs');
const path = require('path');

const URL_FIXED = 'https://api.steampowered.com/ISteamWebAPIUtil/GetServerInfo/v1/';
const TIMEOUT_MS = 10000;

/**
 * Perform the single diagnostic request.
 * @param {object} o
 * @param {Function} o.fetchImpl fetch-compatible function (global fetch by default; stub in tests)
 * @param {number}   o.timeoutMs
 * @param {Function} o.now       returns current Date (for clock-skew calculation)
 * @returns {Promise<object>} report { ok, url, method, status, durationMs, headers, body, servertime, skewSeconds, error }
 */
async function runDiag({ fetchImpl = globalThis.fetch, timeoutMs = TIMEOUT_MS, now = () => new Date() } = {}) {
  const report = { ok: false, url: URL_FIXED, method: 'GET', sentHeaders: { Accept: 'application/json' }, startedAt: now().toISOString() };
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), timeoutMs);
  const t0 = Date.now();
  try {
    const r = await fetchImpl(URL_FIXED, { method: 'GET', headers: { Accept: 'application/json' }, signal: ctrl.signal, redirect: 'manual', credentials: 'omit' });
    report.durationMs = Date.now() - t0;
    report.status = r.status;
    report.headers = {};
    for (const h of ['content-type', 'date', 'retry-after', 'x-eresult', 'location']) { const v = r.headers && r.headers.get && r.headers.get(h); if (v) report.headers[h] = v; }
    const text = await r.text();
    report.body = text.length > 2000 ? text.slice(0, 2000) + '…' : text;
    if (r.status >= 300 && r.status < 400) return fail(report, 'REDIRECT', `Неожиданное перенаправление (${r.status}) на ${report.headers.location || '?'}`);
    if (r.status === 429) return fail(report, 'RATE_LIMITED', `Сервер ограничил частоту запросов (429)${report.headers['retry-after'] ? `, повторить через ${report.headers['retry-after']} с` : ''}`);
    if (r.status >= 500) return fail(report, 'SERVER_ERROR', `Ошибка на стороне сервера Steam (HTTP ${r.status})`);
    if (r.status !== 200) return fail(report, 'HTTP_' + r.status, `Неожиданный HTTP-статус ${r.status}`);
    let json;
    try { json = JSON.parse(text); } catch { return fail(report, 'NOT_JSON', 'Ответ не в формате JSON'); }
    if (!json || typeof json.servertime !== 'number' || typeof json.servertimestring !== 'string') return fail(report, 'UNEXPECTED_SCHEMA', 'В ответе нет ожидаемых полей servertime / servertimestring');
    report.servertime = json.servertime;
    report.servertimeUtc = new Date(json.servertime * 1000).toISOString();
    report.servertimestring = json.servertimestring;
    report.skewSeconds = Math.round(now().getTime() / 1000 - json.servertime); // + : local clock ahead of Steam
    report.ok = true;
    return report;
  } catch (e) {
    report.durationMs = Date.now() - t0;
    if (e.name === 'AbortError') return fail(report, 'TIMEOUT', `Нет ответа за ${timeoutMs / 1000} с`);
    const cause = (e.cause && (e.cause.code || e.cause.message)) || e.message;
    return fail(report, 'NETWORK', `Сетевая ошибка: ${cause} (нет интернета, DNS, прокси или блокировка)`);
  } finally { clearTimeout(t); }
}
function fail(report, code, message) { report.ok = false; report.error = { code, message }; return report; }

function print(r) {
  const L = [];
  L.push('Диагностика связи со Steam (один запрос, только чтение, без ключа)');
  L.push(`Запрос:   ${r.method} ${r.url}`);
  if (r.status !== undefined) L.push(`Статус:   HTTP ${r.status}   (${r.durationMs} мс)`);
  if (r.headers && Object.keys(r.headers).length) L.push('Заголовки: ' + Object.entries(r.headers).map(([k, v]) => `${k}: ${v}`).join(' | '));
  if (r.body !== undefined) L.push(`Тело:     ${r.body}`);
  if (r.ok) {
    L.push(`Время сервера: ${r.servertimeUtc} (UTC) · строка сервера: "${r.servertimestring}"`);
    L.push(`Расхождение часов: ${r.skewSeconds >= 0 ? '+' : ''}${r.skewSeconds} с ${Math.abs(r.skewSeconds) > 30 ? '— БОЛЬШЕ 30 с, проверьте время на компьютере' : '(в норме)'}`);
    L.push('Итог: OK — сервер Steam доступен, ответ корректный.');
  } else {
    L.push(`Итог: ОШИБКА [${r.error.code}] ${r.error.message}`);
  }
  L.push('Примечание: проверяется только доступность публичного метода. Методы с ключом и инвентарь не вызываются.');
  return L.join('\n');
}

if (require.main === module) {
  if (process.argv.length > 2) { console.error('steam-diag не принимает аргументов: адрес запроса зафиксирован в коде.'); process.exit(2); }
  if (typeof globalThis.fetch !== 'function') { console.error('Нужен Node.js 18+ (встроенный fetch).'); process.exit(2); }
  runDiag().then((r) => {
    console.log(print(r));
    try {
      const dir = path.join(__dirname, '..', 'logs'); fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'steam-diag.json'), JSON.stringify(r, null, 2));
      console.log('Отчёт: logs/steam-diag.json');
    } catch { /* report file is optional */ }
    process.exit(r.ok ? 0 : 1);
  });
}

module.exports = { runDiag, print, URL_FIXED };

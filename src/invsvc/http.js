// HTTP adapter for the Inventory Service simulator.
//   /sim/IInventoryService/<Method>/v1      — simulated service methods (local only)
//   /sim/control/{reset,scenario,clock,journal,state} — test-harness controls
// Accepts form fields (itemdefid[0]=…), JSON bodies and the documented input_json parameter.
// Auth: Authorization: Bearer <test token from data/invsvc_fixture.json>. API keys are refused, never logged.
'use strict';
const { METHODS, READ_METHODS } = require('./engine');

function parseForm(text) {
  const out = {};
  for (const [k, v] of new URLSearchParams(text)) {
    const m = k.match(/^([A-Za-z_]+)\[(\d+)\]$/);
    if (m) { (out[m[1]] ||= [])[Number(m[2])] = v; } else if (k in out) { out[k] = [].concat(out[k], v); } else out[k] = v;
  }
  for (const k of Object.keys(out)) if (Array.isArray(out[k])) out[k] = out[k].filter((x) => x !== undefined);
  return out;
}

function createSimHandler(sim) {
  const json = (status, obj, extra = {}) => ({ status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...extra }, body: JSON.stringify(obj) });

  return async function handle(method, pathname, query, rawBody, headers) {
    // ---------- control endpoints ----------
    if (pathname.startsWith('/sim/control/')) {
      const body = rawBody ? safe(() => JSON.parse(rawBody), null) : null;
      if (rawBody && body === null) return json(400, { success: false, error: 'control body must be JSON' });
      try {
        switch (`${method} ${pathname}`) {
          case 'POST /sim/control/reset': sim.reset({ seed: body?.seed, clock: body?.clock }); return json(200, { success: true, seed: sim.seed, clock: sim.now.toISOString() });
          case 'POST /sim/control/scenario': return json(200, { success: true, scenario: sim.setScenario(body || {}) });
          case 'GET /sim/control/scenario': return json(200, { success: true, scenario: sim.scenario });
          case 'POST /sim/control/clock': sim.setClock(body?.clock); return json(200, { success: true, clock: sim.now.toISOString() });
          case 'GET /sim/control/journal': { const since = Number(query.since || 0); return json(200, { success: true, journal: sim.journal.filter((e) => e.seq > since) }); }
          case 'GET /sim/control/state': return json(200, { success: true, clock: sim.now.toISOString(), seed: sim.seed, items: [...sim.items.values()].filter((i) => !query.steamid || i.owner === query.steamid).map((i) => ({ ...sim._itemJson(i), owner: i.owner })) });
          default: return json(404, { success: false, error: 'unknown control endpoint' });
        }
      } catch (e) { return json(400, { success: false, error: e.message }); }
    }

    // ---------- service methods ----------
    const m = pathname.match(/^\/sim\/IInventoryService\/([A-Za-z]+)\/v1\/?$/);
    if (!m) return json(404, { success: false, error: 'not found' });
    const name = m[1];
    if (!METHODS.includes(name)) return json(404, { response: { success: false, error: `unknown method ${name}` } });
    const verb = READ_METHODS.includes(name) ? 'GET' : 'POST'; // [DOC] Get* are GET, mutations are POST
    if (method !== verb) return json(405, { response: { success: false, error: `${name} expects ${verb}` } }, { Allow: verb });

    let params = { ...query };
    if (method === 'POST' && rawBody) {
      const ct = String(headers['content-type'] || '').split(';')[0].trim();
      if (ct === 'application/json') { const b = safe(() => JSON.parse(rawBody), undefined); if (b === undefined || typeof b !== 'object') return json(400, { response: { success: false, error: 'invalid JSON body' } }); params = { ...params, ...b }; }
      else if (ct === 'application/x-www-form-urlencoded' || ct === '') params = { ...params, ...parseForm(rawBody) };
      else return json(415, { response: { success: false, error: `unsupported content-type ${ct}` } });
    } else params = { ...parseForm(new URLSearchParams(query).toString()) };
    // [DOC] service interfaces accept input_json; ModifyItems reads it itself, others merge it
    if (name !== 'ModifyItems' && typeof params.input_json === 'string') {
      const inner = safe(() => JSON.parse(params.input_json), null);
      if (!inner || typeof inner !== 'object') return json(400, { response: { success: false, error: 'input_json must be a JSON object' } });
      const { input_json, ...rest } = params; params = { ...rest, ...inner };
    }
    const auth = String(headers.authorization || '');
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : null;
    const r = await sim.call(name, params, { token });
    const extra = { 'x-eresult': String(r.eresult), 'X-Sim-Journal-Seq': String(r.seq) }; // [ASSUMPTION] x-eresult header
    if (r.code) extra['X-Sim-Error-Code'] = r.code;
    if (r.http === 503 || r.http === 429) extra['Retry-After'] = '1';
    return json(r.http, r.body, extra);
  };
}

function safe(fn, fallback) { try { return fn(); } catch { return fallback; } }
module.exports = { createSimHandler, parseForm };

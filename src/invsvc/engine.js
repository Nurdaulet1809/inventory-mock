// Local Inventory Service simulator: pure, deterministic, in-memory. No network, no Steam, no keys.
// Behaviour is aligned with the public Steamworks docs where they describe it ([DOC]);
// everything else is a simulator assumption ([ASSUMPTION]) — see docs/INVENTORY_SERVICE_SIM.md.
'use strict';
const { parseBundle, parseExchange, parsePromo, parseTags } = require('./recipes');

const READ_METHODS = ['GetInventory', 'GetItemDefs', 'GetQuantity', 'GetItemsByID'];
const WRITE_METHODS = ['AddItem', 'AddPromoItem', 'ConsumeItem', 'ExchangeItem', 'ModifyItems', 'Consolidate', 'TransferItemQuantity'];
const METHODS = [...READ_METHODS, ...WRITE_METHODS];
// [ASSUMPTION] operations a game client may perform on ITS OWN inventory (client SDK semantics); grants/consolidation stay server-only
const CLIENT_SELF_WRITE = ['ConsumeItem', 'ExchangeItem', 'TransferItemQuantity', 'ModifyItems', 'AddPromoItem'];
const MODES = ['success', 'empty_inventory', 'insufficient_items', 'version_conflict', 'invalid_operation', 'delay', 'temporary_error'];

// [ASSUMPTION] error catalogue: HTTP status / EResult value / where it is returned.
// Business failures use HTTP 200 + response.success=false ([DOC]: "failures set success to false and populate error").
const ERR = {
  INVALID_PARAM:         { http: 400, eresult: 8 },
  KEY_NOT_ACCEPTED:      { http: 400, eresult: 8 },
  UNAUTHORIZED:          { http: 401, eresult: 15 },
  FORBIDDEN:             { http: 403, eresult: 15 },
  UNKNOWN_METHOD:        { http: 404, eresult: 2 },
  RATE_LIMITED:          { http: 429, eresult: 84 },
  TEMPORARY_ERROR:       { http: 503, eresult: 20 },
  UNKNOWN_ITEMDEF:       { http: 200, eresult: 2 },
  NO_APP_LICENSE:        { http: 200, eresult: 2 },
  FREE_LICENSE_INACTIVE: { http: 200, eresult: 2 },
  NO_MATCHING_RECIPE:    { http: 200, eresult: 2 },
  INSUFFICIENT_ITEMS:    { http: 200, eresult: 2 },
  VERSION_CONFLICT:      { http: 200, eresult: 2 },
  INVALID_OPERATION:     { http: 200, eresult: 2 },
  ITEM_NOT_FOUND:        { http: 200, eresult: 2 },
};
class SimError extends Error { constructor(code, message) { super(message); this.code = code; } }
const fail = (code, msg) => { throw new SimError(code, msg); };

// deterministic PRNG for generators (repeatable runs)
function mulberry32(seed) { let a = seed >>> 0; return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const steamTime = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, ''); // [DOC-style] 20261118T120000Z
const clone = (x) => JSON.parse(JSON.stringify(x));

class InventoryServiceSim {
  constructor(fixture, { journalSink = null, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
    this._fixture = JSON.stringify(fixture);
    this.journalSink = journalSink; this.sleep = sleep;
    this.reset();
  }

  // ---------- state ----------
  reset({ seed, clock } = {}) {
    const f = JSON.parse(this._fixture);
    this.appid = f.appid; this.tokens = f.tokens; this.rateLimit = f.modifyRateLimitPerMinute || 10;
    this.seed = seed ?? f.seed; this.rng = mulberry32(this.seed);
    this.now = new Date(clock || f.clock);
    this.users = new Map(f.users.map((u) => [u.steamid, u]));
    this.itemdefs = new Map(f.itemdefs.map((d) => [d.itemdefid, d]));
    this.items = new Map(f.items.map((i) => [i.itemid, {
      itemid: i.itemid, originalitemid: i.itemid, owner: i.owner, itemdefid: i.itemdefid, quantity: i.quantity,
      acquired: new Date(i.acquired), state: '', origin: i.origin || 'external', stateChanged: new Date(i.acquired),
      tradeRestrictedUntil: i.tradeRestrictedUntil ? new Date(i.tradeRestrictedUntil) : null, props: {},
    }]));
    this.nextItemId = 7100000001n;
    this.requests = new Map();      // idempotency: `${method}|${steamid}|${requestid}` -> { ok, itemids }
    this.promoGranted = new Set();  // `${steamid}|${itemdefid}`
    this.modifyCalls = new Map();   // steamid -> [epoch ms]
    this.scenario = { mode: 'success', methods: null, remaining: null, delayMs: 1500 };
    this.journal = []; this.seq = 0;
    this._emit({ seq: 0, time: this.now.toISOString(), method: '_reset', outcome: 'ok', seed: this.seed });
  }

  setScenario({ mode = 'success', methods = null, times = null, delayMs = 1500 } = {}) {
    if (!MODES.includes(mode)) throw new SimError('INVALID_PARAM', `unknown mode: ${mode}`);
    if (methods && (!Array.isArray(methods) || methods.some((m) => !METHODS.includes(m)))) throw new SimError('INVALID_PARAM', 'methods must be a list of known methods');
    if (times !== null && (!Number.isInteger(times) || times < 1)) throw new SimError('INVALID_PARAM', 'times must be a positive integer');
    if (!Number.isInteger(delayMs) || delayMs < 0 || delayMs > 30000) throw new SimError('INVALID_PARAM', 'delayMs must be 0..30000');
    this.scenario = { mode, methods, remaining: times, delayMs };
    return this.scenario;
  }
  setClock(iso) { const d = new Date(iso); if (isNaN(d)) throw new SimError('INVALID_PARAM', 'bad clock'); this.now = d; }

  _emit(entry) { this.journal.push(entry); if (this.journalSink) this.journalSink(entry); }
  _tick() { this.now = new Date(this.now.getTime() + 1000); } // [ASSUMPTION] sim clock: +1 s per call, deterministic
  _newItemId() { return String(this.nextItemId++); }

  // ---------- entry point ----------
  async call(method, params = {}, { token } = {}) {
    this._tick();
    const entry = { seq: ++this.seq, time: this.now.toISOString(), method, actor: null, steamid: params.steamid ?? null, params: sanitize(params), scenario: this.scenario.mode };
    try {
      if (!METHODS.includes(method)) fail('UNKNOWN_METHOD', `unknown method ${method}`);
      if ('key' in params) fail('KEY_NOT_ACCEPTED', 'Симулятор не принимает API-ключи. Используйте тестовый токен в заголовке Authorization.');
      const actor = this._auth(token, method, params); entry.actor = actor.label;
      const forced = this._scenarioFor(method);
      if (forced === 'temporary_error') fail('TEMPORARY_ERROR', 'Service temporarily unavailable (simulated)');
      if (forced === 'delay') await this.sleep(this.scenario.delayMs);
      const changes = [];
      const result = this[`_${method}`](params, { actor, forced, changes });
      entry.outcome = 'ok'; entry.changes = changes; if (result.replayed) entry.replayed = true;
      this._emit(entry);
      const { _itemids, ...pub } = result;
      return { http: 200, eresult: 1, body: { response: { success: true, ...pub } }, seq: entry.seq };
    } catch (e) {
      const code = e instanceof SimError ? e.code : 'INVALID_PARAM';
      const meta = ERR[code] || ERR.INVALID_PARAM;
      entry.outcome = 'error'; entry.code = code; entry.error = e.message; entry.http = meta.http;
      this._emit(entry);
      return { http: meta.http, eresult: meta.eresult, body: { response: { success: false, error: e.message } }, code, seq: entry.seq };
    }
  }

  _scenarioFor(method) {
    const s = this.scenario;
    if (s.mode === 'success' || (s.methods && !s.methods.includes(method))) return null;
    const applies = {
      empty_inventory: ['GetInventory', 'GetQuantity', 'GetItemsByID'],
      insufficient_items: ['ConsumeItem', 'ExchangeItem', 'Consolidate', 'TransferItemQuantity'],
      version_conflict: ['ModifyItems', 'ConsumeItem', 'ExchangeItem', 'TransferItemQuantity'],
      invalid_operation: WRITE_METHODS,
      delay: METHODS, temporary_error: METHODS,
    }[s.mode];
    if (!applies.includes(method)) return null;
    if (s.remaining !== null) { s.remaining--; if (s.remaining <= 0) this.scenario = { ...s, mode: 'success', remaining: null }; }
    return s.mode;
  }

  // [ASSUMPTION] local test tokens stand in for the publisher key. They are fixed fake strings from the fixture,
  // there is no way to obtain or mint them through the API.
  _auth(token, method, params) {
    if (!token) fail('UNAUTHORIZED', 'Нужен тестовый токен: Authorization: Bearer <token из фикстуры>');
    const t = this.tokens[token];
    if (!t) fail('UNAUTHORIZED', 'Неизвестный тестовый токен');
    const write = WRITE_METHODS.includes(method);
    if (write && !t.scopes.includes('inventory:write')) {
      let target = params.steamid;
      if (target === undefined && method === 'ModifyItems') { const j = typeof params.input_json === 'string' ? safeJson(params.input_json) : params.input_json; target = j && j.steamid; }
      const selfOk = t.scopes.includes('inventory:write:self') && CLIENT_SELF_WRITE.includes(method) && String(target) === t.steamid;
      if (!selfOk) fail('FORBIDDEN', t.scopes.includes('inventory:write:self') ? `«${t.label}»: клиент может менять только свой инвентарь и только операциями ${CLIENT_SELF_WRITE.join(', ')}` : `У «${t.label}» нет права на запись`);
    }
    if (!write && method !== 'GetItemDefs') {
      if (!t.scopes.includes('inventory:read')) {
        if (!(t.scopes.includes('inventory:read:self') && String(params.steamid) === t.steamid)) fail('FORBIDDEN', `«${t.label}» может читать только свой инвентарь`);
      }
    }
    return t;
  }

  // ---------- validation helpers ----------
  _appid(p) { const a = num(p.appid, 'appid'); if (a !== this.appid) fail('INVALID_PARAM', `appid ${a} не найден (тестовый appid: ${this.appid})`); }
  _user(p) {
    const id = str64(p.steamid, 'steamid');
    const u = this.users.get(id); if (!u) fail('INVALID_PARAM', `steamid ${id} не найден среди тестовых пользователей`);
    return u;
  }
  _licensed(u, method) {
    if (!u.ownsApp) fail('NO_APP_LICENSE', 'Player does not have permission for this app'); // [DOC] AddItem fails without app permission
    if (method === 'AddItem' && u.freeLicenseInactive) fail('FREE_LICENSE_INACTIVE', 'Free license and not played in the last 30 days'); // [DOC]
  }
  _ownedItem(u, itemid) {
    const it = this.items.get(str64(itemid, 'itemid'));
    if (!it || it.owner !== u.steamid) fail('ITEM_NOT_FOUND', `item ${itemid} not found in inventory`);
    if (it.state === 'removed') fail('INVALID_OPERATION', `item ${itemid} already removed`);
    return it;
  }
  _itemJson(it) { // [DOC] field names follow the documentation examples; set of fields is [ASSUMPTION]
    const o = { accountid: it.owner, itemid: it.itemid, originalitemid: it.originalitemid, itemdefid: String(it.itemdefid), appid: this.appid, quantity: it.quantity,
      acquired: steamTime(it.acquired), state: it.state, origin: it.origin, state_changed_timestamp: steamTime(it.stateChanged) };
    if (it.tradeRestrictedUntil) o.trade_restricted_until = steamTime(it.tradeRestrictedUntil); // [ASSUMPTION] field name
    if (Object.keys(it.props).length) o.dynamic_props = JSON.stringify(it.props);                // [ASSUMPTION] representation
    return o;
  }
  _snapshot(it) { return { itemdefid: it.itemdefid, quantity: it.quantity, state: it.state, props: { ...it.props } }; }
  _create(u, itemdefid, quantity, origin, changes, restrictUntil = null) {
    const def = this.itemdefs.get(itemdefid);
    if (def.auto_stack) { // [DOC] auto_stack: grants go into a single stack
      const stack = [...this.items.values()].find((i) => i.owner === u.steamid && i.itemdefid === itemdefid && i.state === '');
      if (stack) { const before = this._snapshot(stack); stack.quantity += quantity; stack.stateChanged = this.now; changes.push({ itemid: stack.itemid, before, after: this._snapshot(stack) }); return stack; }
    }
    const id = this._newItemId();
    const it = { itemid: id, originalitemid: id, owner: u.steamid, itemdefid, quantity, acquired: this.now, state: '', origin, stateChanged: this.now, tradeRestrictedUntil: restrictUntil, props: {} };
    this.items.set(id, it); changes.push({ itemid: id, before: null, after: this._snapshot(it) });
    return it;
  }
  // [DOC] bundles are unpacked, generators grant one weighted entry. Generator randomness is seeded ([ASSUMPTION]).
  _grant(u, itemdefid, origin, changes, depth = 0) {
    const def = this.itemdefs.get(itemdefid);
    if (!def) fail('UNKNOWN_ITEMDEF', `itemdef ${itemdefid} is not defined`);
    if (depth > 5) fail('UNKNOWN_ITEMDEF', 'bundle nesting too deep');
    if (def.type === 'item') return [this._create(u, itemdefid, 1, origin, changes)];
    if (def.type === 'bundle') return parseBundle(def.bundle).flatMap((e) => Array.from({ length: e.quantity }, () => this._grant(u, e.itemdefid, origin, changes, depth + 1)).flat());
    if (def.type === 'generator') {
      const entries = parseBundle(def.bundle); const total = entries.reduce((s, e) => s + e.quantity, 0);
      let r = this.rng() * total; const pick = entries.find((e) => (r -= e.quantity) < 0) || entries.at(-1);
      return this._grant(u, pick.itemdefid, origin, changes, depth + 1);
    }
    fail('INVALID_OPERATION', `itemdef ${itemdefid} of type ${def.type} cannot be granted by this call`);
  }
  _reqKey(method, u, p) {
    if (p.requestid === undefined || p.requestid === '0' || p.requestid === 0) return null;
    return `${method}|${u.steamid}|${str64(p.requestid, 'requestid')}`;
  }
  // [DOC] requestid: at-most-once. A replay of a successful request returns the current state of the affected items
  // without changes; a replay of a failed request re-attempts the work. Checked before other validation.
  _replay(method, u, p) {
    const key = this._reqKey(method, u, p); const prev = key && this.requests.get(key);
    if (!prev || !prev.ok) return null;
    return { item_json: JSON.stringify(prev.itemids.map((id) => this._itemJson(this.items.get(id)))), replayed: true };
  }
  _idempotent(method, u, p, fn) {
    const key = this._reqKey(method, u, p);
    if (!key) return fn();
    try { const r = fn(); this.requests.set(key, { ok: true, itemids: r._itemids }); return { ...r, replayed: false }; }
    catch (e) { this.requests.set(key, { ok: false }); throw e; }
  }

  // ---------- read methods ----------
  _GetInventory(p, { forced }) {
    this._appid(p); const u = this._user(p);
    const list = forced === 'empty_inventory' ? [] : [...this.items.values()].filter((i) => i.owner === u.steamid && i.state === '');
    return { item_json: JSON.stringify(list.map((i) => this._itemJson(i))) }; // [DOC] single string containing a JSON array
  }
  _GetItemDefs(p) {
    this._appid(p);
    const ids = arr(p.itemdefids ?? p.itemdefid, 'itemdefids', true).map((x) => num(x, 'itemdefids'));
    const defs = [...this.itemdefs.values()].filter((d) => !ids.length || ids.includes(d.itemdefid))
      .map((d) => ({ appid: String(this.appid), ...Object.fromEntries(Object.entries(d).map(([k, v]) => [k, typeof v === 'boolean' || typeof v === 'number' ? String(v) : v])) }));
    return { itemdef_json: JSON.stringify(defs) };
  }
  _GetQuantity(p, { forced }) {
    this._appid(p); const u = this._user(p);
    const ids = arr(p.itemdefid, 'itemdefid').map((x) => num(x, 'itemdefid'));
    for (const id of ids) if (!this.itemdefs.has(id)) fail('UNKNOWN_ITEMDEF', `itemdef ${id} is not defined`);
    const q = ids.map((id) => ({ itemdefid: String(id), quantity: forced === 'empty_inventory' ? 0 : [...this.items.values()].filter((i) => i.owner === u.steamid && i.itemdefid === id && i.state === '').reduce((s, i) => s + i.quantity, 0) }));
    return { item_json: JSON.stringify(q) }; // [ASSUMPTION] response shape is not documented
  }

  // [DOC] ISteamInventory::GetItemsByID — subset of the inventory by instance ids (client SDK method).
  // [ASSUMPTION] unknown / foreign / removed ids are omitted from the result; at most 100 ids per call.
  _GetItemsByID(p, { forced }) {
    this._appid(p); const u = this._user(p);
    const ids = arr(p.itemid, 'itemid').map((x) => str64(x, 'itemid'));
    if (ids.length > 100) fail('INVALID_PARAM', 'up to 100 itemids per call ([ASSUMPTION])');
    const list = forced === 'empty_inventory' ? [] : ids.map((id) => this.items.get(id)).filter((i) => i && i.owner === u.steamid && i.state === '');
    return { item_json: JSON.stringify(list.map((i) => this._itemJson(i))) };
  }

  // ---------- write methods ----------
  _AddItem(p, { forced, changes }) {
    this._appid(p); const u = this._user(p);
    const rep = this._replay('AddItem', u, p); if (rep) return rep;
    this._licensed(u, 'AddItem');
    const defs = arr(p.itemdefid, 'itemdefid').map((x) => num(x, 'itemdefid'));
    if (defs.length > 50) fail('INVALID_PARAM', 'too many itemdefids (max 50, [ASSUMPTION])');
    if (forced === 'invalid_operation') fail('INVALID_OPERATION', 'Operation not permitted (simulated)');
    for (const d of defs) if (!this.itemdefs.has(d)) fail('UNKNOWN_ITEMDEF', `itemdef ${d} is not defined`);
    const restrict = bool(p.trade_restriction) ? new Date(this.now.getTime() + 7 * 864e5) : null; // [ASSUMPTION] 7-day cooldown "as if purchased"
    return this._idempotent('AddItem', u, p, () => {
      const created = uniq(defs.flatMap((d) => this._grant(u, d, 'external', changes)));
      if (restrict) created.forEach((it) => (it.tradeRestrictedUntil = restrict));
      return { item_json: JSON.stringify(created.map((i) => this._itemJson(i))), _itemids: created.map((i) => i.itemid) };
    });
  }
  _AddPromoItem(p, { forced, changes }) {
    this._appid(p); const u = this._user(p);
    const rep = this._replay('AddPromoItem', u, p); if (rep) return rep;
    this._licensed(u, 'AddPromoItem');
    if (forced === 'invalid_operation') fail('INVALID_OPERATION', 'Operation not permitted (simulated)');
    const explicit = p.itemdefid !== undefined && p.itemdefid !== '' ? num(p.itemdefid, 'itemdefid') : null;
    const eligible = (d) => parsePromo(d.promo).some((r) =>
      (r.kind === 'manual' && explicit === d.itemdefid) ||
      (r.kind === 'owns' && u.ownedApps.includes(r.appid)) ||
      (r.kind === 'played' && (u.playtimeMinutes[r.appid] || 0) >= r.minutes) ||
      (r.kind === 'ach' && u.achievements.includes(r.name)));
    return this._idempotent('AddPromoItem', u, p, () => {
      let defs;
      if (explicit !== null) {
        const d = this.itemdefs.get(explicit);
        if (!d) fail('UNKNOWN_ITEMDEF', `itemdef ${explicit} is not defined`);
        if (!d.promo) fail('INVALID_OPERATION', `itemdef ${explicit} is not a promo item`);
        if (!eligible(d)) fail('INVALID_OPERATION', `user is not eligible for promo ${explicit}`);
        defs = [d];
      } else { // [DOC] without itemdefid: grant all available promo items. [DOC] granted_manually items need explicit id.
        defs = [...this.itemdefs.values()].filter((d) => d.promo && !d.granted_manually && eligible(d));
      }
      defs = defs.filter((d) => !this.promoGranted.has(`${u.steamid}|${d.itemdefid}`)); // [ASSUMPTION] each promo once per user
      if (explicit !== null && !defs.length) fail('INVALID_OPERATION', `promo ${explicit} already granted to this user`);
      const created = uniq(defs.flatMap((d) => { this.promoGranted.add(`${u.steamid}|${d.itemdefid}`); return this._grant(u, d.itemdefid, 'promo', changes); }));
      return { item_json: JSON.stringify(created.map((i) => this._itemJson(i))), _itemids: created.map((i) => i.itemid) };
    });
  }
  _ConsumeItem(p, { forced, changes }) {
    this._appid(p); const u = this._user(p);
    const rep = this._replay('ConsumeItem', u, p); if (rep) return rep;
    const it = this._ownedItem(u, p.itemid);
    const qty = num(p.quantity ?? 1, 'quantity'); if (qty < 1) fail('INVALID_PARAM', 'quantity must be >= 1');
    if (forced === 'insufficient_items' || qty > it.quantity) fail('INSUFFICIENT_ITEMS', `insufficient quantity: requested ${qty}, available ${forced === 'insufficient_items' ? 0 : it.quantity}`);
    if (forced === 'version_conflict') fail('VERSION_CONFLICT', 'item was modified concurrently (simulated)');
    if (forced === 'invalid_operation') fail('INVALID_OPERATION', 'Operation not permitted (simulated)');
    return this._idempotent('ConsumeItem', u, p, () => {
      const before = this._snapshot(it);
      it.quantity -= qty; if (it.quantity === 0) it.state = 'removed'; it.stateChanged = this.now; // [DOC] consumed item reported with state "removed"
      changes.push({ itemid: it.itemid, before, after: this._snapshot(it) });
      return { item_json: JSON.stringify([this._itemJson(it)]), _itemids: [it.itemid] };
    });
  }
  _ExchangeItem(p, { forced, changes }) {
    this._appid(p); const u = this._user(p);
    const ids = arr(p.materialsitemid, 'materialsitemid'); const qs = arr(p.materialsquantity, 'materialsquantity').map((x) => num(x, 'materialsquantity'));
    if (ids.length !== qs.length) fail('INVALID_PARAM', 'materialsquantity must match materialsitemid length'); // [DOC]
    if (new Set(ids.map(String)).size !== ids.length) fail('INVALID_PARAM', 'duplicate materialsitemid');
    const out = num(p.outputitemdefid, 'outputitemdefid');
    const def = this.itemdefs.get(out); if (!def) fail('UNKNOWN_ITEMDEF', `itemdef ${out} is not defined`);
    if (!def.exchange) fail('NO_MATCHING_RECIPE', `itemdef ${out} has no exchange recipes`); // [DOC] target must declare recipes
    const mats = ids.map((id, i) => { const it = this._ownedItem(u, id); if (qs[i] < 1) fail('INVALID_PARAM', 'materialsquantity must be >= 1'); return { it, qty: qs[i] }; });
    if (forced === 'insufficient_items' || mats.some((m) => m.qty > m.it.quantity)) fail('INSUFFICIENT_ITEMS', 'not enough quantity in one of the material stacks');
    if (forced === 'version_conflict') fail('VERSION_CONFLICT', 'materials were modified concurrently (simulated)');
    if (forced === 'invalid_operation') fail('INVALID_OPERATION', 'Operation not permitted (simulated)');
    // [DOC] first recipe the submitted materials satisfy. [ASSUMPTION] materials must match the recipe exactly (no surplus).
    const recipe = parseExchange(def.exchange).find((r) => matches(r, mats, this.itemdefs));
    if (!recipe) fail('NO_MATCHING_RECIPE', 'supplied items do not satisfy any recipe; inventory unchanged'); // [DOC]
    const affected = [];
    for (const { it, qty } of mats) {
      const before = this._snapshot(it); it.quantity -= qty; if (it.quantity === 0) it.state = 'removed'; it.stateChanged = this.now;
      changes.push({ itemid: it.itemid, before, after: this._snapshot(it) }); affected.push(it);
    }
    const restrict = mats.map((m) => m.it.tradeRestrictedUntil).filter(Boolean).sort((a, b) => b - a)[0] || null; // [DOC] latest restriction of inputs
    const created = this._create(u, out, 1, 'exchange', changes, restrict);
    return { item_json: JSON.stringify([...affected, created].map((i) => this._itemJson(i))) };
  }
  _ModifyItems(p, { forced, changes }) {
    this._appid(p);
    const input = typeof p.input_json === 'string' ? safeJson(p.input_json) : p.input_json; // [DOC] fields go inside input_json
    if (!input || typeof input !== 'object') fail('INVALID_PARAM', 'input_json is required and must be JSON');
    const u = this._user({ steamid: input.steamid });
    const ts = num(input.timestamp, 'timestamp');
    if (!Array.isArray(input.updates) || !input.updates.length) fail('INVALID_PARAM', 'updates must be a non-empty list');
    if (new Set(input.updates.map((x) => String(x.itemid))).size > 100) fail('INVALID_PARAM', 'up to 100 items per call'); // [DOC]
    const calls = (this.modifyCalls.get(u.steamid) || []).filter((t) => t > this.now.getTime() - 60000); // [DOC] rate-limited per user; limit value [ASSUMPTION]
    if (calls.length >= this.rateLimit) fail('RATE_LIMITED', `ModifyItems rate limit: ${this.rateLimit}/min per user`);
    calls.push(this.now.getTime()); this.modifyCalls.set(u.steamid, calls);
    if (forced === 'invalid_operation') fail('INVALID_OPERATION', 'Operation not permitted (simulated)');
    const plan = input.updates.map((upd) => {
      const it = this._ownedItem(u, upd.itemid);
      if (typeof upd.property_name !== 'string' || !/^[A-Za-z0-9_]{1,64}$/.test(upd.property_name)) fail('INVALID_PARAM', 'property_name must be 1..64 chars [A-Za-z0-9_]');
      const vals = ['property_value_string', 'property_value_bool', 'property_value_int', 'property_value_float'].filter((k) => upd[k] !== undefined);
      if (!upd.remove_property && vals.length !== 1) fail('INVALID_PARAM', 'exactly one property_value_* is required unless remove_property is true');
      if (forced === 'version_conflict' || it.stateChanged.getTime() > ts * 1000) fail('VERSION_CONFLICT', `item ${it.itemid} was modified after request timestamp`); // [DOC]
      return { it, upd, key: vals[0] };
    });
    for (const { it, upd, key } of plan) { // all-or-nothing [ASSUMPTION]
      const before = this._snapshot(it);
      if (upd.remove_property) delete it.props[upd.property_name];
      else it.props[upd.property_name] = key === 'property_value_bool' ? !!upd[key] : key === 'property_value_int' ? Number(upd[key]) : key === 'property_value_float' ? Number(upd[key]) : String(upd[key]);
      it.stateChanged = this.now; changes.push({ itemid: it.itemid, before, after: this._snapshot(it) });
    }
    return { item_json: JSON.stringify([...new Set(plan.map((x) => x.it))].map((i) => this._itemJson(i))) }; // [ASSUMPTION] response not documented
  }
  // [DOC] ISteamInventory::TransferItemQuantity — move, stack or split quantity between items of the SAME itemdef.
  // [ASSUMPTION] itemiddest omitted/"0" = split into a new stack; destination takes the most restrictive trade restriction.
  _TransferItemQuantity(p, { forced, changes }) {
    this._appid(p); const u = this._user(p);
    const src = this._ownedItem(u, p.itemidsource);
    const qty = num(p.quantity, 'quantity'); if (qty < 1) fail('INVALID_PARAM', 'quantity must be >= 1');
    const split = p.itemiddest === undefined || p.itemiddest === '' || String(p.itemiddest) === '0';
    const dst = split ? null : this._ownedItem(u, p.itemiddest);
    if (dst && dst.itemid === src.itemid) fail('INVALID_PARAM', 'source and destination must differ');
    if (dst && dst.itemdefid !== src.itemdefid) fail('INVALID_OPERATION', 'items must have the same itemdef'); // [DOC]
    if (forced === 'insufficient_items' || qty > src.quantity) fail('INSUFFICIENT_ITEMS', `insufficient quantity: requested ${qty}, available ${forced === 'insufficient_items' ? 0 : src.quantity}`);
    if (split && qty === src.quantity) fail('INVALID_OPERATION', 'cannot split the whole stack');
    if (forced === 'version_conflict') fail('VERSION_CONFLICT', 'items were modified concurrently (simulated)');
    if (forced === 'invalid_operation') fail('INVALID_OPERATION', 'Operation not permitted (simulated)');
    const bSrc = this._snapshot(src);
    src.quantity -= qty; if (src.quantity === 0) src.state = 'removed'; src.stateChanged = this.now;
    changes.push({ itemid: src.itemid, before: bSrc, after: this._snapshot(src) });
    let target;
    if (split) {
      const id = this._newItemId();
      target = { itemid: id, originalitemid: src.originalitemid, owner: u.steamid, itemdefid: src.itemdefid, quantity: qty, acquired: src.acquired, state: '', origin: src.origin, stateChanged: this.now, tradeRestrictedUntil: src.tradeRestrictedUntil, props: {} };
      this.items.set(id, target); changes.push({ itemid: id, before: null, after: this._snapshot(target) });
    } else {
      const bDst = this._snapshot(dst);
      dst.quantity += qty; dst.stateChanged = this.now;
      dst.tradeRestrictedUntil = [dst.tradeRestrictedUntil, src.tradeRestrictedUntil].filter(Boolean).sort((a, b) => b - a)[0] || null;
      changes.push({ itemid: dst.itemid, before: bDst, after: this._snapshot(dst) }); target = dst;
    }
    return { item_json: JSON.stringify([src, target].map((i) => this._itemJson(i))) };
  }

  _Consolidate(p, { forced, changes }) {
    this._appid(p); const u = this._user(p);
    const defs = arr(p.itemdefid, 'itemdefid').map((x) => num(x, 'itemdefid')); const force = bool(p.force);
    if (forced === 'invalid_operation') fail('INVALID_OPERATION', 'Operation not permitted (simulated)');
    if (forced === 'insufficient_items') fail('INSUFFICIENT_ITEMS', 'nothing to consolidate (simulated)');
    const touched = [];
    for (const d of defs) {
      if (!this.itemdefs.has(d)) fail('UNKNOWN_ITEMDEF', `itemdef ${d} is not defined`);
      const restricted = (i) => i.tradeRestrictedUntil && i.tradeRestrictedUntil > this.now;
      const stacks = [...this.items.values()].filter((i) => i.owner === u.steamid && i.itemdefid === d && i.state === '' && (force || !restricted(i))); // [DOC] skip restricted unless force
      if (stacks.length < 2) continue;
      const [target, ...rest] = stacks; const before = this._snapshot(target);
      for (const s of rest) { const b = this._snapshot(s); target.quantity += s.quantity; s.quantity = 0; s.state = 'removed'; s.stateChanged = this.now; changes.push({ itemid: s.itemid, before: b, after: this._snapshot(s) }); touched.push(s); }
      const lim = stacks.map((s) => s.tradeRestrictedUntil).filter(Boolean).sort((a, b) => b - a)[0] || null; // [DOC] most restrictive
      target.tradeRestrictedUntil = lim; target.stateChanged = this.now;
      changes.push({ itemid: target.itemid, before, after: this._snapshot(target) }); touched.push(target);
    }
    return { item_json: JSON.stringify(uniq(touched).map((i) => this._itemJson(i))) }; // [ASSUMPTION] response not documented
  }
}

// ---------- recipe matching ----------
function matches(recipe, mats, defs) {
  // Every material must be consumed by the recipe and every recipe entry fully satisfied (exact match).
  const need = recipe.map((r) => ({ ...r, left: r.quantity }));
  for (const { it, qty } of mats) {
    let left = qty;
    for (const r of need) {
      if (!left || !r.left) continue;
      const ok = r.kind === 'itemdef' ? r.itemdefid === it.itemdefid : parseTags(defs.get(it.itemdefid).tags).some((t) => t.name === r.name && t.value === r.value);
      if (!ok) continue;
      const take = Math.min(left, r.left); left -= take; r.left -= take;
    }
    if (left) return false;
  }
  return need.every((r) => r.left === 0);
}

// ---------- param helpers ----------
function num(v, name) { const n = Number(v); if (v === undefined || v === null || v === '' || !Number.isSafeInteger(n) || n < 0) fail('INVALID_PARAM', `${name} must be a non-negative integer`); return n; }
function str64(v, name) { const s = String(v ?? ''); if (!/^\d{1,20}$/.test(s)) fail('INVALID_PARAM', `${name} must be a uint64 decimal string`); return s; }
function bool(v) { return v === true || v === 1 || v === '1' || v === 'true'; }
function arr(v, name, optional = false) {
  if (v === undefined || v === null || v === '') { if (optional) return []; fail('INVALID_PARAM', `${name} is required`); }
  return Array.isArray(v) ? v : [v];
}
function uniq(list) { return [...new Set(list)]; }
function safeJson(s) { try { return JSON.parse(s); } catch { return null; } }
function sanitize(p) { const o = { ...p }; delete o.key; delete o.token; return o; }

module.exports = { InventoryServiceSim, METHODS, READ_METHODS, WRITE_METHODS, CLIENT_SELF_WRITE, MODES, ERR, steamTime };

// MockSteamInventoryClient — LOCAL stand-in for the client-side SDK interface ISteamInventory.
// Not the Steamworks SDK and not derived from its files: behaviour follows the public ISteamInventory documentation
// ([DOC]); everything else is a simulator assumption ([ASSUMPTION]). Backend = in-process InventoryServiceSim.
// No network, no appID of other apps, no keys.
//
// JS adaptation [ASSUMPTION]: SDK methods that return `bool` + an out-parameter result handle here return the handle
// (> 0) on success or 0 on failure; the reason of a 0 is in `lastError`. Asynchronous results complete only when
// runCallbacks() is called (mirrors the SDK's callback pump), so tests can observe the "pending" state.
'use strict';
const { parseTags } = require('./recipes');

// [DOC] these return false when called from SteamGameServer
const NOT_ON_GAMESERVER = ['AddPromoItem', 'AddPromoItems', 'GrantPromoItems', 'ConsumeItem', 'ExchangeItems', 'GenerateItems', 'GetItemsByID', 'SerializeResult', 'TransferItemQuantity', 'TriggerItemDrop'];
// Need a real Steamworks app / Steam-side logic; never faked locally
const STEAMWORKS_ONLY = ['GenerateItems', 'TriggerItemDrop', 'SerializeResult', 'DeserializeResult', 'RequestPrices', 'GetNumItemsWithPrices', 'GetItemsWithPrices', 'GetItemPrice', 'StartPurchase'];
const NOT_MODELLED = ['TradeItems', 'InspectItem', 'SendItemDropHeartbeat']; // not verified in docs / deprecated

class MockSteamInventoryClient {
  /**
   * @param {object} o.backend   InventoryServiceSim instance (in-process)
   * @param {object} o.identity  { steamid, token } — fake client identity from the fixture (e.g. sim-client1-token)
   * @param {boolean} o.gameServer  behave as if called through SteamGameServer
   */
  constructor({ backend, identity, gameServer = false } = {}) {
    if (!backend || typeof backend.call !== 'function') throw new Error('backend must be a local InventoryServiceSim');
    if ([730, 480].includes(backend.appid)) throw new Error('other apps are never modelled');
    if (!identity || !/^sim-/.test(String(identity.token)) || !/^9\d{16}$/.test(String(identity.steamid))) throw new Error('identity must be a fake test identity');
    this.backend = backend; this.identity = identity; this.gameServer = gameServer;
    this.results = new Map(); this.nextHandle = 1;
    this.queue = []; this.events = [];
    this.defsLoaded = false; this.defs = null; this.defsRequested = false;
    this.updates = new Map(); this.nextUpdate = 1;
    this.lastError = null;
  }

  // ---------------- helpers ----------------
  _refuse(method, code, msg) { this.lastError = { method, code, message: msg }; return 0; }
  _guard(method) {
    if (NOT_MODELLED.includes(method)) return this._refuse(method, 'NOT_MODELLED', `${method} не моделируется (не сверено с документацией или устарел)`);
    if (STEAMWORKS_ONLY.includes(method)) return this._refuse(method, 'STEAMWORKS_REQUIRED', `${method} требует собственного приложения в Steamworks; локально не изображается`);
    if (this.gameServer && NOT_ON_GAMESERVER.includes(method)) return this._refuse(method, 'NOT_ON_GAMESERVER', `${method} возвращает false при вызове через SteamGameServer`);
    return 1;
  }
  _id(v) { return /^\d{1,20}$/.test(String(v)) && String(v) !== '0'; }
  /** queue an asynchronous backend call; returns a result handle in "pending" state */
  _async(op, method, params, post) {
    const h = this.nextHandle++;
    this.results.set(h, { handle: h, op, status: 'pending', items: null, steamid: this.identity.steamid, timestamp: null, destroyed: false });
    this.queue.push({ h, method, params, post });
    this.lastError = null;
    return h;
  }
  _toItem(i) { // [ASSUMPTION] field names of this simulator; SDK struct layout is not reproduced
    return { itemId: i.itemid, itemDefId: Number(i.itemdefid), quantity: i.quantity,
      flags: { removed: i.state === 'removed', consumed: i.state === 'removed' && i.quantity === 0, noTrade: !!i.trade_restricted_until }, props: i.dynamic_props ? JSON.parse(i.dynamic_props) : {} };
  }

  /** Pump: complete all queued operations in order and return the fired callbacks. */
  async runCallbacks() {
    const fired = [];
    while (this.queue.length) {
      const { h, method, params, post } = this.queue.shift();
      const r = this.results.get(h);
      if (method === '_defs') { this.defs = new Map([...this.backend.itemdefs.values()].map((d) => [d.itemdefid, d])); this.defsLoaded = true; fired.push({ type: 'DefinitionUpdate' }); continue; }
      const res = await this.backend.call(method, { appid: this.backend.appid, steamid: this.identity.steamid, ...params }, { token: this.identity.token });
      const resp = (res.body && res.body.response) || {};
      r.timestamp = Math.floor(this.backend.now.getTime() / 1000); // [DOC] server time of the result
      if (res.http === 200 && resp.success !== false) {
        r.status = 'ok';
        r.items = JSON.parse(resp.item_json || '[]').map((i) => this._toItem(i));
        if (post) post(r);
      } else { r.status = res.code || 'FAIL'; r.items = []; r.error = resp.error; }
      fired.push({ type: r.op === 'eligiblePromo' ? 'EligiblePromoItemDefIDs' : 'ResultReady', handle: h, status: r.status });
    }
    this.events.push(...fired);
    return fired;
  }

  // ---------------- result handles ----------------
  GetResultStatus(h) { const r = this.results.get(h); return !r || r.destroyed ? 'invalid' : r.status; } // [DOC] polling alternative to the callback
  /** [DOC] handle must be ready; output array must be large enough (capacity). */
  GetResultItems(h, capacity = Infinity) {
    const r = this.results.get(h);
    if (!r || r.destroyed) return this._refuse('GetResultItems', 'INVALID_HANDLE', 'неверный или освобождённый дескриптор');
    if (r.status === 'pending') return this._refuse('GetResultItems', 'NOT_READY', 'результат ещё не готов — вызовите runCallbacks()');
    if (r.items.length > capacity) return { ok: false, required: r.items.length };
    return { ok: true, items: r.items.map((i) => ({ ...i })) };
  }
  /** [DOC] fails for an invalid handle or index; name omitted -> list property names [ASSUMPTION] */
  GetResultItemProperty(h, index, name) {
    const r = this.results.get(h);
    if (!r || r.destroyed || r.status !== 'ok' || !Number.isInteger(index) || index < 0 || index >= r.items.length) return null;
    const props = r.items[index].props;
    return name === undefined ? Object.keys(props).join(',') : (name in props ? String(props[name]) : null);
  }
  GetResultTimestamp(h) { const r = this.results.get(h); return r && !r.destroyed && r.timestamp ? r.timestamp : 0; }
  /** [DOC] verify that a result belongs to the given SteamID */
  CheckResultSteamID(h, steamid) { const r = this.results.get(h); return !!r && !r.destroyed && r.steamid === String(steamid); }
  /** [DOC] free the handle */
  DestroyResult(h) { const r = this.results.get(h); if (r) r.destroyed = true; }

  // ---------------- reading ----------------
  GetAllItems() { return this._async('all', 'GetInventory', {}); }
  GetItemsByID(itemIds) {
    if (!this._guard('GetItemsByID')) return 0;
    if (!Array.isArray(itemIds) || !itemIds.length || !itemIds.every((x) => this._id(x))) return this._refuse('GetItemsByID', 'INVALID_INPUT', 'нужен непустой массив itemId');
    return this._async('byId', 'GetItemsByID', { itemid: itemIds.map(String) });
  }

  // ---------------- item definitions ----------------
  /** [DOC] starts async load; always returns true; triggers a definition-update callback */
  LoadItemDefinitions() { if (!this.defsRequested) { this.defsRequested = true; this.queue.push({ method: '_defs' }); } return true; }
  /** [DOC] returns false if definitions aren't loaded */
  GetItemDefinitionIDs() { if (!this.defsLoaded) return this._refuse('GetItemDefinitionIDs', 'DEFS_NOT_LOADED', 'сначала LoadItemDefinitions() и runCallbacks()') || false; return [...this.defs.keys()]; }
  /** [DOC] call LoadItemDefinitions first; [ASSUMPTION] name omitted -> comma-separated property names */
  GetItemDefinitionProperty(itemdefId, name) {
    if (!this.defsLoaded) { this._refuse('GetItemDefinitionProperty', 'DEFS_NOT_LOADED', 'описания не загружены'); return null; }
    const d = this.defs.get(Number(itemdefId)); if (!d) return null;
    if (name === undefined) return Object.keys(d).join(',');
    return name in d ? String(d[name]) : null;
  }

  // ---------------- changes ----------------
  ConsumeItem(itemId, quantity) {
    if (!this._guard('ConsumeItem')) return 0;
    if (!this._id(itemId) || !Number.isInteger(quantity) || quantity < 1) return this._refuse('ConsumeItem', 'INVALID_INPUT', 'нужны itemId и quantity ≥ 1');
    return this._async('consume', 'ConsumeItem', { itemid: String(itemId), quantity });
  }
  /** [DOC] only ONE output item with quantity 1; output itemdef needs an exchange recipe */
  ExchangeItems(generate, destroy) {
    if (!this._guard('ExchangeItems')) return 0;
    if (!Array.isArray(generate) || generate.length !== 1 || (generate[0].quantity ?? 1) !== 1) return this._refuse('ExchangeItems', 'INVALID_INPUT', 'допускается ровно один выходной предмет с количеством 1');
    if (!Array.isArray(destroy) || !destroy.length || !destroy.every((d) => d && this._id(d.itemId) && Number.isInteger(d.quantity) && d.quantity > 0)) return this._refuse('ExchangeItems', 'INVALID_INPUT', 'нужен список материалов { itemId, quantity }');
    return this._async('exchange', 'ExchangeItem', { materialsitemid: destroy.map((d) => String(d.itemId)), materialsquantity: destroy.map((d) => d.quantity), outputitemdefid: generate[0].itemDefId });
  }
  /** [DOC] move / stack / split between items of the same itemdef; dest null = split */
  TransferItemQuantity(sourceId, quantity, destId = null) {
    if (!this._guard('TransferItemQuantity')) return 0;
    if (!this._id(sourceId) || !Number.isInteger(quantity) || quantity < 1 || (destId !== null && !this._id(destId))) return this._refuse('TransferItemQuantity', 'INVALID_INPUT', 'неверные параметры переноса');
    return this._async('transfer', 'TransferItemQuantity', { itemidsource: String(sourceId), quantity, ...(destId !== null ? { itemiddest: String(destId) } : {}) });
  }

  // ---------------- promo ----------------
  /** [DOC] item must carry a "promo" attribute */
  AddPromoItem(itemdefId) {
    if (!this._guard('AddPromoItem')) return 0;
    if (!Number.isInteger(itemdefId) || itemdefId < 1) return this._refuse('AddPromoItem', 'INVALID_INPUT', 'нужен itemdefId');
    return this._async('promo', 'AddPromoItem', { itemdefid: itemdefId });
  }
  /** [ASSUMPTION] modelled as one result that contains every granted item; stops at the first refusal */
  AddPromoItems(itemdefIds) {
    if (!this._guard('AddPromoItems')) return 0;
    if (!Array.isArray(itemdefIds) || !itemdefIds.length || !itemdefIds.every((x) => Number.isInteger(x) && x > 0)) return this._refuse('AddPromoItems', 'INVALID_INPUT', 'нужен массив itemdefId');
    const h = this.nextHandle++;
    this.results.set(h, { handle: h, op: 'promos', status: 'pending', items: null, steamid: this.identity.steamid, timestamp: null, destroyed: false });
    const ids = [...itemdefIds];
    this.queue.push({ h, method: 'AddPromoItem', params: { itemdefid: ids.shift() }, post: (r) => { r.acc = [...(r.acc || []), ...r.items]; if (ids.length) { r.status = 'pending'; this.queue.unshift({ h, method: 'AddPromoItem', params: { itemdefid: ids.shift() }, post: (rr) => { rr.items = [...(r.acc || []), ...rr.items]; } }); } } });
    this.lastError = null; return h;
  }
  /** [DOC] grants all eligible promo items; success even if the user qualifies for nothing */
  GrantPromoItems() { if (!this._guard('GrantPromoItems')) return 0; return this._async('grant', 'AddPromoItem', {}); }
  /** [DOC] invalid handle if the SteamID is not an individual account. [ASSUMPTION] eligibility = promo rules met and not granted yet */
  RequestEligiblePromoItemDefinitionsIDs(steamid) {
    if (!/^9\d{16}$/.test(String(steamid))) return this._refuse('RequestEligiblePromoItemDefinitionsIDs', 'INVALID_STEAMID', 'нужен SteamID отдельного (тестового) пользователя');
    const h = this.nextHandle++;
    this.results.set(h, { handle: h, op: 'eligiblePromo', status: 'pending', items: [], steamid: String(steamid), timestamp: null, destroyed: false, eligible: null });
    this.queue.push({ h, method: 'GetItemDefs', params: {}, post: (r) => {
      const u = this.backend.users.get(String(steamid));
      r.eligible = !u ? [] : [...this.backend.itemdefs.values()].filter((d) => d.promo && !this.backend.promoGranted.has(`${u.steamid}|${d.itemdefid}`) && String(d.promo).split(';').some((rule) => {
        let m;
        if (rule === 'manual') return true;
        if ((m = rule.match(/^owns:(\d+)$/))) return u.ownedApps.includes(Number(m[1]));
        if ((m = rule.match(/^played:(\d+)\/(\d+)$/))) return (u.playtimeMinutes[m[1]] || 0) >= Number(m[2]);
        if ((m = rule.match(/^ach:(.+)$/))) return u.achievements.includes(m[1]);
        return false;
      })).map((d) => d.itemdefid);
      r.items = [];
    } });
    this.lastError = null; return h;
  }
  /** [DOC] call after the eligible-promo result arrived */
  GetEligiblePromoItemDefinitionIDs(h) { const r = this.results.get(h); return r && r.op === 'eligiblePromo' && r.status === 'ok' ? [...r.eligible] : null; }

  // ---------------- dynamic properties transaction ----------------
  /** [DOC] start a property-update transaction (rate-limited per user on submit) */
  StartUpdateProperties() { const u = this.nextUpdate++; this.updates.set(u, { ops: [], submitted: false }); return u; }
  /** [DOC] string, bool, int64 and float values */
  SetProperty(u, itemId, name, value) {
    const t = this.updates.get(u); if (!t || t.submitted) return false;
    if (!this._id(itemId) || typeof name !== 'string' || !/^[A-Za-z0-9_]{1,64}$/.test(name)) return false;
    const v = typeof value === 'string' ? { property_value_string: value } : typeof value === 'boolean' ? { property_value_bool: value }
      : Number.isInteger(value) ? { property_value_int: value } : typeof value === 'number' && Number.isFinite(value) ? { property_value_float: String(value) } : null;
    if (!v) return false;
    t.ops.push({ itemid: String(itemId), property_name: name, ...v }); return true;
  }
  RemoveProperty(u, itemId, name) {
    const t = this.updates.get(u); if (!t || t.submitted || !this._id(itemId) || typeof name !== 'string') return false;
    t.ops.push({ itemid: String(itemId), property_name: name, remove_property: true }); return true;
  }
  /** [DOC] sends the transaction; result-ready callback fires */
  SubmitUpdateProperties(u) {
    const t = this.updates.get(u);
    if (!t || t.submitted || !t.ops.length) return this._refuse('SubmitUpdateProperties', 'INVALID_INPUT', 'пустая или уже отправленная транзакция');
    t.submitted = true;
    const ts = Math.floor(this.backend.now.getTime() / 1000) + 1;
    return this._async('props', 'ModifyItems', { input_json: JSON.stringify({ steamid: this.identity.steamid, timestamp: ts, updates: t.ops }) });
  }

  // ---------------- Steamworks-only / not modelled (always 0 with lastError) ----------------
  GenerateItems() { return this._guard('GenerateItems'); }
  TriggerItemDrop() { return this._guard('TriggerItemDrop'); }
  SerializeResult() { return this._guard('SerializeResult'); }
  DeserializeResult() { return this._guard('DeserializeResult'); }
  RequestPrices() { return this._guard('RequestPrices'); }
  GetNumItemsWithPrices() { return this._guard('GetNumItemsWithPrices'); }
  GetItemsWithPrices() { return this._guard('GetItemsWithPrices'); }
  GetItemPrice() { return this._guard('GetItemPrice'); }
  StartPurchase() { return this._guard('StartPurchase'); }
  TradeItems() { return this._guard('TradeItems'); }
  InspectItem() { return this._guard('InspectItem'); }
  SendItemDropHeartbeat() { return this._guard('SendItemDropHeartbeat'); }
}

const CLIENT_METHODS = Object.getOwnPropertyNames(MockSteamInventoryClient.prototype).filter((m) => /^[A-Z]/.test(m));
module.exports = { MockSteamInventoryClient, CLIENT_METHODS, NOT_ON_GAMESERVER, STEAMWORKS_ONLY, NOT_MODELLED };

// MockInventoryProvider — local implementation of InventoryProvider.
// Talks ONLY to the same-origin local mock server (relative URLs /mock/*). No Steam, no external hosts.
// Action requests are submitted to POST /mock/requests, where the simulated server decides accept/reject.
(function (root) {
  'use strict';
  const base = typeof module !== 'undefined' && module.exports ? require('./InventoryProvider') : root.InventoryProviders;
  const { InventoryProvider, InventoryServiceError } = base;
  const FORBIDDEN_APPIDS = [730, 480]; // never model another app's inventory (730 = CS2, 480 = Spacewar sample)

  // ---- client-side input validation (before anything reaches the backend) ----
  const bad = (msg) => new InventoryServiceError('INVALID_INPUT', msg, { http: null });
  const id64 = (v, name) => { const s = String(v ?? ''); if (!/^\d{1,20}$/.test(s) || s === '0') throw bad(`${name}: ожидается положительный uint64 в виде строки цифр`); return s; };
  const posInt = (v, name, max = 1e9) => { if (!Number.isInteger(v) || v < 1 || v > max) throw bad(`${name}: ожидается целое число 1..${max}`); return v; };
  const list = (v, name, max) => { if (!Array.isArray(v) || !v.length) throw bad(`${name}: ожидается непустой массив`); if (v.length > max) throw bad(`${name}: не больше ${max} элементов`); return v; };
  const itemdef = (v, name) => posInt(v, name, 2 ** 31 - 1);

  class MockInventoryProvider extends InventoryProvider {
    /**
     * @param {object} o
     * @param {Function} o.fetchImpl  fetch-compatible function (browser fetch, or an in-process stub in tests)
     * @param {Function} o.getToken   returns the current mock session token (memory only)
     */
    /**
     * @param {object}  o.inventoryService  OPTIONAL local Inventory Service backend running IN THIS PROCESS
     *                                      (src/invsvc/engine.js InventoryServiceSim). Never a URL: no network.
     * @param {object}  o.identity          test identity for that backend: { steamid, token } from data/invsvc_fixture.json
     */
    constructor({ fetchImpl, getToken = null, inventoryService = null, identity = null } = {}) {
      super();
      if (typeof fetchImpl !== 'function') throw new Error('fetchImpl is required');
      this._fetch = fetchImpl; this._token = null;
      this._getToken = getToken || (() => this._token); // session token lives in memory only
      if (inventoryService) {
        if (typeof inventoryService.call !== 'function' || typeof inventoryService === 'function') throw new Error('inventoryService must be a local in-process backend with call()');
        if (FORBIDDEN_APPIDS.includes(inventoryService.appid)) throw new Error(`appid ${inventoryService.appid} принадлежит другому приложению — не моделируется`);
        if (!identity || !/^sim-/.test(String(identity.token)) || !/^\d{17}$/.test(String(identity.steamid)) || /^7656119/.test(String(identity.steamid))) throw new Error('identity must be a fake test identity { steamid: "9000…", token: "sim-…" }');
      }
      this._svc = inventoryService; this._identity = identity;
    }
    info() { return { name: 'MockInventoryProvider', enabled: true, network: 'local only (same-origin /mock/*)', description: 'Локальная симуляция: тестовые профили, моковые предметы, решения принимает локальный сервер-симулятор' }; }

    _path(p) { if (!/^\/mock\//.test(p)) throw new Error('MockInventoryProvider may only call relative /mock/* paths'); return p; }
    async _json(method, p, body) {
      const t = this._getToken();
      const r = await this._fetch(this._path(p), { method, credentials: 'omit', headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: 'Bearer ' + t } : {}) }, body: body ? JSON.stringify(body) : undefined });
      let j = null; try { j = await r.json(); } catch { /* not json */ }
      return { status: r.status, ok: r.ok, json: j };
    }

    // ---------- mock-only session (fake test accounts; not part of the InventoryProvider contract) ----------
    async signInTestAccount(username, mockPassword) {
      if (!/^test_[a-z_]+$/.test(String(username))) throw Object.assign(new Error('Только тестовые аккаунты test_*'), { code: 'NOT_TEST_ACCOUNT' });
      const r = await this._json('POST', '/mock/login', { username, password: mockPassword });
      if (!r.ok) throw Object.assign(new Error((r.json && r.json.error) || `HTTP ${r.status}`), { code: r.json && r.json.code });
      this._token = r.json.token; return { username: r.json.username, displayName: r.json.displayName };
    }
    async signOut() { try { await this._json('POST', '/mock/logout'); } finally { this._token = null; } }
    get signedIn() { return !!this._getToken(); }

    async _ok(method, p, body) {
      const r = await this._json(method, p, body);
      if (!r.ok || (r.json && r.json.success === false)) throw Object.assign(new Error((r.json && r.json.error) || `HTTP ${r.status}`), { code: r.json && r.json.code, status: r.status });
      return r.json;
    }
    getSession() { return this._ok('GET', '/mock/me'); }
    async listMarketListings() { return (await this._ok('GET', '/mock/market/mylistings')).listings; }
    async listTradeOffers() { return (await this._ok('GET', '/mock/tradeoffers')).offers; }
    inspectItem(assetid) { return this._ok('GET', '/mock/inspect?assetid=' + encodeURIComponent(assetid)); }
    async getJournal() { return (await this._ok('GET', '/mock/changelog')).changelog; }

    async getProfile(owner) {
      const r = await this._json('GET', `/mock/profile/${encodeURIComponent(owner)}`);
      if (!r.ok) throw Object.assign(new Error((r.json && r.json.error) || `HTTP ${r.status}`), { code: r.json && r.json.code });
      return r.json;
    }
    getInventoryPage(owner, { start = null, count = 10, signal } = {}) {
      const qs = new URLSearchParams({ l: 'russian', count: String(count), ...(start ? { start_assetid: start } : {}) });
      return this._fetch(this._path(`/mock/inventory/${encodeURIComponent(owner)}/730/2?${qs}`), { signal, credentials: 'omit' });
    }

    // ---------- Steam Inventory Service operations, modelled LOCALLY (in-process simulator, no network) ----------
    async _svcCall(method, params) {
      if (!this._svc) throw new InventoryServiceError('NO_LOCAL_BACKEND', 'Локальный симулятор Inventory Service не подключён к провайдеру');
      const r = await this._svc.call(method, { appid: this._svc.appid, steamid: this._identity.steamid, ...params }, { token: this._identity.token });
      const resp = (r.body && r.body.response) || {};
      if (r.http !== 200 || resp.success === false) {
        throw new InventoryServiceError(r.code || 'FAILED', resp.error || `HTTP ${r.http}`, { http: r.http, retryable: r.http === 503 || r.http === 429 });
      }
      const raw = resp.item_json ?? resp.itemdef_json ?? '[]';
      return { items: JSON.parse(raw), replayed: resp.replayed === true, journalSeq: r.seq };
    }
    async getAllItems() { return this._svcCall('GetInventory', {}); }
    async getItemsByID(itemIds) { return this._svcCall('GetItemsByID', { itemid: list(itemIds, 'itemIds', 100).map((x) => id64(x, 'itemId')) }); }
    async getItemDefinitions(itemdefIds = []) {
      if (!Array.isArray(itemdefIds)) throw bad('itemdefIds: ожидается массив');
      return this._svcCall('GetItemDefs', itemdefIds.length ? { itemdefids: itemdefIds.map((x) => itemdef(x, 'itemdefId')) } : {});
    }
    async getQuantity(itemdefIds) { return this._svcCall('GetQuantity', { itemdefid: list(itemdefIds, 'itemdefIds', 100).map((x) => itemdef(x, 'itemdefId')) }); }
    /** Trusted-server semantics (AddItem). Locally only for the test publisher identity. */
    async addItems(itemdefIds, { requestId, tradeRestriction = false } = {}) {
      return this._svcCall('AddItem', { itemdefid: list(itemdefIds, 'itemdefIds', 50).map((x) => itemdef(x, 'itemdefId')), ...(requestId ? { requestid: id64(requestId, 'requestId') } : {}), ...(tradeRestriction ? { trade_restriction: 1 } : {}) });
    }
    async consumeItem(itemId, quantity = 1, { requestId } = {}) {
      return this._svcCall('ConsumeItem', { itemid: id64(itemId, 'itemId'), quantity: posInt(quantity, 'quantity'), ...(requestId ? { requestid: id64(requestId, 'requestId') } : {}) });
    }
    async exchangeItems({ materials, outputItemDefId } = {}) {
      list(materials, 'materials', 100).forEach((m, i) => { if (!m || typeof m !== 'object') throw bad(`materials[${i}]: ожидается { itemId, quantity }`); });
      const ids = materials.map((m) => id64(m.itemId, 'materials.itemId'));
      if (new Set(ids).size !== ids.length) throw bad('materials: itemId не должны повторяться');
      return this._svcCall('ExchangeItem', { materialsitemid: ids, materialsquantity: materials.map((m) => posInt(m.quantity, 'materials.quantity')), outputitemdefid: itemdef(outputItemDefId, 'outputItemDefId') });
    }
    async transferItemQuantity(sourceId, quantity, destId = null) {
      const src = id64(sourceId, 'sourceId'); const q = posInt(quantity, 'quantity');
      const dst = destId === null ? null : id64(destId, 'destId');
      if (dst === src) throw bad('sourceId и destId должны различаться');
      return this._svcCall('TransferItemQuantity', { itemidsource: src, quantity: q, ...(dst ? { itemiddest: dst } : {}) });
    }
    async consolidate(itemdefIds, { force = false } = {}) { return this._svcCall('Consolidate', { itemdefid: list(itemdefIds, 'itemdefIds', 100).map((x) => itemdef(x, 'itemdefId')), ...(force ? { force: 1 } : {}) }); }
    async updateItemProperties(updates, { timestamp } = {}) {
      list(updates, 'updates', 100);
      if (!Number.isInteger(timestamp) || timestamp < 1) throw bad('timestamp: ожидается Unix-время в секундах');
      const norm = updates.map((u, i) => {
        if (!u || typeof u !== 'object') throw bad(`updates[${i}]: ожидается объект`);
        if (typeof u.name !== 'string' || !/^[A-Za-z0-9_]{1,64}$/.test(u.name)) throw bad(`updates[${i}].name: 1..64 символов [A-Za-z0-9_]`);
        const o = { itemid: id64(u.itemId, `updates[${i}].itemId`), property_name: u.name };
        if (u.remove) return { ...o, remove_property: true };
        const t = typeof u.value;
        if (t === 'string') o.property_value_string = u.value;
        else if (t === 'boolean') o.property_value_bool = u.value;
        else if (t === 'number' && Number.isInteger(u.value)) o.property_value_int = u.value;
        else if (t === 'number' && Number.isFinite(u.value)) o.property_value_float = String(u.value);
        else throw bad(`updates[${i}].value: строка, bool, целое или конечное число`);
        return o;
      });
      return this._svcCall('ModifyItems', { input_json: JSON.stringify({ steamid: this._identity && this._identity.steamid, timestamp, updates: norm }) });
    }
    async addPromoItem(itemdefId, { requestId } = {}) { return this._svcCall('AddPromoItem', { itemdefid: itemdef(itemdefId, 'itemdefId'), ...(requestId ? { requestid: id64(requestId, 'requestId') } : {}) }); }
    /** [ASSUMPTION] modelled as sequential AddPromoItem calls; stops at the first refusal. */
    async addPromoItems(itemdefIds) {
      const ids = list(itemdefIds, 'itemdefIds', 50).map((x) => itemdef(x, 'itemdefId'));
      const items = []; for (const id of ids) items.push(...(await this.addPromoItem(id)).items);
      return { items, replayed: false };
    }
    async grantPromoItems() { return this._svcCall('AddPromoItem', {}); }

    async submitActionRequest(req) {
      const r = await this._json('POST', '/mock/requests', { clientRequestId: req.clientRequestId, type: req.type, payload: req.payload, consent: req.consent });
      if (r.status >= 500 || !r.json) throw Object.assign(new Error(`Сервер-симулятор недоступен (HTTP ${r.status})`), { code: 'HTTP_' + r.status });
      if (r.status === 400 || r.status === 401) throw Object.assign(new Error(r.json.error || 'Заявка не принята к рассмотрению'), { code: r.json.code || 'HTTP_' + r.status });
      return { status: r.json.status, decision: r.json.decision, result: r.json.result, serverRequestId: r.json.requestId };
    }
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { MockInventoryProvider };
  else root.InventoryProviders = Object.assign(root.InventoryProviders || {}, { MockInventoryProvider });
})(typeof window !== 'undefined' ? window : globalThis);

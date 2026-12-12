// InventoryProvider — contract between the inventory UI and any inventory backend.
//
// Key idea: a player's confirmation is CONSENT to an action, not the action itself.
// Confirming creates a local command ("action request"). The backend (server) makes the final decision
// and may still reject it (policy, limits, the item changed since the player saw it, temporary failure...).
//
// Lifecycle of an action request:
//   draft ──(player confirms)──▶ consented ──▶ submitted ──▶ accepted | rejected | failed
//     └──(player cancels)──▶ cancelled
//
// Implementations:
//   MockInventoryProvider  — local, talks only to the same-origin mock server (/mock/*). Default.
//   SteamInventoryProvider — DISABLED design stub, no network code (see docs/STEAM_PROVIDER_DESIGN.md).
(function (root) {
  'use strict';

  const ACTION_TYPES = ['sell', 'trade', 'ask', 'delete', 'confirm_listing', 'confirm_offer', 'unlist', 'cancel_offer'];
  const STATUS = { DRAFT: 'draft', CONSENTED: 'consented', SUBMITTED: 'submitted', ACCEPTED: 'accepted', REJECTED: 'rejected', FAILED: 'failed', CANCELLED: 'cancelled' };
  const FINAL = [STATUS.ACCEPTED, STATUS.REJECTED, STATUS.FAILED, STATUS.CANCELLED];
  const STATUS_RU = { draft: 'черновик', consented: 'согласие получено', submitted: 'отправлена на сервер', accepted: 'принята сервером', rejected: 'отклонена сервером', failed: 'ошибка доставки', cancelled: 'отменена игроком' };

  class NotImplementedError extends Error { constructor(m) { super(`${m} is not implemented by this provider`); this.code = 'NOT_IMPLEMENTED'; } }
  /** Error of an Inventory Service operation (validation, refusal or failure). */
  class InventoryServiceError extends Error {
    constructor(code, message, { http = null, retryable = false, requirements = null } = {}) { super(message); this.code = code; this.http = http; this.retryable = retryable; if (requirements) this.requirements = requirements; }
  }

  // ---------- Steam Inventory Service operations ----------
  // LOCAL_OPS: semantics documented by Steamworks that can be modelled and unit-tested locally (no appID, no network).
  const LOCAL_OPS = ['getAllItems', 'getItemsByID', 'getItemDefinitions', 'getQuantity', 'addItems', 'consumeItem', 'exchangeItems',
    'transferItemQuantity', 'consolidate', 'updateItemProperties', 'addPromoItem', 'addPromoItems', 'grantPromoItems'];
  // Common Steamworks prerequisites for ANY real call (partner must set these up themselves; nothing here requests them).
  const COMMON_REQUIREMENTS = [
    'Собственная учётная запись Steamworks и собственный appID (не чужого приложения, не CS2)',
    'ItemDefs загружены в разделе Steam Inventory, включена галочка «Enable Inventory Service»',
    'Steam Economy Settings: видимость Private на время тестов (доступ только у группы партнёров Steamworks)',
  ];
  const CLIENT = 'Игровой клиент на Steamworks SDK с вашим appID, тестовые аккаунты из группы партнёров';
  const SERVER = 'Доверенный сервер и ключ издателя Web API с правом Economy, созданный администратором вашей учётной записи (хранится только на сервере)';
  // STEAMWORKS_ONLY: cannot be meaningfully tested without a real app; sandbox: true only where Steamworks documents one.
  const STEAMWORKS_ONLY = {
    generateItems:          { where: 'клиент (SDK)', needs: [CLIENT, 'Аккаунт из группы издателя игры (метод только для прототипирования)'], sandbox: false },
    triggerItemDrop:        { where: 'клиент (SDK)', needs: [CLIENT, 'ItemDef типа playtimegenerator; учёт игрового времени ведут серверы Steam'], sandbox: false },
    requestPrices:          { where: 'клиент (SDK)', needs: [CLIENT, 'Цены в ItemDefs (price / price_category)'], sandbox: false },
    getItemPrice:           { where: 'клиент (SDK)', needs: [CLIENT, 'Цены в ItemDefs; предварительный RequestPrices'], sandbox: false },
    getItemsWithPrices:     { where: 'клиент (SDK)', needs: [CLIENT, 'Цены в ItemDefs; предварительный RequestPrices'], sandbox: false },
    startPurchase:          { where: 'клиент (SDK) + оверлей Steam', needs: [CLIENT, 'Цены в ItemDefs', 'Аккаунты команды разработки/издателя: до релиза их покупки идут через sandbox'], sandbox: true },
    serializeResult:        { where: 'клиент (SDK)', needs: [CLIENT, 'Подпись результата делает Steam; локально не эмулируется'], sandbox: false },
    deserializeResult:      { where: 'клиент / игровой сервер (SDK)', needs: [CLIENT, 'Подписанный результат от Steam'], sandbox: false },
    checkResultSteamID:     { where: 'клиент / игровой сервер (SDK)', needs: [CLIENT], sandbox: false },
    requestEligiblePromoItemDefinitionsIDs: { where: 'клиент (SDK)', needs: [CLIENT, 'ItemDefs с атрибутом promo'], sandbox: false },
    getPriceSheet:          { where: 'Web API (отдельный публичный хост, см. docs)', needs: [SERVER, 'Цены в ItemDefs'], sandbox: false },
  };
  const requirementsFor = (op) => ({ op, common: COMMON_REQUIREMENTS, ...STEAMWORKS_ONLY[op] });

  /** Abstract provider. Subclasses implement the async methods marked "abstract". */
  class InventoryProvider {
    constructor() { this._seq = 0; this.requests = new Map(); }

    /** @returns {{ name:string, network:string, enabled:boolean, description:string }} */
    info() { throw new NotImplementedError('info'); }

    // ---------- read (abstract) ----------
    /** Profile of a test/real user. */
    async getProfile(owner) { throw new NotImplementedError('getProfile'); }                                  // eslint-disable-line no-unused-vars
    /** One page of inventory. Returns the raw Response so the caller can handle 403/429/5xx itself. */
    async getInventoryPage(owner, { start = null, count = 10, signal } = {}) { throw new NotImplementedError('getInventoryPage'); } // eslint-disable-line no-unused-vars
    /** Current signed-in session: { username, wallet, ... }. */
    async getSession() { throw new NotImplementedError('getSession'); }
    /** Player's market listings as known by the backend. */
    async listMarketListings() { throw new NotImplementedError('listMarketListings'); }
    /** Player's trade offers as known by the backend. */
    async listTradeOffers() { throw new NotImplementedError('listTradeOffers'); }
    /** Extra item details (e.g. wear value) if the backend exposes them. */
    async inspectItem(assetid) { throw new NotImplementedError('inspectItem'); }                                // eslint-disable-line no-unused-vars
    /** Backend journal of changes and request decisions (for transparency in the UI). */
    async getJournal() { throw new NotImplementedError('getJournal'); }

    // ---------- Steam Inventory Service operations (abstract; LOCAL_OPS) ----------
    async getAllItems() { throw new NotImplementedError('getAllItems'); }
    async getItemsByID(itemIds) { throw new NotImplementedError('getItemsByID'); }                                   // eslint-disable-line no-unused-vars
    async getItemDefinitions(itemdefIds) { throw new NotImplementedError('getItemDefinitions'); }                    // eslint-disable-line no-unused-vars
    async getQuantity(itemdefIds) { throw new NotImplementedError('getQuantity'); }                                  // eslint-disable-line no-unused-vars
    async addItems(itemdefIds, opts) { throw new NotImplementedError('addItems'); }                                  // eslint-disable-line no-unused-vars
    async consumeItem(itemId, quantity, opts) { throw new NotImplementedError('consumeItem'); }                      // eslint-disable-line no-unused-vars
    async exchangeItems(spec) { throw new NotImplementedError('exchangeItems'); }                                    // eslint-disable-line no-unused-vars
    async transferItemQuantity(sourceId, quantity, destId) { throw new NotImplementedError('transferItemQuantity'); } // eslint-disable-line no-unused-vars
    async consolidate(itemdefIds, opts) { throw new NotImplementedError('consolidate'); }                            // eslint-disable-line no-unused-vars
    async updateItemProperties(updates, opts) { throw new NotImplementedError('updateItemProperties'); }             // eslint-disable-line no-unused-vars
    async addPromoItem(itemdefId, opts) { throw new NotImplementedError('addPromoItem'); }                           // eslint-disable-line no-unused-vars
    async addPromoItems(itemdefIds) { throw new NotImplementedError('addPromoItems'); }                              // eslint-disable-line no-unused-vars
    async grantPromoItems() { throw new NotImplementedError('grantPromoItems'); }

    // ---------- operations that need a real Steamworks app (never simulated as "real") ----------
    async generateItems() { throw this._steamworksOnly('generateItems'); }
    async triggerItemDrop() { throw this._steamworksOnly('triggerItemDrop'); }
    async requestPrices() { throw this._steamworksOnly('requestPrices'); }
    async getItemPrice() { throw this._steamworksOnly('getItemPrice'); }
    async getItemsWithPrices() { throw this._steamworksOnly('getItemsWithPrices'); }
    async startPurchase() { throw this._steamworksOnly('startPurchase'); }
    async serializeResult() { throw this._steamworksOnly('serializeResult'); }
    async deserializeResult() { throw this._steamworksOnly('deserializeResult'); }
    async checkResultSteamID() { throw this._steamworksOnly('checkResultSteamID'); }
    async requestEligiblePromoItemDefinitionsIDs() { throw this._steamworksOnly('requestEligiblePromoItemDefinitionsIDs'); }
    async getPriceSheet() { throw this._steamworksOnly('getPriceSheet'); }
    _steamworksOnly(op) {
      const req = requirementsFor(op);
      return new InventoryServiceError('STEAMWORKS_REQUIRED', `${op}: нужен собственный appID и настройки Steamworks (${req.where}); локально не тестируется`, { requirements: req });
    }

    // ---------- action requests (shared logic) ----------
    /**
     * Create a local command for an action. Nothing is sent anywhere yet.
     * @param {string} type one of ACTION_TYPES
     * @param {object} payload action parameters (assetid, price, partner, ...)
     * @param {string} summary human-readable description shown to the player
     */
    createActionRequest(type, payload, summary) {
      if (!ACTION_TYPES.includes(type)) throw Object.assign(new Error(`unknown action type: ${type}`), { code: 'BAD_TYPE' });
      if (!payload || typeof payload !== 'object') throw Object.assign(new Error('payload must be an object'), { code: 'BAD_PAYLOAD' });
      const req = { clientRequestId: `CR-${String(++this._seq).padStart(4, '0')}`, type, payload: { ...payload }, summary: String(summary || type),
        status: STATUS.DRAFT, consent: null, serverRequestId: null, decision: null, result: null, history: [] };
      this._set(req, STATUS.DRAFT);
      this.requests.set(req.clientRequestId, req);
      return req;
    }
    /** Player declined in the dialog. Nothing is sent. */
    cancelActionRequest(req) { this._assert(req, [STATUS.DRAFT]); this._set(req, STATUS.CANCELLED); return req; }
    /**
     * Player confirmed: record consent and hand the command to the backend.
     * The returned request has a final status; ACCEPTED is decided by the server, never by the client.
     */
    async confirmActionRequest(req, consentText) {
      this._assert(req, [STATUS.DRAFT]);
      req.consent = { given: true, at: new Date().toISOString(), text: String(consentText || '') };
      this._set(req, STATUS.CONSENTED);
      this._set(req, STATUS.SUBMITTED);
      try {
        const d = await this.submitActionRequest(req); // abstract: deliver to backend, return its decision
        req.serverRequestId = d.serverRequestId || null; req.decision = d.decision || null; req.result = d.result || null;
        this._set(req, d.status === 'accepted' ? STATUS.ACCEPTED : STATUS.REJECTED);
      } catch (e) {
        req.decision = { by: 'transport', code: e.code || 'TRANSPORT_ERROR', reason: e.message };
        this._set(req, STATUS.FAILED);
      }
      return req;
    }
    /** abstract: deliver a consented request to the backend; must resolve to { status:'accepted'|'rejected', decision, result, serverRequestId } */
    async submitActionRequest(req) { throw new NotImplementedError('submitActionRequest'); } // eslint-disable-line no-unused-vars

    listActionRequests() { return [...this.requests.values()].reverse(); }

    _set(req, status) { req.status = status; req.history.push({ status, at: new Date().toISOString() }); }
    _assert(req, allowed) { if (!allowed.includes(req.status)) throw Object.assign(new Error(`request ${req.clientRequestId} is ${req.status}`), { code: 'BAD_STATE' }); }
  }

  const api = { InventoryProvider, NotImplementedError, InventoryServiceError, ACTION_TYPES, STATUS, FINAL, STATUS_RU, LOCAL_OPS, STEAMWORKS_ONLY, COMMON_REQUIREMENTS, requirementsFor };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.InventoryProviders = Object.assign(root.InventoryProviders || {}, api);
})(typeof window !== 'undefined' ? window : globalThis);

// SteamInventoryProvider — DISABLED DESIGN STUB. Contains no network code and cannot be enabled at runtime.
// It is not served to the browser and not loaded by server.js. See docs/STEAM_PROVIDER_DESIGN.md.
//
// Intended future shape (only through official, documented Steamworks paths):
//   * The browser/game client NEVER holds a publisher key and never calls privileged Web API methods.
//   * Reads and action requests go to YOUR OWN trusted backend; that backend is the authority and
//     decides whether an action is allowed (game state, anti-fraud, limits).
//   * Grants of specific items happen only on that trusted server, using a publisher Web API key
//     created by a Steamworks administrator and stored server-side (never in this repository).
//   * Promo items: only itemdefs that carry a "promo" attribute; purchases: the official Steam purchase
//     flow (prices in itemdefs + Steam overlay / Item Store), not a custom payment path.
//   * Player confirmation in the UI remains consent only; the backend may still reject the request.
'use strict';
const { InventoryProvider, NotImplementedError, LOCAL_OPS, STEAMWORKS_ONLY, COMMON_REQUIREMENTS } = require('./InventoryProvider');

// What a REAL implementation would need, per operation. Nothing here requests, stores or derives any access.
const CLIENT_SDK = 'Игровой клиент на Steamworks SDK с вашим appID';
const TRUSTED_SERVER = 'Доверенный сервер + ключ издателя с правом Economy (создаёт администратор вашей учётной записи Steamworks)';
const REQUIREMENTS = {
  common: COMMON_REQUIREMENTS,
  getAllItems: [CLIENT_SDK + ' (ISteamInventory::GetAllItems)', 'или ' + TRUSTED_SERVER + ' (IInventoryService/GetInventory)'],
  getItemsByID: [CLIENT_SDK + ' (ISteamInventory::GetItemsByID)'],
  getItemDefinitions: [CLIENT_SDK + ' (LoadItemDefinitions / GetItemDefinitionIDs)', 'или ' + TRUSTED_SERVER + ' (GetItemDefs)'],
  getQuantity: [TRUSTED_SERVER + ' (GetQuantity)'],
  addItems: [TRUSTED_SERVER + ' (AddItem); выдача только по проверенному сервером событию'],
  consumeItem: [CLIENT_SDK + ' (ConsumeItem)', 'или ' + TRUSTED_SERVER + ' (ConsumeItem)'],
  exchangeItems: [CLIENT_SDK + ' (ExchangeItems) или ' + TRUSTED_SERVER + ' (ExchangeItem)', 'ItemDef результата с атрибутом exchange'],
  transferItemQuantity: [CLIENT_SDK + ' (TransferItemQuantity)'],
  consolidate: [TRUSTED_SERVER + ' (Consolidate)'],
  updateItemProperties: [CLIENT_SDK + ' (StartUpdateProperties / SetProperty / SubmitUpdateProperties)', 'или ' + TRUSTED_SERVER + ' (ModifyItems)'],
  addPromoItem: ['ItemDef с атрибутом promo', CLIENT_SDK + ' (AddPromoItem) или ' + TRUSTED_SERVER + ' (AddPromoItem, для manual)'],
  addPromoItems: ['ItemDefs с атрибутом promo', CLIENT_SDK + ' (AddPromoItems)'],
  grantPromoItems: ['ItemDefs с атрибутом promo', CLIENT_SDK + ' (GrantPromoItems)'],
  ...Object.fromEntries(Object.entries(STEAMWORKS_ONLY).map(([k, v]) => [k, v.needs])),
};

const ENABLED = false; // hard-coded; there is no config switch, env variable or flag that changes this

class SteamInventoryProvider extends InventoryProvider {
  constructor() {
    super();
    if (!ENABLED) throw Object.assign(new Error('SteamInventoryProvider is disabled: design stub only, no network code'), { code: 'PROVIDER_DISABLED' });
  }
  info() { return { name: 'SteamInventoryProvider', enabled: false, network: 'none (stub)', description: 'Отключено. Будущая интеграция только через собственный доверенный сервер и официальные механизмы Steamworks' }; }
  static requirements() { return REQUIREMENTS; }
  async getProfile() { throw new NotImplementedError('SteamInventoryProvider.getProfile'); }
  async getInventoryPage() { throw new NotImplementedError('SteamInventoryProvider.getInventoryPage'); }
  async submitActionRequest() { throw new NotImplementedError('SteamInventoryProvider.submitActionRequest'); }
}

// Every LOCAL_OPS method on the disabled provider fails with the list of real-world prerequisites.
for (const op of LOCAL_OPS) {
  SteamInventoryProvider.prototype[op] = async function () { throw Object.assign(new NotImplementedError(`SteamInventoryProvider.${op}`), { requirements: { common: COMMON_REQUIREMENTS, needs: REQUIREMENTS[op] } }); };
}

module.exports = { SteamInventoryProvider, ENABLED, REQUIREMENTS };

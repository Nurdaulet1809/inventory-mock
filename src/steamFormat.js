// Steam-like inventory format helpers (build on the mock server, parse in the UI).
// Based on the publicly known shape of the community inventory response: assets[] + descriptions[]
// joined by classid_instanceid, with tags for Rarity / Exterior / Quality / Type / Weapon.
// MOCK: field set is an approximation, real responses may contain more fields or differ.
(function (root) {
  'use strict';

  const RARITY = {
    // key: [internal_name, localized (ru), color]
    base:       ['Rarity_Common',           'Базового класса', 'b0c3d9'],
    consumer:   ['Rarity_Common_Weapon',    'Ширпотреб',       'b0c3d9'],
    industrial: ['Rarity_Uncommon_Weapon',  'Промышленное',    '5e98d9'],
    milspec:    ['Rarity_Rare_Weapon',      'Армейское',       '4b69ff'],
    restricted: ['Rarity_Mythical_Weapon',  'Запрещённое',     '8847ff'],
    classified: ['Rarity_Legendary_Weapon', 'Засекреченное',   'd32ce6'],
    covert:     ['Rarity_Ancient_Weapon',   'Тайное',          'eb4b4b'],
  };
  const RARITY_ORDER = ['base', 'consumer', 'industrial', 'milspec', 'restricted', 'classified', 'covert'];
  const EXTERIOR = ['Прямо с завода', 'Немного поношенное', 'После полевых испытаний', 'Поношенное', 'Закалённое в боях'];
  const TYPE_RU = { Rifle: 'Винтовка', Pistol: 'Пистолет', SMG: 'Пистолет-пулемёт', 'Sniper Rifle': 'Снайперская винтовка', Knife: 'Нож', Gloves: 'Перчатки', Agent: 'Агент', Sticker: 'Наклейка', Container: 'Контейнер', Key: 'Ключ', Graffiti: 'Граффити', 'Music Kit': 'Набор музыки', Collectible: 'Коллекционный предмет' };

  function buildDescription(classid, instanceid, c, appid) {
    const r = RARITY[c.rarity];
    const tags = [];
    if (c.type) tags.push({ category: 'Type', internal_name: 'CSGO_Type_' + c.type.replace(/\s/g, ''), localized_category_name: 'Тип', localized_tag_name: TYPE_RU[c.type] || c.type });
    if (c.weaponTag) tags.push({ category: 'Weapon', internal_name: c.weaponTag, localized_category_name: 'Оружие', localized_tag_name: c.weapon });
    const q = c.statTrak ? ['strange', 'StatTrak™', 'CF6A32'] : c.souvenir ? ['tournament', 'Сувенир', 'FFD700'] : (c.type === 'Knife' || c.type === 'Gloves') ? ['unusual', '★', '8650AC'] : ['normal', 'Обычный', null];
    tags.push({ category: 'Quality', internal_name: q[0], localized_category_name: 'Категория', localized_tag_name: q[1], ...(q[2] ? { color: q[2] } : {}) });
    tags.push({ category: 'Rarity', internal_name: r[0], localized_category_name: 'Качество', localized_tag_name: r[1], color: r[2] });
    if (c.exterior !== null && c.exterior !== undefined) tags.push({ category: 'Exterior', internal_name: 'WearCategory' + c.exterior, localized_category_name: 'Износ', localized_tag_name: EXTERIOR[c.exterior] });
    return {
      appid, classid, instanceid, currency: 0, background_color: '', icon_url: `/mock/img/${classid}.svg`,
      tradable: c.tradable === false ? 0 : 1,
      name: c.name, name_color: q[2] || 'D2D2D2',
      type: `${c.statTrak ? 'StatTrak™ ' : c.souvenir ? 'Сувенирный ' : ''}${r[1]} ${(TYPE_RU[c.type] || '').toLowerCase()}`.trim(),
      market_name: c.name, market_hash_name: c.market_hash_name,
      commodity: c.type === 'Container' ? 1 : 0,
      market_tradable_restriction: 7, marketable: c.marketable ? 1 : 0,
      actions: c.weaponTag ? [{ link: 'mock://inspect/%assetid%', name: 'Осмотреть в игре…' }] : [],
      tags,
    };
  }

  // Join assets + descriptions into flat items for the UI. Unknown descriptions are reported, not fatal.
  function parseInventory(resp, now = new Date()) {
    if (resp === null) throw Object.assign(new Error('Инвентарь закрыт или недоступен'), { code: 'PRIVATE' });
    if (typeof resp !== 'object') throw Object.assign(new Error('Неожиданный ответ сервера'), { code: 'BAD_RESPONSE' });
    if (!resp.success) throw Object.assign(new Error('Сервер вернул success: false'), { code: 'NO_SUCCESS' });
    const descs = new Map((resp.descriptions || []).map((d) => [`${d.classid}_${d.instanceid}`, d]));
    const items = [], missing = [];
    for (const a of resp.assets || []) {
      const d = descs.get(`${a.classid}_${a.instanceid}`);
      if (!d) { missing.push(a.assetid); continue; }
      const tag = (cat) => (d.tags || []).find((t) => t.category === cat);
      const hold = (d.owner_descriptions || []).find((o) => o.mock_hold_until);
      const holdUntil = hold ? hold.mock_hold_until : null;
      items.push({
        assetid: a.assetid, classid: a.classid, instanceid: a.instanceid, amount: Number(a.amount || 1),
        name: d.name, marketHashName: d.market_hash_name, type: d.type, nameColor: d.name_color,
        rarityKey: rarityKeyFromInternal(tag('Rarity') && tag('Rarity').internal_name),
        rarity: tag('Rarity') ? tag('Rarity').localized_tag_name : '', rarityColor: tag('Rarity') ? tag('Rarity').color : 'b0c3d9',
        exterior: tag('Exterior') ? tag('Exterior').localized_tag_name : null,
        weapon: tag('Weapon') ? tag('Weapon').localized_tag_name : null,
        category: tag('Type') ? tag('Type').localized_tag_name : null,
        statTrak: !!(tag('Quality') && tag('Quality').internal_name === 'strange'),
        quality: tag('Quality') ? tag('Quality').localized_tag_name : null,
        icon: d.icon_url, sortName: d.name.replace(/^(StatTrak™|Сувенирный|★)\s*/u, ''),
        tradable: !!d.tradable && !(holdUntil && new Date(holdUntil) > now),
        marketable: !!d.marketable && !(holdUntil && new Date(holdUntil) > now),
        holdUntil, holdText: hold ? hold.value : null,
        inspect: (d.actions || [])[0] ? d.actions[0].link.replace('%assetid%', a.assetid) : null,
      });
    }
    return { items, missing, total: resp.total_inventory_count || 0, more: !!resp.more_items, last: resp.last_assetid || null };
  }

  function rarityKeyFromInternal(internal) {
    return Object.keys(RARITY).find((k) => RARITY[k][0] === internal) || 'base';
  }

  // Steam Community Market fees as publicly described: 5% Steam + 10% game (CS), each at least 1 minor unit,
  // computed from the amount the seller receives. Returns the seller's net for a given buyer price.
  function marketFees(net) {
    const steam = Math.max(1, Math.floor(net * 0.05));
    const game = Math.max(1, Math.floor(net * 0.10));
    return { steam, game, buyerPays: net + steam + game };
  }
  function netFromBuyerPrice(price) {
    if (!Number.isInteger(price) || price < 3) throw new RangeError('price too low');
    let net = Math.floor(price / 1.15);
    while (marketFees(net + 1).buyerPays <= price) net++;
    while (net > 0 && marketFees(net).buyerPays > price) net--;
    return { net, ...marketFees(net) };
  }

  const api = { TYPE_RU, RARITY, RARITY_ORDER, EXTERIOR, buildDescription, parseInventory, marketFees, netFromBuyerPrice };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SteamFormat = api;
})(typeof window !== 'undefined' ? window : globalThis);

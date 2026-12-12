// In-memory Steam-like mock API. Pure request -> response logic, no sockets, no external calls.
// All state lives in memory and is rebuilt from data/steam_mock_db.json on reset().
'use strict';
const SF = require('./steamFormat');

const OFFER = { Active: 2, Accepted: 3, Canceled: 6, Declined: 7, NeedsConfirmation: 9 };
const OFFER_RU = { 2: 'Активно', 3: 'Принято', 6: 'Отменено', 7: 'Отклонено', 9: 'Ждёт подтверждения' };
const FAULTS = [null, 'empty', 'delay', 'server_error', 'rate_limit', 'success_false', 'timeout', 'bad_json', 'missing_descriptions'];
const HOLD_DAYS_AFTER_TRADE = 7;
// Server decision policy for player action requests (simulation of a trusted backend's rules)
const POLICIES = ['approve', 'limits', 'reject_all'];
const REQUEST_TYPES = ['sell', 'trade', 'ask', 'delete', 'confirm_listing', 'confirm_offer', 'unlist', 'cancel_offer'];
const SELL_LIMIT = 100000000; // 1 000 000,00 ₸ in tiyn — 'limits' policy // mock assumption for post-trade protection/hold

class MockSteamApi {
  constructor(db, { now = () => new Date(), timeoutDelayMs = 8000, delayMs = 2000 } = {}) {
    this._db = JSON.stringify(db);
    this.now = now;
    this.timeoutDelayMs = timeoutDelayMs; this.delayMs = delayMs;
    this.reset();
  }

  reset() {
    const db = JSON.parse(this._db);
    this.appid = db.appid; this.contextid = db.contextid; this.classes = db.classes;
    this.users = new Map(db.users.map((u) => [u.username, u]));
    this.assets = new Map(db.assets.map((a) => [a.assetid, { ...a, instanceid: a.tradeHoldUntil ? '1' : a.instanceid }]));
    this.nextAssetId = 200000000000; this.nextListing = 1; this.nextOffer = 1;
    this.listings = new Map(); this.offers = new Map();
    this.sessions = new Map(); this.changelog = [];
    this.fault = null; this.rateLimitLeft = 0;
    this.actionRequests = new Map(); this.nextRequest = 1; this.policy = 'approve';
  }

  // ---------- helpers ----------
  _json(status, body, extra = {}) { return { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...extra }, body: JSON.stringify(body) }; }
  _err(status, message, code) { return this._json(status, { success: false, error: message, code }); }
  _auth(headers) {
    const h = (headers && (headers.authorization || headers.Authorization)) || '';
    const tok = h.startsWith('Bearer ') ? h.slice(7) : null;
    return tok ? this.sessions.get(tok) || null : null;
  }
  _inv(username) {
    return [...this.assets.values()].filter((a) => a.owner === username)
      .sort((a, b) => (BigInt(b.assetid) > BigInt(a.assetid) ? 1 : -1)); // newest first, like Steam
  }
  _snap(names) {
    return Object.fromEntries(names.map((n) => [n, { wallet: this.users.get(n).wallet, inventory: this._inv(n).map((a) => a.assetid).sort() }]));
  }
  _log(action, details, names, fn) {
    const before = this._snap(names); const result = fn(); const after = this._snap(names);
    this.changelog.push({ n: this.changelog.length + 1, at: this.now().toISOString(), action, ...details, before, after });
    return result;
  }
  _held(a) { return a.tradeHoldUntil && new Date(a.tradeHoldUntil) > this.now(); }
  _class(a) { return this.classes[`${a.classid}_0`]; }
  _newAssetId() { return String(this.nextAssetId++); }

  // ---------- router ----------
  async handle(method, pathname, query = {}, body = null, headers = {}) {
    const m = pathname.match(/^\/mock\/inventory\/([^/]+)\/(\d+)\/(\d+)$/);
    if (method === 'GET' && m) return this.inventory(m[1], Number(m[2]), m[3], query);
    const pm = pathname.match(/^\/mock\/profile\/([^/]+)$/);
    if (method === 'GET' && pm) return this.profile(pm[1]);
    const im = pathname.match(/^\/mock\/img\/(\d+|avatar-[a-z_]+)\.svg$/);
    if (method === 'GET' && im) return this.image(im[1]);
    const route = `${method} ${pathname}`;
    switch (route) {
      case 'POST /mock/login': return this.login(body);
      case 'POST /mock/logout': { const s = this._auth(headers); if (s) this.sessions.delete(s.token); return this._json(200, { success: true }); }
      case 'GET /mock/me': { const s = this._auth(headers); if (!s) return this._err(401, 'Требуется вход', 'AUTH'); const u = this.users.get(s.username); return this._json(200, { success: true, username: u.username, displayName: u.displayName, wallet: u.wallet }); }
      case 'GET /mock/inspect': return this.inspect(query.assetid);
      case 'POST /mock/item/delete': return this.deleteItem(headers, body);
      case 'POST /mock/requests': return this.submitRequest(headers, body);
      case 'GET /mock/requests': return this.listRequests(headers);
      case 'POST /mock/policy': return this.setPolicy(body);
      case 'GET /mock/policy': return this._json(200, { success: true, policy: this.policy, available: POLICIES });
      case 'GET /mock/scenario': return this._json(200, { success: true, scenario: this.fault, available: FAULTS });
      case 'POST /mock/market/sellitem': return this.sellItem(headers, body);
      case 'POST /mock/market/removelisting': return this.removeListing(headers, body);
      case 'GET /mock/market/mylistings': return this.myListings(headers);
      case 'POST /mock/tradeoffer/new': return this.newOffer(headers, body);
      case 'POST /mock/tradeoffer/cancel': return this.cancelOffer(headers, body);
      case 'GET /mock/tradeoffers': return this.myOffers(headers);
      case 'POST /mock/confirm': return this.confirm(headers, body);
      // test-only helpers: imitate the other side
      case 'POST /mock/simulate/buy_listing': return this.simulateBuy(body);
      case 'POST /mock/simulate/respond_offer': return this.simulateRespond(body);
      case 'POST /mock/scenario': return this.setScenario(body);
      case 'POST /mock/reset': this.reset(); return this._json(200, { success: true });
      case 'GET /mock/changelog': return this._json(200, { success: true, changelog: this.changelog, scenario: this.fault });
      default: return null;
    }
  }

  // ---------- auth ----------
  login(body) {
    const { username, password } = body || {};
    if (typeof username !== 'string' || !username.startsWith('test_')) return this._err(403, 'Разрешены только тестовые аккаунты test_*', 'NOT_TEST_ACCOUNT');
    const u = this.users.get(username);
    if (!u || u.mockPassword !== password) return this._err(401, 'Неверные моковые данные входа', 'BAD_CREDENTIALS');
    const token = `mock-session-${username}-${this.sessions.size + 1}`;
    this.sessions.set(token, { token, username });
    return this._json(200, { success: true, token, username, displayName: u.displayName });
  }

  // ---------- inventory (GET /mock/inventory/:user/730/2?l=russian&count=N&start_assetid=X) ----------
  async inventory(username, appid, contextid, query) {
    if (this.fault === 'rate_limit' && this.rateLimitLeft > 0) { this.rateLimitLeft--; return { status: 429, headers: { 'Retry-After': '1', 'Content-Type': 'text/plain' }, body: 'Too Many Requests' }; }
    if (this.fault === 'server_error') return { status: 500, headers: { 'Content-Type': 'text/html' }, body: '<html><body>Internal Server Error</body></html>' };
    if (this.fault === 'timeout') { await new Promise((r) => setTimeout(r, this.timeoutDelayMs)); }
    if (this.fault === 'delay') { await new Promise((r) => setTimeout(r, this.delayMs)); }
    if (this.fault === 'bad_json') return { status: 200, headers: { 'Content-Type': 'text/html' }, body: '<html>Sorry! Something went wrong</html>' };
    if (this.fault === 'success_false') return this._json(200, { success: false });
    const u = this.users.get(username);
    if (!u || appid !== this.appid || contextid !== this.contextid) return this._json(400, null);
    if (u.inventoryPrivate) return this._json(403, null); // Steam returns 403 with body null for private inventories
    if (this.fault === 'empty') return this._json(200, { total_inventory_count: 0, success: 1, rwgrsn: -2 });
    const count = Math.min(Math.max(Number(query.count) || 75, 1), 2000);
    let list = this._inv(username);
    const total = list.length;
    if (total === 0) return this._json(200, { total_inventory_count: 0, success: 1, rwgrsn: -2 });
    if (query.start_assetid) {
      const i = list.findIndex((a) => a.assetid === String(query.start_assetid));
      list = i >= 0 ? list.slice(i + 1) : [];
    }
    const page = list.slice(0, count);
    const assets = page.map((a) => ({ appid: this.appid, contextid: this.contextid, assetid: a.assetid, classid: a.classid, instanceid: a.instanceid, amount: '1' }));
    const descs = new Map();
    for (const a of page) {
      const key = `${a.classid}_${a.instanceid}`;
      if (descs.has(key)) continue;
      if (this.fault === 'missing_descriptions' && a.classid === '9000014') continue;
      const d = SF.buildDescription(a.classid, a.instanceid, this._class(a), this.appid);
      if (this._held(a)) {
        d.tradable = 0; d.marketable = 0;
        const dt = new Date(a.tradeHoldUntil);
        d.owner_descriptions = [{ type: 'html', value: `Можно будет обменять/продать после ${dt.toISOString().replace('T', ' ').slice(0, 16)} GMT`, color: 'ff4040', mock_hold_until: a.tradeHoldUntil }];
      }
      descs.set(key, d);
    }
    const more = list.length > page.length;
    return this._json(200, {
      assets, descriptions: [...descs.values()], total_inventory_count: total,
      ...(more ? { more_items: 1, last_assetid: page[page.length - 1].assetid } : {}),
      success: 1, rwgrsn: -2,
    });
  }

  inspect(assetid) {
    const a = this.assets.get(String(assetid));
    if (!a || a.paintwear === null) return this._err(404, 'Нет данных осмотра', 'NO_INSPECT');
    return this._json(200, { success: true, mock: true, assetid: a.assetid, paintwear: a.paintwear, note: 'MOCK: в реальном Steam float не входит в ответ инвентаря' });
  }

  // ---------- profile & placeholder images ----------
  profile(username) {
    const u = this.users.get(username);
    if (!u) return this._err(404, 'Профиль не найден', 'NO_PROFILE');
    const { mockPassword, wallet, ...pub } = u; // never expose the mock password or wallet
    return this._json(200, { success: true, ...pub, avatar: `/mock/img/avatar-${username}.svg`, itemCount: this._inv(username).length, mock: true });
  }
  image(key) {
    const esc = (t) => String(t).replace(/[&<>"]/g, '');
    let color = '7d8a99', sub = '';
    if (key.startsWith('avatar-')) {
      const u = this.users.get(key.slice(7));
      if (!u) return { status: 404, headers: { 'Content-Type': 'text/plain' }, body: 'no avatar' };
      color = u.avatarColor || '3d6c94';
      const initials = u.displayName.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
      return { status: 200, headers: { 'Content-Type': 'image/svg+xml' }, body: `<svg xmlns="http://www.w3.org/2000/svg" width="184" height="184" viewBox="0 0 184 184"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#${color}"/><stop offset="1" stop-color="#1b2433"/></linearGradient></defs><rect width="184" height="184" fill="url(#g)"/><text x="92" y="112" font-family="Segoe UI,Arial,sans-serif" font-size="64" font-weight="700" fill="#fff" text-anchor="middle">${esc(initials)}</text><text x="92" y="168" font-family="Arial" font-size="14" fill="#ffffffaa" text-anchor="middle">TEST</text></svg>` };
    }
    const c = this.classes[`${key}_0`];
    if (!c) return { status: 404, headers: { 'Content-Type': 'text/plain' }, body: 'no image' };
    color = SF.RARITY[c.rarity][2];
    const short = { Rifle: 'RIFLE', Pistol: 'PISTOL', SMG: 'SMG', 'Sniper Rifle': 'SNIPER', Knife: 'KNIFE', Gloves: 'GLOVES', Agent: 'AGENT', Sticker: 'STICKER', Container: 'CASE', Key: 'KEY', Graffiti: 'GRAFFITI', 'Music Kit': 'MUSIC', Collectible: 'MEDAL' }[c.type] || 'ITEM';
    sub = short;
    const shape = {
      KNIFE: '<path d="M30 92 L150 52 L158 60 L60 104 Z" fill="#ffffff22" stroke="#ffffff55"/>',
      GLOVES: '<rect x="64" y="36" width="56" height="70" rx="22" fill="#ffffff22" stroke="#ffffff55"/>',
      STICKER: '<circle cx="92" cy="70" r="40" fill="#ffffff22" stroke="#ffffff55"/>',
      CASE: '<rect x="44" y="40" width="96" height="60" rx="6" fill="#ffffff22" stroke="#ffffff55"/><rect x="84" y="62" width="16" height="10" fill="#ffffff55"/>',
      KEY: '<circle cx="62" cy="70" r="18" fill="none" stroke="#ffffff77" stroke-width="6"/><rect x="78" y="66" width="70" height="8" fill="#ffffff77"/>',
      MEDAL: '<circle cx="92" cy="78" r="30" fill="#ffffff22" stroke="#ffffff66"/><path d="M76 20 L92 48 L108 20" fill="none" stroke="#ffffff66" stroke-width="6"/>',
      AGENT: '<circle cx="92" cy="50" r="22" fill="#ffffff22"/><rect x="58" y="76" width="68" height="40" rx="18" fill="#ffffff22"/>',
    }[short] || '<rect x="24" y="62" width="136" height="16" rx="4" fill="#ffffff22" stroke="#ffffff55"/><rect x="56" y="78" width="16" height="26" fill="#ffffff22"/>';
    return { status: 200, headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' }, body:
      `<svg xmlns="http://www.w3.org/2000/svg" width="184" height="138" viewBox="0 0 184 138"><defs><radialGradient id="g" cx="50%" cy="40%" r="75%"><stop offset="0" stop-color="#${color}" stop-opacity=".55"/><stop offset="1" stop-color="#1b2433"/></radialGradient></defs><rect width="184" height="138" fill="url(#g)"/>${shape}<text x="92" y="14" font-family="Arial" font-size="9" fill="#ffffff77" text-anchor="middle">${sub} · MOCK</text></svg>` };
  }

  // ---------- action requests: player consent -> server decision ----------
  setPolicy(body) {
    const mode = body && body.mode;
    if (!POLICIES.includes(mode)) return this._err(400, 'Неизвестная политика', 'BAD_POLICY');
    this.policy = mode; return this._json(200, { success: true, policy: mode });
  }
  listRequests(headers) {
    const s = this._auth(headers); if (!s) return this._err(401, 'Требуется вход', 'AUTH');
    return this._json(200, { success: true, requests: [...this.actionRequests.values()].filter((r) => r.actor === s.username) });
  }
  _policyCheck(type, payload, actor) {
    if (this.policy === 'reject_all') return { code: 'POLICY_REJECT_ALL', reason: 'Сервер сейчас не принимает действия с предметами (политика «отклонять всё»)' };
    if (this.policy === 'limits') {
      if (type === 'sell' && Number(payload.price) > SELL_LIMIT) return { code: 'POLICY_PRICE_LIMIT', reason: 'Цена выше лимита сервера 1 000 000 ₸ — нужна ручная проверка' };
      if (type === 'delete') {
        const a = this.assets.get(String(payload.assetid));
        if (a && a.owner === actor && ['covert', 'classified'].includes(this._class(a).rarity)) return { code: 'POLICY_REVIEW_REQUIRED', reason: 'Удаление предметов качества «Тайное»/«Засекреченное» требует ручной проверки' };
      }
    }
    return null;
  }
  async submitRequest(headers, body) {
    const s = this._auth(headers); if (!s) return this._err(401, 'Требуется вход', 'AUTH');
    const { clientRequestId, type, payload, consent } = body || {};
    if (typeof clientRequestId !== 'string' || !/^CR-\d{4,}$/.test(clientRequestId)) return this._err(400, 'clientRequestId обязателен (CR-0001)', 'BAD_REQUEST_ID');
    if (!REQUEST_TYPES.includes(type)) return this._err(400, 'Неизвестный тип действия', 'BAD_TYPE');
    if (!payload || typeof payload !== 'object') return this._err(400, 'payload обязателен', 'BAD_PAYLOAD');
    if (!consent || consent.given !== true || typeof consent.at !== 'string') return this._err(400, 'Нет согласия игрока: заявка не рассматривается', 'CONSENT_REQUIRED');
    const key = `${s.username}|${clientRequestId}`;
    const prev = [...this.actionRequests.values()].find((r) => r.key === key);
    if (prev) return this._json(200, { success: true, ...publicRequest(prev), replayed: true }); // same command delivered twice -> same decision
    const id = `REQ-${String(this.nextRequest++).padStart(4, '0')}`;
    const rec = { key, requestId: id, clientRequestId, actor: s.username, type, payload, consentAt: consent.at, receivedAt: this.now().toISOString(), status: null, decision: null, result: null };
    const pol = this._policyCheck(type, payload, s.username);
    if (pol) { rec.status = 'rejected'; rec.decision = { by: 'server_policy', ...pol }; }
    else {
      const r = await this._execute(type, payload, headers);
      let j = null; try { j = JSON.parse(r.body); } catch {}
      if (r.status === 200 && j && j.success !== false) { rec.status = 'accepted'; rec.decision = { by: 'server', code: 'OK', reason: 'Действие выполнено сервером-симулятором' }; rec.result = j; }
      else { rec.status = 'rejected'; rec.decision = { by: 'server_validation', code: (j && j.code) || 'HTTP_' + r.status, reason: (j && j.error) || 'Отклонено' }; }
    }
    this.actionRequests.set(id, rec);
    this.changelog.push({ n: this.changelog.length + 1, at: this.now().toISOString(), action: 'request_' + rec.status, id, name: `${type} (${clientRequestId})`, reason: rec.decision.reason });
    return this._json(200, { success: true, ...publicRequest(rec) });
  }
  _execute(type, p, headers) {
    switch (type) {
      case 'sell': return this.sellItem(headers, { assetid: p.assetid, price: p.price });
      case 'trade': return this.newOffer(headers, { partner: p.partner, give: [p.assetid] });
      case 'ask': return this.newOffer(headers, { partner: p.partner, receive: [p.assetid] });
      case 'delete': return this.deleteItem(headers, { assetid: p.assetid, confirm: true });
      case 'confirm_listing': return this.confirm(headers, { type: 'listing', id: p.listingid });
      case 'confirm_offer': return this.confirm(headers, { type: 'offer', id: p.tradeofferid });
      case 'unlist': return this.removeListing(headers, { listingid: p.listingid });
      case 'cancel_offer': return this.cancelOffer(headers, { tradeofferid: p.tradeofferid });
    }
  }

  // ---------- simulated delete ----------
  deleteItem(headers, body) {
    const s = this._auth(headers); if (!s) return this._err(401, 'Требуется вход', 'AUTH');
    const a = this.assets.get(String(body && body.assetid));
    if (!a || a.owner !== s.username) return this._err(400, 'Предмет не найден в вашем инвентаре', 'NOT_OWNER');
    if (!body.confirm) return this._err(400, 'Удаление требует подтверждения (confirm: true)', 'NEEDS_CONFIRM');
    this._log('item_deleted', { assetid: a.assetid, name: this._class(a).name }, [s.username], () => { this.assets.delete(a.assetid); });
    return this._json(200, { success: true });
  }

  // ---------- market ----------
  sellItem(headers, body) {
    const s = this._auth(headers); if (!s) return this._err(401, 'Требуется вход', 'AUTH');
    const a = this.assets.get(String(body && body.assetid));
    if (!a || a.owner !== s.username) return this._err(400, 'Предмет не найден в вашем инвентаре', 'NOT_OWNER');
    const c = this._class(a);
    if (!c.marketable) return this._err(400, 'Этот предмет нельзя продать на торговой площадке', 'NOT_MARKETABLE');
    if (this._held(a)) return this._err(400, 'Предмет временно нельзя продать (ограничение на обмен)', 'TRADE_HOLD');
    let fees; try { fees = SF.netFromBuyerPrice(Number(body.price)); } catch { return this._err(400, 'Слишком низкая цена', 'BAD_PRICE'); }
    const listingid = `L${this.nextListing++}`;
    this._log('market_list', { assetid: a.assetid, listingid, price: Number(body.price), net: fees.net }, [s.username], () => {
      this.listings.set(listingid, { listingid, seller: s.username, asset: { ...a }, price: Number(body.price), ...fees, state: 'needs_confirmation' });
      this.assets.delete(a.assetid); // in Steam the item leaves the inventory while listed
    });
    return this._json(200, { success: true, listingid, requires_confirmation: 1, net: fees.net, fees: { steam: fees.steam, game: fees.game } });
  }
  removeListing(headers, body) {
    const s = this._auth(headers); if (!s) return this._err(401, 'Требуется вход', 'AUTH');
    const l = this.listings.get(body && body.listingid);
    if (!l || l.seller !== s.username) return this._err(404, 'Лот не найден', 'NO_LISTING');
    if (l.state === 'sold') return this._err(400, 'Лот уже продан', 'SOLD');
    const newId = this._newAssetId();
    this._log('market_remove', { listingid: l.listingid, oldAssetid: l.asset.assetid, newAssetid: newId }, [s.username], () => {
      this.assets.set(newId, { ...l.asset, assetid: newId }); // returned item gets a new assetid
      this.listings.delete(l.listingid);
    });
    return this._json(200, { success: true, assetid: newId });
  }
  myListings(headers) {
    const s = this._auth(headers); if (!s) return this._err(401, 'Требуется вход', 'AUTH');
    return this._json(200, { success: true, listings: [...this.listings.values()].filter((l) => l.seller === s.username).map((l) => ({ listingid: l.listingid, name: this._class(l.asset).name, price: l.price, net: l.net, state: l.state })) });
  }
  simulateBuy(body) {
    const l = this.listings.get(body && body.listingid);
    if (!l) return this._err(404, 'Лот не найден', 'NO_LISTING');
    if (l.state !== 'active') return this._err(400, 'Лот не активен (нужно подтверждение)', 'NOT_ACTIVE');
    this._log('market_sold', { listingid: l.listingid, net: l.net }, [l.seller], () => {
      this.users.get(l.seller).wallet += l.net; l.state = 'sold';
    });
    return this._json(200, { success: true });
  }

  // ---------- trade offers ----------
  newOffer(headers, body) {
    const s = this._auth(headers); if (!s) return this._err(401, 'Требуется вход', 'AUTH');
    const { partner, give = [], receive = [] } = body || {};
    const p = this.users.get(partner);
    if (!p || !String(partner).startsWith('test_')) return this._err(400, 'Неизвестный тестовый партнёр', 'BAD_PARTNER');
    if (partner === s.username) return this._err(400, 'Нельзя отправить обмен самому себе', 'SELF');
    if (!give.length && !receive.length) return this._err(400, 'Пустое предложение обмена', 'EMPTY');
    if (p.inventoryPrivate && receive.length) return this._err(403, 'Инвентарь партнёра закрыт', 'PRIVATE');
    for (const [ids, owner] of [[give, s.username], [receive, partner]]) {
      for (const id of ids) {
        const a = this.assets.get(String(id));
        if (!a || a.owner !== owner) return this._err(400, `Предмет ${id} не принадлежит ${owner}`, 'NOT_OWNER');
        const c = this._class(a);
        if (c.tradable === false) return this._err(400, `${c.name}: нельзя обменивать`, 'NOT_TRADABLE');
        if (this._held(a)) return this._err(400, `${c.name}: действует ограничение на обмен`, 'TRADE_HOLD');
      }
    }
    const id = String(this.nextOffer++);
    this.offers.set(id, { tradeofferid: id, from: s.username, to: partner, give: give.map(String), receive: receive.map(String), state: give.length ? OFFER.NeedsConfirmation : OFFER.Active });
    this.changelog.push({ n: this.changelog.length + 1, at: this.now().toISOString(), action: 'offer_created', tradeofferid: id, from: s.username, to: partner, give, receive });
    return this._json(200, { success: true, tradeofferid: id, needs_mobile_confirmation: !!give.length });
  }
  cancelOffer(headers, body) {
    const s = this._auth(headers); if (!s) return this._err(401, 'Требуется вход', 'AUTH');
    const o = this.offers.get(String(body && body.tradeofferid));
    if (!o || o.from !== s.username) return this._err(404, 'Предложение не найдено', 'NO_OFFER');
    if (![OFFER.Active, OFFER.NeedsConfirmation].includes(o.state)) return this._err(400, 'Предложение уже завершено', 'FINAL');
    o.state = OFFER.Canceled;
    this.changelog.push({ n: this.changelog.length + 1, at: this.now().toISOString(), action: 'offer_canceled', tradeofferid: o.tradeofferid });
    return this._json(200, { success: true });
  }
  myOffers(headers) {
    const s = this._auth(headers); if (!s) return this._err(401, 'Требуется вход', 'AUTH');
    return this._json(200, { success: true, offers: [...this.offers.values()].filter((o) => o.from === s.username || o.to === s.username).map((o) => ({ ...o, stateText: OFFER_RU[o.state] })) });
  }
  simulateRespond(body) {
    const o = this.offers.get(String(body && body.tradeofferid));
    if (!o) return this._err(404, 'Предложение не найдено', 'NO_OFFER');
    if (o.state !== OFFER.Active) return this._err(400, 'Предложение не активно (нужно подтверждение или уже завершено)', 'NOT_ACTIVE');
    if (body.accept === false) {
      o.state = OFFER.Declined;
      this.changelog.push({ n: this.changelog.length + 1, at: this.now().toISOString(), action: 'offer_declined', tradeofferid: o.tradeofferid });
      return this._json(200, { success: true, state: o.state });
    }
    // items could have changed since the offer was created
    for (const [ids, owner] of [[o.give, o.from], [o.receive, o.to]]) {
      for (const id of ids) { const a = this.assets.get(id); if (!a || a.owner !== owner) { o.state = OFFER.Canceled; return this._err(400, 'Предметы предложения больше недоступны, обмен отменён', 'ITEMS_GONE'); } }
    }
    const holdUntil = new Date(this.now().getTime() + HOLD_DAYS_AFTER_TRADE * 864e5).toISOString();
    const mapping = {};
    this._log('offer_accepted', { tradeofferid: o.tradeofferid, mapping }, [o.from, o.to], () => {
      for (const [ids, newOwner] of [[o.give, o.to], [o.receive, o.from]]) {
        for (const id of ids) {
          const a = this.assets.get(id); this.assets.delete(id);
          const nid = this._newAssetId(); mapping[id] = nid; // assets get new ids after a trade
          this.assets.set(nid, { ...a, assetid: nid, owner: newOwner, tradeHoldUntil: holdUntil, instanceid: '1' });
        }
      }
      o.state = OFFER.Accepted;
    });
    return this._json(200, { success: true, state: o.state, mapping });
  }

  // ---------- mobile confirmations ----------
  confirm(headers, body) {
    const s = this._auth(headers); if (!s) return this._err(401, 'Требуется вход', 'AUTH');
    const { type, id } = body || {};
    if (type === 'listing') {
      const l = this.listings.get(id);
      if (!l || l.seller !== s.username || l.state !== 'needs_confirmation') return this._err(404, 'Нечего подтверждать', 'NO_CONFIRMATION');
      l.state = 'active';
    } else if (type === 'offer') {
      const o = this.offers.get(String(id));
      if (!o || o.from !== s.username || o.state !== OFFER.NeedsConfirmation) return this._err(404, 'Нечего подтверждать', 'NO_CONFIRMATION');
      o.state = OFFER.Active;
    } else return this._err(400, 'Неизвестный тип подтверждения', 'BAD_TYPE');
    this.changelog.push({ n: this.changelog.length + 1, at: this.now().toISOString(), action: 'confirmed', type, id });
    return this._json(200, { success: true });
  }

  setScenario(body) {
    const mode = (body && body.mode) || null;
    if (!FAULTS.includes(mode)) return this._err(400, 'Неизвестный сценарий', 'BAD_SCENARIO');
    this.fault = mode; this.rateLimitLeft = mode === 'rate_limit' ? 2 : 0;
    return this._json(200, { success: true, scenario: mode });
  }
}

function publicRequest(r) { const { key, ...pub } = r; return pub; }

module.exports = { MockSteamApi, OFFER, OFFER_RU, FAULTS, POLICIES, REQUEST_TYPES };

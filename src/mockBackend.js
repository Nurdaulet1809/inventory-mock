// Local in-memory imitation of an inventory backend. No network, no Steam, no real credentials.
// All actions mutate only an in-memory copy and are recorded in a changelog (before/after).
(function () {
'use strict';

const _Inv = typeof require !== 'undefined' ? require('./inventory') : window;
const { validateItem, wearFromFloat, RARITY_LABEL } = _Inv;
const RARITY_ORDER = ['consumer', 'industrial', 'milspec', 'restricted', 'classified', 'covert'];
const clone = (x) => JSON.parse(JSON.stringify(x));

class MockLoadError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

class MockBackend {
  /**
   * @param {object} itemsDoc  contents of mock_items.json
   * @param {object} usersDoc  contents of mock_users.json
   * @param {object} opts      { failMode: null|'not_found'|'bad_json'|'bad_schema'|'timeout'|'server_error' }
   */
  constructor(itemsDoc, usersDoc, opts = {}) {
    this._initial = JSON.stringify({ itemsDoc, usersDoc });
    this.failMode = opts.failMode || null;
    this.reset();
  }

  reset() {
    const { itemsDoc, usersDoc } = JSON.parse(this._initial);
    this.items = new Map(itemsDoc.items.map((i) => [i.id, i]));
    this.capacity = itemsDoc.capacity;
    this.users = new Map(usersDoc.users.map((u) => [u.username, u]));
    this.session = null;
    this.changelog = [];
  }

  // ---------- auth (mock only) ----------
  login(username, password) {
    if (typeof username !== 'string' || !username.startsWith('test_')) {
      throw new Error('only mock test_* accounts are allowed');
    }
    const u = this.users.get(username);
    if (!u || u.mockPassword !== password) throw new Error('invalid mock credentials');
    // Fake, non-secret, never persisted (kept in memory only)
    this.session = { username, token: `mock-session-${username}` };
    return { username };
  }
  logout() { this.session = null; }
  _me() {
    if (!this.session) throw new Error('not logged in');
    return this.users.get(this.session.username);
  }

  // ---------- loading ----------
  async loadInventory({ timeoutMs = 50 } = {}) {
    const me = this._me();
    switch (this.failMode) {
      case 'not_found': throw new MockLoadError('NOT_FOUND', 'Файл моков не найден');
      case 'bad_json': JSON.parse('{oops'); break; // throws SyntaxError
      case 'server_error': throw new MockLoadError('SERVER_ERROR', 'Мок-сервер вернул 500');
      case 'timeout':
        await new Promise((_, rej) => setTimeout(() => rej(new MockLoadError('TIMEOUT', 'Превышено время ожидания')), timeoutMs));
        break;
      case 'bad_schema': {
        const broken = { id: 'broken', name: 'X', weapon: 'X', skin: 'X', rarity: 'legendary', float: 0.1 };
        validateItem(broken); // throws
        break;
      }
      default: break;
    }
    return me.inventory.map((id) => clone(this.items.get(id)));
  }

  // ---------- view helpers ----------
  static filter(list, { rarity, weapon, statTrak, tradableOnly, query } = {}, now = new Date()) {
    return list.filter((i) =>
      (!rarity || i.rarity === rarity) &&
      (!weapon || i.weapon === weapon) &&
      (statTrak === undefined || i.statTrak === statTrak) &&
      (!tradableOnly || !i.tradeLockedUntil || new Date(i.tradeLockedUntil) <= now) &&
      (!query || i.name.toLowerCase().includes(query.trim().toLowerCase())));
  }
  static sort(list, by = 'rarity', dir = 'desc') {
    const key = {
      rarity: (i) => RARITY_ORDER.indexOf(i.rarity),
      price: (i) => i.mockPrice,
      float: (i) => i.float,
      name: (i) => i.name,
    }[by];
    if (!key) throw new Error(`unknown sort: ${by}`);
    const s = dir === 'desc' ? -1 : 1;
    return [...list].sort((a, b) => {
      const ka = key(a), kb = key(b);
      return (ka < kb ? -1 : ka > kb ? 1 : 0) * s || a.id.localeCompare(b.id);
    });
  }
  itemCard(id) {
    const me = this._me();
    if (!me.inventory.includes(id)) throw new Error(`item not in inventory: ${id}`);
    const i = this.items.get(id);
    const locked = !!i.tradeLockedUntil && new Date(i.tradeLockedUntil) > new Date();
    return {
      id: i.id,
      title: (i.statTrak ? 'StatTrak™ ' : '') + i.name,
      rarity: RARITY_LABEL[i.rarity],
      wear: wearFromFloat(i.float),
      float: i.float,
      mockPrice: i.mockPrice,
      tradable: !locked,
      actions: { sell: !locked, trade: !locked, delete: true },
    };
  }

  // ---------- simulated mutations ----------
  _snapshotFor(usernames) {
    return Object.fromEntries(usernames.map((n) => {
      const u = this.users.get(n);
      return [n, { wallet: u.wallet, inventory: [...u.inventory] }];
    }));
  }
  _record(action, details, usernames, fn) {
    const before = this._snapshotFor(usernames);
    fn();
    const after = this._snapshotFor(usernames);
    const entry = { n: this.changelog.length + 1, action, ...details, before, after };
    this.changelog.push(entry);
    return entry;
  }
  _ownedTradable(id) {
    const me = this._me();
    if (!me.inventory.includes(id)) throw new Error(`item not in inventory: ${id}`);
    if (!this.itemCard(id).tradable) throw new Error(`trade lock: ${id}`);
    return me;
  }
  sell(id) {
    const me = this._ownedTradable(id);
    const price = this.items.get(id).mockPrice;
    return this._record('sell', { itemId: id, mockPrice: price }, [me.username], () => {
      me.inventory = me.inventory.filter((x) => x !== id);
      me.wallet += price;
    });
  }
  trade(id, toUser) {
    const me = this._ownedTradable(id);
    const to = this.users.get(toUser);
    if (!to || !toUser.startsWith('test_')) throw new Error(`unknown mock user: ${toUser}`);
    if (to === me) throw new Error('cannot trade with yourself');
    if (to.inventory.length >= this.capacity) throw new Error('partner inventory full');
    return this._record('trade', { itemId: id, to: toUser }, [me.username, toUser], () => {
      me.inventory = me.inventory.filter((x) => x !== id);
      to.inventory.push(id);
    });
  }
  delete(id) {
    const me = this._me();
    if (!me.inventory.includes(id)) throw new Error(`item not in inventory: ${id}`);
    return this._record('delete', { itemId: id }, [me.username], () => {
      me.inventory = me.inventory.filter((x) => x !== id);
    });
  }
  // Undo the last simulated action
  undo() {
    const e = this.changelog.pop();
    if (!e) throw new Error('nothing to undo');
    for (const [name, st] of Object.entries(e.before)) {
      const u = this.users.get(name);
      u.wallet = st.wallet; u.inventory = [...st.inventory];
    }
    return e;
  }
}

if (typeof module !== 'undefined') module.exports = { MockBackend, MockLoadError };
if (typeof window !== 'undefined') Object.assign(window, { MockBackend, MockLoadError });
})();

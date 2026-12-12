// Client for the local mock inventory stand. Talks only to the same-origin /mock API.
(function () {
  'use strict';
  const SF = window.SteamFormat;
  const { MockInventoryProvider, STATUS_RU: REQ_STATUS_RU } = window.InventoryProviders;
  // Fake test accounts (mirrors data/steam_mock_db.json). Not real credentials.
  const TEST_ACCOUNTS = { test_user: 'test-only-123', test_partner: 'test-only-456', test_empty: 'test-only-789', test_private: 'test-only-000' };
  const API_BATCH = 10, PAGE_SIZE = 25, TIMEOUT_MS = 5000, MAX_RETRIES = 3;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (v) => (v / 100).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ₸';
  const nameCollator = new Intl.Collator('en', { sensitivity: 'base', numeric: true }); // Latin first, same order in every browser
  const STATUS_RU = { online: 'В сети', 'in-game': 'В игре', offline: 'Не в сети' };

  let me = null, items = [], selected = null, page = 0, load = {}, loadSeq = 0;
  // All inventory reads, the session and every player action go through the provider.
  // MockInventoryProvider talks only to /mock/* on this local origin; SteamInventoryProvider is disabled and not loaded.
  const provider = new MockInventoryProvider({ fetchImpl: (...a) => window.fetch(...a) });

  // ---------- http ----------
  // Test harness ("пульт стенда"): switches API modes and server policy, resets data and plays the OTHER side of a deal.
  // It is NOT part of the InventoryProvider contract and needs no player session.
  async function harness(method, path, body) {
    if (!/^\/mock\/(scenario|policy|reset|simulate\/)/.test(path)) throw new Error('harness: only stand controls');
    const r = await fetch(path, { method, credentials: 'omit', headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    let j = null; try { j = await r.json(); } catch { /* not json */ }
    if (!r.ok || (j && j.success === false)) throw Object.assign(new Error((j && j.error) || `HTTP ${r.status}`), { code: j && j.code, status: r.status });
    return j;
  }
  function toast(msg, bad) { const t = $('toast'); t.textContent = msg; t.className = 'toast' + (bad ? ' bad' : ''); t.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), 3500); }

  // ---------- confirm dialog (no native dialogs) ----------
  function confirmDialog(title, html, okText = 'Подтвердить') {
    return new Promise((resolve) => {
      $('mTitle').textContent = title; $('mBody').innerHTML = html; $('mOk').textContent = okText; $('mOk').disabled = false; $('modal').hidden = false; $('mOk').focus();
      if ($('mPrice')) $('mPrice').dispatchEvent(new Event('input', { bubbles: true }));
      if ($('mPartner')) confirmDialog.lastPartner = $('mPartner').value;
      const done = (v) => { $('modal').hidden = true; $('mOk').onclick = $('mCancel').onclick = null; document.removeEventListener('keydown', onKey); resolve(v); };
      const onKey = (e) => { if (e.key === 'Escape') done(false); };
      $('mOk').onclick = () => done(true); $('mCancel').onclick = () => done(false);
      document.addEventListener('keydown', onKey);
    });
  }

  // ---------- startup / login ----------
  async function start() {
    if (location.protocol === 'file:') { $('fileWarn').hidden = false; return; }
    $('login').hidden = false;
    const cards = [];
    for (const u of Object.keys(TEST_ACCOUNTS)) {
      try { const p = await provider.getProfile(u); cards.push(`<div class="acc" data-user="${u}"><img src="${esc(p.avatar)}" alt=""><div><b>${esc(p.displayName)}</b><div class="muted">${u} · предметов: ${p.itemCount}${p.inventoryPrivate ? ' · закрытый' : ''}</div></div></div>`); }
      catch { cards.push(`<div class="acc" data-user="${u}"><div><b>${u}</b></div></div>`); }
    }
    $('accounts').innerHTML = cards.join('');
  }
  $('accounts').onclick = async (e) => {
    const a = e.target.closest('.acc'); if (!a) return;
    $('loginErr').hidden = true;
    try {
      const u = a.dataset.user;
      await provider.signInTestAccount(u, TEST_ACCOUNTS[u]);
      me = await provider.getSession();
      $('viewOf').innerHTML = Object.keys(TEST_ACCOUNTS).map((n) => `<option value="${n}" ${n === me.username ? 'selected' : ''}>${n === me.username ? 'мой' : n}</option>`).join('');
      $('scenario').value = (await harness('GET', '/mock/scenario')).scenario || '';
      $('policy').value = (await harness('GET', '/mock/policy')).policy;
      $('providerInfo').textContent = `Провайдер: ${provider.info().name} (${provider.info().network}) · SteamInventoryProvider: отключён`;
      $('login').hidden = true; $('app').hidden = false; $('apibar').hidden = false;
      await reloadAll();
    } catch (err) { $('loginErr').innerHTML = `<b>Не удалось войти</b>${esc(err.message)}`; $('loginErr').hidden = false; }
  };
  $('logout').onclick = async () => { try { await provider.signOut(); } catch {} me = null; items = []; selected = null; $('app').hidden = true; $('apibar').hidden = true; $('login').hidden = false; };
  $('resetAll').onclick = async () => {
    if (!(await confirmDialog('Сбросить моковые данные?', '<p>Все лоты, обмены, удаления и журнал будут сброшены к исходной фикстуре <code>data/steam_mock_db.json</code>. Режим ответа API вернётся к «Успешная загрузка».</p>', 'Сбросить'))) return;
    const u = me.username; await harness('POST', '/mock/reset');
    await provider.signInTestAccount(u, TEST_ACCOUNTS[u]);
    $('scenario').value = ''; $('policy').value = 'approve'; $('viewOf').value = u; selected = null; provider.requests.clear(); renderRequests(); $('decision').hidden = true; await reloadAll(); toast('Моковые данные сброшены');
  };
  $('policy').oninput = async () => { await harness('POST', '/mock/policy', { mode: $('policy').value }); toast('Политика сервера: ' + $('policy').selectedOptions[0].textContent); };
  $('scenario').oninput = async () => { await harness('POST', '/mock/scenario', { mode: $('scenario').value || null }); selected = null; await loadInventory(); };
  $('viewOf').oninput = () => { selected = null; reloadAll(); };

  async function reloadAll() { await Promise.all([loadProfile(), loadInventory()]); }

  async function loadProfile() {
    const p = await provider.getProfile($('viewOf').value);
    $('pAvatar').src = p.avatar; $('pAvatar').className = 'avatar ' + p.status;
    $('pName').textContent = p.displayName;
    $('pMeta').textContent = `${p.username} · ${STATUS_RU[p.status] || p.status} · ${p.country} · в сообществе с ${new Date(p.memberSince).toLocaleDateString('ru-RU')}`;
    $('pSummary').textContent = p.summary; $('pLevel').textContent = p.level;
  }

  // ---------- inventory loading (API batches, 429 retry, timeout) ----------
  async function fetchBatch(owner, start, seq) {
    for (let attempt = 1; ; attempt++) {
      const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
      let r;
      try { r = await provider.getInventoryPage(owner, { start, count: API_BATCH, signal: ctrl.signal }); }
      catch (e) { throw Object.assign(new Error(e.name === 'AbortError' ? `Сервер не ответил за ${TIMEOUT_MS / 1000} с` : 'Сервер недоступен'), { code: e.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK' }); }
      finally { clearTimeout(t); }
      if (r.status === 429 && attempt <= MAX_RETRIES) {
        const wait = Number(r.headers.get('Retry-After') || 1) * 1000; load.retries++;
        if (seq === loadSeq) $('status').textContent = `Слишком много запросов (429). Повтор ${attempt}/${MAX_RETRIES} через ${wait / 1000} с…`;
        await new Promise((res) => setTimeout(res, wait)); continue;
      }
      if (r.status === 429) throw Object.assign(new Error('Слишком много запросов, попытки исчерпаны'), { code: 'RATE_LIMIT' });
      if (r.status === 403) return null;
      if (!r.ok) throw Object.assign(new Error(`Ошибка сервера ${r.status}`), { code: 'HTTP_' + r.status });
      try { return await r.json(); } catch { throw Object.assign(new Error('Ответ сервера не в формате JSON'), { code: 'BAD_RESPONSE' }); }
    }
  }

  async function loadInventory() {
    const seq = ++loadSeq, owner = $('viewOf').value;
    load = { state: 'loading', batches: 0, retries: 0, total: 0, error: null, missing: [] };
    items = []; page = 0; renderGrid();
    const t0 = performance.now();
    try {
      let start = null; const got = [];
      do {
        if (seq === loadSeq) $('status').textContent = `Загрузка… получено ${got.length}`;
        const p = SF.parseInventory(await fetchBatch(owner, start, seq));
        load.batches++; got.push(...p.items); load.missing.push(...p.missing); load.total = p.total;
        start = p.more ? p.last : null;
      } while (start);
      if (seq !== loadSeq) return; // a newer load started
      items = got; load.state = items.length ? 'ok' : 'empty';
    } catch (e) {
      if (seq !== loadSeq) return;
      load.state = 'error'; load.error = e;
    }
    load.ms = Math.round(performance.now() - t0);
    $('fType').innerHTML = '<option value="">Все типы</option>' + [...new Set(items.map((i) => i.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ru')).map((c) => `<option>${esc(c)}</option>`).join('');
    $('gameCount').textContent = load.state === 'error' ? '' : `(${items.length})`;
    renderGrid(); renderDetails();
    if (provider.signedIn) await refreshSide();
  }

  // ---------- filtering / sorting ----------
  function visible() {
    const q = $('q').value.trim().toLowerCase(), RO = SF.RARITY_ORDER;
    let list = items.filter((i) =>
      (!q || i.name.toLowerCase().includes(q) || (i.marketHashName || '').toLowerCase().includes(q)) &&
      (!$('fType').value || i.category === $('fType').value) &&
      (!$('fRarity').value || i.rarityKey === $('fRarity').value) &&
      (!$('fExt').value || i.exterior === $('fExt').value) &&
      (!$('fTrad').checked || i.tradable) && (!$('fMkt').checked || i.marketable));
    const byName = (a, b) => nameCollator.compare(a.sortName, b.sortName) || nameCollator.compare(a.name, b.name) || a.assetid.localeCompare(b.assetid);
    switch ($('sortBy').value) {
      case 'old': list = [...list].reverse(); break;
      case 'rarity': list = [...list].sort((a, b) => RO.indexOf(b.rarityKey) - RO.indexOf(a.rarityKey) || byName(a, b)); break;
      case 'name': list = [...list].sort(byName); break;
      case 'type': list = [...list].sort((a, b) => (a.category || '').localeCompare(b.category || '', 'ru') || byName(a, b)); break;
    }
    return list;
  }

  // ---------- rendering ----------
  function renderGrid() {
    const g = $('grid');
    $('warn').hidden = !(load.missing && load.missing.length);
    if (load.missing && load.missing.length) $('warn').textContent = `Не показано предметов: ${load.missing.length} — в ответе API нет описания (assetid: ${load.missing.join(', ')})`;
    if (load.state === 'loading') {
      g.innerHTML = Array.from({ length: PAGE_SIZE }, () => '<div class="tile sk"></div>').join('');
      setPager(0, 0); return;
    }
    if (load.state === 'error') {
      const e = load.error;
      g.innerHTML = `<div class="state err" id="errState"><b>${e.code === 'PRIVATE' ? 'Инвентарь закрыт' : 'Не удалось загрузить инвентарь'}</b>${esc(e.message)} <span class="muted">[${esc(e.code || e.name)}]</span><br><br><button id="retry">Повторить</button></div>`;
      $('retry').onclick = () => loadInventory(); setPager(0, 0);
      $('status').textContent = `Ошибка за ${load.ms} мс`; return;
    }
    if (load.state === 'empty') {
      g.innerHTML = '<div class="state" id="emptyState"><b>В этом инвентаре нет предметов</b>Попробуйте другой профиль или режим ответа API.</div>';
      setPager(0, 0); $('status').textContent = `Загружено за ${load.ms} мс`; return;
    }
    const list = visible();
    const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
    page = Math.min(page, pages - 1);
    if (!list.length) { g.innerHTML = '<div class="state" id="emptyState"><b>Ничего не найдено</b>Измените поиск или фильтры.</div>'; setPager(0, 0); return; }
    g.innerHTML = list.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((i) => `
      <div class="tile ${i.assetid === selected ? 'sel' : ''}" data-id="${esc(i.assetid)}" title="${esc(i.name)}">
        <img src="${esc(i.icon)}" alt="" loading="lazy">
        ${i.quality && i.quality !== 'Обычный' ? `<span class="st" style="color:#${esc((i.nameColor || 'fff'))}">${esc(i.quality === 'StatTrak™' ? 'ST™' : i.quality === 'Сувенир' ? 'СУВ' : i.quality)}</span>` : ''}
        ${!i.tradable ? '<span class="flag" title="Нельзя обменять">🔒</span>' : ''}
        <span class="nm">${esc(i.name)}</span>
        <span class="bar" style="background:#${esc(i.rarityColor)}"></span>
      </div>`).join('');
    setPager(page + 1, pages, list.length);
    $('status').textContent = `Загружено ${items.length} из ${load.total} · запросов к API: ${load.batches}` + (load.retries ? ` · повторов после 429: ${load.retries}` : '') + ` · ${load.ms} мс`;
  }
  function setPager(cur, total, count) {
    $('pageNum').textContent = total ? `${cur} из ${total}` : '';
    $('pageInfo').textContent = count !== undefined ? `Показано ${Math.min(count, PAGE_SIZE * cur) - PAGE_SIZE * (cur - 1)} из ${count}` : '';
    $('prev').disabled = !total || cur <= 1; $('next').disabled = !total || cur >= total;
  }
  $('prev').onclick = () => { page--; renderGrid(); };
  $('next').onclick = () => { page++; renderGrid(); };
  for (const id of ['q', 'fType', 'fRarity', 'fExt', 'fTrad', 'fMkt', 'sortBy']) $(id).oninput = () => { page = 0; renderGrid(); };
  for (const k of SF.RARITY_ORDER.slice().reverse()) $('fRarity').insertAdjacentHTML('beforeend', `<option value="${k}">${SF.RARITY[k][1]}</option>`);
  for (const e of SF.EXTERIOR) $('fExt').insertAdjacentHTML('beforeend', `<option>${e}</option>`);
  $('grid').onclick = (e) => { const t = e.target.closest('.tile[data-id]'); if (t) { selected = t.dataset.id; renderGrid(); renderDetails(); } };

  function renderDetails() {
    const i = items.find((x) => x.assetid === selected);
    if (!i) { selected = null; $('details').innerHTML = '<div class="state">Выберите предмет, чтобы увидеть подробности</div>'; return; }
    const mine = $('viewOf').value === me.username;
    $('details').innerHTML = `
      <img src="${esc(i.icon)}" alt="">
      <div class="dname" id="dName" style="color:#${esc(i.nameColor)}">${esc(i.name)}</div>
      <div class="dtype" style="color:#${esc(i.rarityColor)}">${esc(i.type)}</div>
      ${i.exterior ? `<div class="dline">Износ: <b>${esc(i.exterior)}</b></div>` : ''}
      <div class="dline">Тип: <b>${esc(i.category || '—')}</b>${i.weapon ? ` · Оружие: <b>${esc(i.weapon)}</b>` : ''}</div>
      <div class="dline">Можно обменять: <b>${i.tradable ? 'да' : 'нет'}</b> · Можно продать: <b>${i.marketable ? 'да' : 'нет'}</b></div>
      ${i.holdText ? `<div class="hold">${esc(i.holdText)}</div>` : ''}
      <div class="dline" id="floatLine"></div>
      <div class="tags">market_hash_name: ${esc(i.marketHashName)}<br>assetid: ${esc(i.assetid)} · classid: ${esc(i.classid)}</div>
      <div class="actions">
        ${i.inspect ? '<button class="ghost" id="aInspect">Осмотреть</button>' : ''}
        ${mine ? `<button class="green" id="aSell" ${i.marketable ? '' : 'disabled'}>Продать</button>
                  <button id="aTrade" ${i.tradable ? '' : 'disabled'}>Обменять</button>
                  <button class="danger" id="aDelete">Удалить</button>`
               : `<button id="aAsk" ${i.tradable && $('viewOf').value !== 'test_private' ? '' : 'disabled'}>Запросить обмен</button>`}
      </div>`;
    if ($('aInspect')) $('aInspect').onclick = async () => { try { const j = await provider.inspectItem(i.assetid); $('floatLine').innerHTML = `Float (мок): <b>${j.paintwear}</b>`; } catch (e) { toast(e.message, true); } };
    if ($('aSell')) $('aSell').onclick = () => sellFlow(i);
    if ($('aTrade')) $('aTrade').onclick = () => tradeFlow(i);
    if ($('aDelete')) $('aDelete').onclick = () => deleteFlow(i);
    if ($('aAsk')) $('aAsk').onclick = () => askFlow(i);
  }

  // ---------- player actions: consent -> local command -> server decision ----------
  const consentNote = (req) => `<div class="consent"><b>Это согласие, а не гарантия.</b> Нажимая «Подтвердить», вы соглашаетесь на действие.
    Будет отправлена заявка <code>${esc(req.clientRequestId)}</code> на локальный сервер-симулятор. Окончательное решение принимает сервер:
    заявка может быть <b>отклонена</b> (ограничения предмета, политика сервера, предмет изменился). В Steam ничего не отправляется.</div>`;

  /**
   * Generic flow: create a draft request -> dialog -> cancel (nothing sent) or consent -> provider submits -> show decision.
   * finalize(req) can read dialog inputs and complete the payload before submission.
   */
  async function runAction(type, payload, summary, title, html, okText, finalize) {
    const req = provider.createActionRequest(type, payload, summary); renderRequests();
    const ok = await confirmDialog(title, html + consentNote(req), okText);
    if (!ok) { provider.cancelActionRequest(req); renderRequests(); toast(`Заявка ${req.clientRequestId} отменена — ничего не отправлено`); return req; }
    if (finalize) finalize(req);
    await provider.confirmActionRequest(req, `${title}: ${summary}`);
    renderRequests(); renderDecision(req);
    const verdict = req.status === 'accepted' ? `принята сервером (${req.serverRequestId})` : req.status === 'rejected' ? `отклонена сервером: ${req.decision.reason}` : `не доставлена: ${req.decision.reason}`;
    toast(`Заявка ${req.clientRequestId} ${verdict}`, req.status !== 'accepted');
    return req;
  }

  async function sellFlow(i) {
    const req = await runAction('sell', { assetid: i.assetid }, `Продать ${i.name}`, 'Выставить на торговую площадку (симуляция)', `
      <p><b style="color:#${esc(i.nameColor)}">${esc(i.name)}</b></p>
      <label>Цена для покупателя, ₸ <input type="number" id="mPrice" min="0.03" step="0.01" value="100.00"></label>
      <p class="muted" id="mFee"></p>
      <p class="muted">Если сервер примет заявку, предмет сразу уйдёт из инвентаря, а лот потребует мобильного подтверждения (симуляция).</p>`, 'Подтвердить',
      (r) => { r.payload.price = Math.round(Number(confirmDialog.lastPrice) * 100); r.summary = `Продать ${i.name} за ${money(r.payload.price)}`; });
    if (req.status === 'accepted') { selected = null; await loadInventory(); } else await refreshSide();
  }
  async function tradeFlow(i) {
    const partners = Object.keys(TEST_ACCOUNTS).filter((n) => n !== me.username);
    const req = await runAction('trade', { assetid: i.assetid }, `Обменять ${i.name}`, 'Предложить обмен (симуляция)', `
      <p>Отдать <b style="color:#${esc(i.nameColor)}">${esc(i.name)}</b></p>
      <label>Партнёр: <select id="mPartner">${partners.map((n) => `<option>${n}</option>`).join('')}</select></label>
      <p class="muted">Если сервер примет заявку, предложение потребует мобильного подтверждения (симуляция).</p>`, 'Подтвердить',
      (r) => { r.payload.partner = confirmDialog.lastPartner; r.summary = `Отдать ${i.name} → ${r.payload.partner}`; });
    await (req.status === 'accepted' ? loadInventory() : refreshSide());
  }
  async function deleteFlow(i) {
    const req = await runAction('delete', { assetid: i.assetid }, `Удалить ${i.name}`, 'Удалить предмет (симуляция)?',
      `<p><b style="color:#${esc(i.nameColor)}">${esc(i.name)}</b> будет удалён из мокового инвентаря, если сервер примет заявку. Откат — «Сбросить моковые данные».</p>`, 'Подтвердить');
    if (req.status === 'accepted') { selected = null; await loadInventory(); } else await refreshSide();
  }
  async function askFlow(i) {
    const owner = $('viewOf').value;
    const req = await runAction('ask', { assetid: i.assetid, partner: owner }, `Запросить ${i.name} у ${owner}`, 'Запросить обмен (симуляция)',
      `<p>Попросить у <b>${esc(owner)}</b> предмет <b style="color:#${esc(i.nameColor)}">${esc(i.name)}</b>, ничего не отдавая.</p>`, 'Подтвердить');
    await refreshSide(); if (req.status !== 'accepted') return;
  }

  // Persistent "consent vs decision" panel: makes it explicit that the player's consent did not decide the outcome.
  function renderDecision(req) {
    const t = (iso) => new Date(iso).toLocaleTimeString('ru-RU');
    const ok = req.status === 'accepted';
    const by = { server: 'сервер-симулятор', server_policy: 'политика сервера-симулятора', server_validation: 'проверка сервера-симулятора', transport: 'доставка' }[req.decision && req.decision.by] || 'сервер-симулятор';
    const decided = req.history.find((h) => ['accepted', 'rejected', 'failed'].includes(h.status));
    $('decision').innerHTML = `
      <button class="close" id="decisionClose" title="Скрыть">×</button>
      <div class="col player"><h4>Ваше согласие</h4><b>Дано</b> в ${t(req.consent.at)} · заявка <code>${esc(req.clientRequestId)}</code><br><span class="muted">${esc(req.summary)}</span></div>
      <div class="arrow">→</div>
      <div class="col server ${ok ? 'ok' : 'bad'}"><h4>Решение сервера (${esc(by)})</h4>
        <b class="${ok ? 'ok' : 'bad'}" id="decisionVerdict">${ok ? 'Принято' : req.status === 'failed' ? 'Не доставлено' : 'Отклонено'}</b>${req.serverRequestId ? ` · <code>${esc(req.serverRequestId)}</code>` : ''}${decided ? ` в ${t(decided.at)}` : ''}
        <br><span class="muted">${esc(req.decision ? req.decision.reason : '')}${req.decision && req.decision.code && req.decision.code !== 'OK' ? ` [${esc(req.decision.code)}]` : ''}</span></div>
      <div class="foot">Согласие игрока не гарантирует принятия команды: решение всегда за сервером. Это результат <b>локальной симуляции</b> (${esc(provider.info().name)}); запрос в Steam не отправлялся.</div>`;
    $('decision').hidden = false;
    $('decisionClose').onclick = () => { $('decision').hidden = true; };
  }

  function renderRequests() {
    const L = provider.listActionRequests();
    $('requests').innerHTML = L.length ? L.map((r) => `
      <div class="line req" data-req="${esc(r.clientRequestId)}"><span><b>${esc(r.clientRequestId)}</b>${r.serverRequestId ? ` → ${esc(r.serverRequestId)}` : ''} · ${esc(r.summary)}
        <br><span class="muted">${r.history.map((h) => REQ_STATUS_RU[h.status]).join(' → ')}</span>
        ${r.decision ? `<br><span class="${r.status === 'accepted' ? 'ok' : 'bad'}">Решение (${esc({ server: 'сервер', server_policy: 'политика сервера', server_validation: 'проверка сервера', transport: 'доставка' }[r.decision.by] || r.decision.by)}): ${esc(r.decision.reason)}${r.decision.code && r.decision.code !== 'OK' ? ` [${esc(r.decision.code)}]` : ''}</span>` : ''}</span>
        <span class="pill st-${esc(r.status)}">${esc(REQ_STATUS_RU[r.status])}</span></div>`).join('') : '<span class="muted">Нет заявок. Подтверждение действия создаёт заявку здесь.</span>';
  }

  // capture dialog inputs live (dialog content is replaced on each open)
  document.addEventListener('input', (e) => {
    if (e.target.id === 'mPrice') {
      confirmDialog.lastPrice = e.target.value;
      try { const f = SF.netFromBuyerPrice(Math.round(Number(e.target.value) * 100)); $('mFee').textContent = `Вы получите ${money(f.net)} · комиссия Steam ${money(f.steam)} · комиссия игры ${money(f.game)}`; $('mOk').disabled = false; }
      catch { $('mFee').textContent = 'Слишком низкая цена'; $('mOk').disabled = true; }
    }
    if (e.target.id === 'mPartner') confirmDialog.lastPartner = e.target.value;
  });
  // ---------- side panels ----------
  async function refreshSide() {
    me = await provider.getSession(); $('who').textContent = me.username; $('wallet').textContent = money(me.wallet);
    const ST = { needs_confirmation: 'ждёт подтверждения', active: 'выставлен', sold: 'продан' };
    const L = await provider.listMarketListings();
    $('listings').innerHTML = L.length ? L.map((l) => `
      <div class="line" data-listing="${esc(l.listingid)}"><span>${esc(l.listingid)} · ${esc(l.name)}<br><span class="muted">${money(l.price)} → вам ${money(l.net)}</span></span>
        <span style="text-align:right"><span class="pill">${ST[l.state]}</span><br>
        ${l.state === 'needs_confirmation' ? '<button data-act="confirmListing">Подтвердить</button>' : ''}
        ${l.state === 'active' ? '<button class="sim" data-act="buy">Имитировать покупку</button>' : ''}
        ${l.state !== 'sold' ? '<button class="danger" data-act="unlist">Снять</button>' : ''}</span></div>`).join('') : '<span class="muted">Нет лотов</span>';
    const O = await provider.listTradeOffers();
    $('offers').innerHTML = O.length ? O.map((o) => `
      <div class="line" data-offer="${esc(o.tradeofferid)}"><span>#${esc(o.tradeofferid)} ${esc(o.from)} → ${esc(o.to)}<br><span class="muted">отдаёт: ${esc(o.give.join(', ') || '—')}<br>получает: ${esc(o.receive.join(', ') || '—')}</span></span>
        <span style="text-align:right"><span class="pill">${esc(o.stateText)}</span><br>
        ${o.state === 9 && o.from === me.username ? '<button data-act="confirmOffer">Подтвердить</button>' : ''}
        ${o.state === 2 ? '<button class="sim" data-act="accept">Партнёр принимает</button> <button class="sim" data-act="decline">Партнёр отклоняет</button>' : ''}
        ${[2, 9].includes(o.state) && o.from === me.username ? '<button class="danger" data-act="cancel">Отменить</button>' : ''}</span></div>`).join('') : '<span class="muted">Нет предложений</span>';
    const C = await provider.getJournal();
    $('log').innerHTML = C.length ? C.slice().reverse().map((e) => `<div><b>#${e.n} ${esc(e.action)}</b> ${esc(e.name || e.assetid || e.listingid || e.tradeofferid || e.id || '')}
      ${e.before ? Object.keys(e.before).map((u) => `<pre>${esc(u)}: кошелёк ${money(e.before[u].wallet)} → ${money(e.after[u].wallet)}; предметов ${e.before[u].inventory.length} → ${e.after[u].inventory.length}${diff(e.before[u].inventory, e.after[u].inventory)}</pre>`).join('') : ''}
      ${e.mapping && Object.keys(e.mapping).length ? `<pre>новые assetid: ${esc(Object.entries(e.mapping).map(([a, b]) => a + ' → ' + b).join(', '))}</pre>` : ''}</div>`).join('') : 'Пусто';
  }
  function diff(a, b) {
    const minus = a.filter((x) => !b.includes(x)), plus = b.filter((x) => !a.includes(x));
    return (minus.length ? `\n  − ${minus.join(', ')}` : '') + (plus.length ? `\n  + ${plus.join(', ')}` : '');
  }
  document.addEventListener('click', async (ev) => {
    const b = ev.target.closest('button[data-act]'); if (!b) return;
    const L = b.closest('[data-listing]'), O = b.closest('[data-offer]');
    const act = b.dataset.act;
    // Player-owned actions become action requests (consent -> server decision)
    const playerActs = {
      confirmListing: ['confirm_listing', { listingid: L && L.dataset.listing }, `Подтвердить лот ${L && L.dataset.listing}`, 'Мобильное подтверждение лота (симуляция)'],
      unlist: ['unlist', { listingid: L && L.dataset.listing }, `Снять лот ${L && L.dataset.listing}`, 'Снять лот с продажи? Предмет вернётся с новым assetid.'],
      confirmOffer: ['confirm_offer', { tradeofferid: O && O.dataset.offer }, `Подтвердить обмен #${O && O.dataset.offer}`, 'Мобильное подтверждение обмена (симуляция)'],
      cancel: ['cancel_offer', { tradeofferid: O && O.dataset.offer }, `Отменить обмен #${O && O.dataset.offer}`, 'Отменить предложение обмена?'],
    };
    if (playerActs[act]) {
      const [type, payload, summary, title] = playerActs[act];
      await runAction(type, payload, summary, title, '', 'Подтвердить');
      await loadInventory(); return;
    }
    // The other side of a deal is simulated directly (it is not the current player's consent)
    const sim = { buy: 'Сымитировать покупку лота другим тестовым пользователем?', accept: 'Сымитировать принятие обмена партнёром?', decline: 'Сымитировать отклонение обмена партнёром?' }[act];
    if (!(await confirmDialog('Событие другой стороны (симуляция)', `<p>${esc(sim)}</p><p class="muted">Это не заявка игрока: так стенд изображает действия покупателя или партнёра.</p>`))) return;
    try {
      switch (act) {
        case 'buy': await harness('POST', '/mock/simulate/buy_listing', { listingid: L.dataset.listing }); break;
        case 'accept': await harness('POST', '/mock/simulate/respond_offer', { tradeofferid: O.dataset.offer, accept: true }); break;
        case 'decline': await harness('POST', '/mock/simulate/respond_offer', { tradeofferid: O.dataset.offer, accept: false }); break;
      }
      toast('Готово');
    } catch (e) { toast('Отклонено: ' + e.message, true); }
    await loadInventory();
  });

  start();
})();

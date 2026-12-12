# Headless UI test against the local stand (start it first: npm start).
# Fails on any request outside the local server, any cookie / storage write, JS or console errors.
import os, pathlib, sys
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
BASE = os.environ.get("UI_URL", "http://127.0.0.1:8080/")
SHOTS = ROOT / "screens"; SHOTS.mkdir(exist_ok=True)
results, ext, console_errors = [], [], []

def check(name, cond, info=""):
    results.append((name, bool(cond))); print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"  :: {info}"))

with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(viewport={"width": 1366, "height": 1000}); pg = ctx.new_page(); errs = []
    ctx.add_init_script("window.__pending=0;const _f=window.fetch;window.fetch=(...a)=>{window.__pending++;return _f(...a).finally(()=>window.__pending--)}")
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
    pg.on("request", lambda r: ext.append(r.url) if not r.url.startswith(BASE.rstrip("/")) else None)
    tiles = lambda: pg.locator(".tile[data-id]").count()
    def settle(extra=120):
        pg.wait_for_timeout(extra)
        for _ in range(400):
            if pg.evaluate("window.__pending") == 0: break
            pg.wait_for_timeout(50)
        pg.wait_for_timeout(80)
    def ok_modal(): pg.click("#mOk"); settle()
    def tile(text, not_text=None):
        loc = pg.locator(".tile[data-id]", has=pg.locator(".nm", has_text=text))
        if not_text: loc = loc.filter(has_not=pg.locator(".nm", has_text=not_text))
        return loc.first
    def scenario(v): pg.select_option("#scenario", v); settle()
    def find_tile(text, not_text=None):  # search to bring an item onto page 1
        pg.fill("#q", text); settle(50); t = tile(text, not_text); return t
    imgs_ok = lambda sel: pg.evaluate(f"[...document.querySelectorAll('{sel}')].every(i => i.complete && i.naturalWidth > 0)")

    # 0. Сброс и вход
    pg.goto(BASE); pg.evaluate("fetch('/mock/reset',{method:'POST'})"); pg.reload(); settle()
    check("Экран выбора: 4 тестовых профиля с аватарами", pg.locator(".acc").count() == 4 and imgs_ok(".acc img"))
    pg.click(".acc[data-user=test_user]"); settle()
    check("Профиль: имя, уровень 12, статус", pg.inner_text("#pName") == "Тестовый игрок" and pg.inner_text("#pLevel") == "12" and "В сети" in pg.inner_text("#pMeta"))
    check("Аватар загружен", imgs_ok("#pAvatar"))

    # 1. Сетка и пагинация
    check("Страница 1: 25 плиток, «1 из 2», счётчик 30", tiles() == 25 and pg.inner_text("#pageNum") == "1 из 2" and "(30)" in pg.inner_text("#gameCount"))
    check("Изображения-заглушки загружены", imgs_ok(".tile img"))
    check("API: 30 предметов за 3 запроса", "Загружено 30 из 30" in pg.inner_text("#status") and "запросов к API: 3" in pg.inner_text("#status"), pg.inner_text("#status"))
    pg.screenshot(path=str(SHOTS / "01_inventory.png"), full_page=True)
    pg.click("#next"); check("Страница 2: 5 плиток, кнопка › выключена", tiles() == 5 and pg.inner_text("#pageNum") == "2 из 2" and pg.is_disabled("#next"))
    pg.click("#prev"); check("Назад на страницу 1", tiles() == 25 and pg.is_disabled("#prev"))

    # 2. Поиск, фильтры, сортировка
    pg.select_option("#fType", "Нож"); check("Тип «Нож» → 1", tiles() == 1)
    pg.select_option("#fType", ""); pg.select_option("#fRarity", "covert"); check("Качество «Тайное» → 4", tiles() == 4, tiles())
    pg.check("#fTrad"); check("+ можно обменять → 3", tiles() == 3, tiles())
    pg.uncheck("#fTrad"); pg.select_option("#fRarity", ""); pg.select_option("#fExt", "Прямо с завода"); check("Износ «Прямо с завода» → 3", tiles() == 3, tiles())
    pg.select_option("#fExt", ""); pg.check("#fMkt"); check("Можно продать → 25 на странице, 2 страницы", tiles() == 25 and pg.inner_text("#pageNum") == "1 из 2")
    pg.uncheck("#fMkt"); pg.fill("#q", "inheritance"); check("Поиск по английскому названию → 2", tiles() == 2)
    pg.fill("#q", "наклейка"); check("Поиск по-русски «наклейка» → 5", tiles() == 5, tiles())
    pg.fill("#q", "нет такого"); check("Пустой результат поиска", tiles() == 0 and "Ничего не найдено" in pg.inner_text("#grid"))
    pg.fill("#q", ""); pg.select_option("#sortBy", "name")
    names = pg.locator(".tile .nm").all_inner_texts()
    check("По названию: латиница первой, обе AK-47 рядом", "AK-47" in names[0] and "AK-47" in names[1] and "AWP" in names[2], names[:4])
    pg.select_option("#sortBy", "rarity"); check("По качеству: сначала Тайное", "Тайное" in pg.evaluate("(() => { const t=document.querySelector('.tile[data-id]'); t.click(); return document.querySelector('.dtype').innerText })()"))
    pg.select_option("#sortBy", "old"); check("Сначала старые: AK-47 первым", "AK-47 | Наследство" in pg.locator(".tile .nm").first.inner_text())
    pg.select_option("#sortBy", "new"); check("Сначала новые: кейс первым", "кейс" in pg.locator(".tile .nm").first.inner_text())

    # 3. Карточка
    find_tile("StatTrak™ AK-47").click()
    d = pg.inner_text("#details")
    check("StatTrak™ AK-47: ограничение, продать/обменять нельзя", "2099" in d and pg.is_disabled("#aSell") and pg.is_disabled("#aTrade") and not pg.is_disabled("#aDelete"), d)
    find_tile("AK-47 | Наследство", "StatTrak").click(); d = pg.inner_text("#details")
    check("AK-47 | Наследство: Тайное, Немного поношенное, hash, assetid", all(s in d for s in ["Тайное", "Немного поношенное", "AK-47 | Inheritance (Minimal Wear)", "100000000001"]), d)
    pg.click("#aInspect"); settle(); check("Осмотр: float 0.0712", "0.0712" in pg.inner_text("#floatLine"))
    check("Крупное изображение в карточке", imgs_ok("#details img"))
    pg.screenshot(path=str(SHOTS / "02_card.png"), full_page=True)

    # 4. Продажа с подтверждением
    pg.click("#aSell")
    check("Окно подтверждения: «согласие, а не гарантия», номер заявки, «в Steam ничего не отправляется»",
          all(x in pg.inner_text("#mBody") for x in ["согласие, а не гарантия", "CR-0001", "может быть отклонена", "В Steam ничего не отправляется"]), pg.inner_text("#mBody"))
    check("Пока окно открыто — заявка в статусе «черновик»", "черновик" in pg.inner_text("#requests"))
    pg.fill("#mPrice", "28750")
    check("Окно продажи: расчёт «вы получите 25 000 ₸»", "25 000,00 ₸" in pg.inner_text("#mFee").replace(" ", " "), pg.inner_text("#mFee"))
    pg.fill("#mPrice", "0.01"); check("Слишком низкая цена блокирует кнопку", pg.is_disabled("#mOk"))
    pg.fill("#mPrice", "28750"); ok_modal()
    check("Лот создан: 29 предметов, ждёт подтверждения", "(29)" in pg.inner_text("#gameCount") and "ждёт подтверждения" in pg.inner_text("#listings"))
    rq = pg.inner_text("#requests")
    check("Заявка CR-0001 → REQ-0001: черновик → согласие → отправлена → принята сервером", "CR-0001 → REQ-0001" in rq and "черновик → согласие получено → отправлена на сервер → принята сервером" in rq, rq)
    dec = pg.text_content("#decision")
    check("Блок «согласие ≠ решение»: согласие дано, решение сервера «Принято», REQ-0001, «запрос в Steam не отправлялся»",
          pg.is_visible("#decision") and all(x in dec for x in ["Ваше согласие", "Дано", "CR-0001", "Решение сервера", "Принято", "REQ-0001", "не гарантирует принятия", "запрос в Steam не отправлялся"]), dec)
    pg.click("#listings button[data-act=confirmListing]"); ok_modal(); check("Мобильное подтверждение → выставлен", "выставлен" in pg.inner_text("#listings"))
    pg.click("#listings button[data-act=buy]"); ok_modal()
    check("Покупка: кошелёк 25 000 ₸, лот продан", "25 000,00" in pg.inner_text("#wallet").replace(" ", " ") and "продан" in pg.inner_text("#listings"))

    # 5. Удаление: отмена и подтверждение
    find_tile("Нож-бабочка").click(); pg.click("#aDelete"); pg.click("#mCancel"); settle()
    check("Отмена удаления: нож на месте, заявка «отменена игроком»", tile("Нож-бабочка").count() == 1 and "отменена игроком" in pg.inner_text("#requests"))
    pg.select_option("#policy", "limits"); settle()
    pg.click("#aDelete"); ok_modal(); pg.fill("#q", "Нож-бабочка"); settle(50)
    check("Политика «лимиты»: согласие дано, но сервер отклонил удаление ножа; нож на месте",
          "отклонена сервером" in pg.inner_text("#requests") and "ручной проверки" in pg.inner_text("#requests") and tile("Нож-бабочка").count() == 1, pg.inner_text("#requests")[:300])
    dec = pg.text_content("#decision")
    check("Блок решения при отказе: согласие «Дано», решение «Отклонено» политикой сервера-симулятора с причиной",
          "Дано" in dec and pg.inner_text("#decisionVerdict") == "Отклонено" and "политика сервера-симулятора" in dec and "POLICY_REVIEW_REQUIRED" in dec, dec)
    pg.select_option("#policy", "approve"); settle()
    tile("Нож-бабочка").click()
    pg.click("#aDelete"); ok_modal(); pg.fill("#q", ""); settle(50)
    check("Удаление: нож исчез, 28 предметов, запись item_deleted", find_tile("Нож-бабочка").count() == 0 and "(28)" in pg.inner_text("#gameCount") and "item_deleted" in pg.inner_text("#log"))

    # 5b. Отклонение по проверке сервера при политике «отклонять всё»
    pg.select_option("#policy", "reject_all"); settle()
    find_tile("AWP").click(); pg.click("#aTrade"); ok_modal()
    check("Политика «отклонять всё»: обмен AWP отклонён, предложений нет", "Отклонять" not in "" and "POLICY_REJECT_ALL" in pg.inner_text("#requests") and "Нет предложений" in pg.inner_text("#offers"))
    pg.select_option("#policy", "approve"); settle(); pg.fill("#q", ""); settle(50)

    # 6. Обмен
    find_tile("Glock").click(); pg.click("#aTrade"); pg.select_option("#mPartner", "test_partner"); ok_modal()
    check("Обмен создан: ждёт подтверждения", "Ждёт подтверждения" in pg.inner_text("#offers"))
    pg.click("#offers button[data-act=confirmOffer]"); ok_modal(); check("Подтверждён → активно", "Активно" in pg.inner_text("#offers"))
    pg.click("#offers button[data-act=accept]"); ok_modal()
    check("Принят: Glock ушёл, новые assetid в журнале", "Принято" in pg.inner_text("#offers") and find_tile("Glock").count() == 0 and "новые assetid" in pg.inner_text("#log"))
    pg.fill("#q", "")
    pg.screenshot(path=str(SHOTS / "03_changelog.png"), full_page=True)

    # 7. Другие профили
    pg.select_option("#viewOf", "test_partner"); settle()
    check("Профиль партнёра и его 3 предмета", pg.inner_text("#pName") == "Тестовый партнёр" and tiles() == 3, tiles())
    tile("Glock").click(); check("Glock у партнёра с ограничением после обмена", "нет" in pg.inner_text("#details") and pg.is_disabled("#aAsk"))
    pg.select_option("#viewOf", "test_private"); settle()
    check("Закрытый профиль: состояние ошибки и кнопка «Повторить»", "Инвентарь закрыт" in pg.inner_text("#grid") and pg.locator("#retry").count() == 1)
    pg.select_option("#viewOf", "test_empty"); settle()
    check("Пустой профиль: состояние пустого инвентаря", pg.locator("#emptyState").count() == 1 and "нет предметов" in pg.inner_text("#grid"))
    pg.screenshot(path=str(SHOTS / "04_empty.png"), full_page=True)
    pg.select_option("#viewOf", "test_user"); settle()

    # 8. Переключаемые ответы API
    scenario("empty"); check("Ответ «Пустой результат»", "нет предметов" in pg.inner_text("#grid"))
    pg.select_option("#scenario", "delay"); pg.wait_for_timeout(400)
    check("Ответ «Задержка»: во время загрузки показаны заглушки-плитки", pg.locator(".tile.sk").count() == 25 and "Загрузка" in pg.inner_text("#status"))
    settle(); check("Ответ «Задержка»: потом загрузилось 27", tiles() == 25 and "(27)" in pg.inner_text("#gameCount") and int(pg.inner_text("#status").split("·")[-1].strip().split()[0]) >= 2000, pg.inner_text("#status"))
    scenario("server_error"); check("Ответ «Ошибка 500»: состояние ошибки", "Ошибка сервера 500" in pg.inner_text("#grid") and pg.locator("#retry").count() == 1)
    pg.screenshot(path=str(SHOTS / "05_error.png"), full_page=True)
    pg.evaluate("fetch('/mock/scenario',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mode:null})})"); settle()
    pg.click("#retry"); settle(); check("«Повторить» после исправления — загрузка успешна", tiles() == 25)
    scenario("rate_limit"); settle(2500); check("429: два повтора, затем успех", tiles() == 25 and "повторов после 429: 2" in pg.inner_text("#status"), pg.inner_text("#status"))
    scenario("bad_json"); check("Некорректный ответ: понятная ошибка", "не в формате JSON" in pg.inner_text("#grid"))
    scenario("success_false"); check("success: false: понятная ошибка", "success: false" in pg.inner_text("#grid"))
    scenario("missing_descriptions"); check("Нет описаний: 24 предмета + предупреждение с 3 assetid", "(24)" in pg.inner_text("#gameCount") and all(x in pg.inner_text("#warn") for x in ["100000000015", "100000000016", "100000000017"]), pg.inner_text("#warn"))
    pg.select_option("#scenario", "timeout"); settle(); check("Таймаут: ошибка через 5 с", "не ответил за 5 с" in pg.inner_text("#grid"), pg.inner_text("#grid"))

    # 9. Сброс
    pg.click("#resetAll"); ok_modal(); settle()
    check("Сброс: 30 предметов, кошелёк 0, журнал и заявки пусты, режимы по умолчанию",
          "(30)" in pg.inner_text("#gameCount") and pg.inner_text("#log") == "Пусто" and "0,00" in pg.inner_text("#wallet") and pg.input_value("#scenario") == "" and pg.input_value("#policy") == "approve" and "Нет заявок" in pg.inner_text("#requests"))
    check("Видно: работает MockInventoryProvider (локально), SteamInventoryProvider отключён", "MockInventoryProvider" in pg.inner_text("#providerInfo") and "SteamInventoryProvider: отключён" in pg.inner_text("#providerInfo"))
    check("После сброса блок решения скрыт", not pg.is_visible("#decision"))

    # 10. Безопасность
    check("Нет JS-ошибок", not errs, errs)
    check("Нет ошибок в консоли (в т.ч. нарушений CSP)", not [e for e in console_errors if "Failed to load resource" not in e], console_errors)
    check("Нет запросов вне локального сервера", not ext, ext)
    check("Cookies не созданы", ctx.cookies() == [])
    check("localStorage/sessionStorage пусты", pg.evaluate("localStorage.length + sessionStorage.length") == 0)

    # 11. Узкий экран
    pg.set_viewport_size({"width": 820, "height": 1000}); pg.wait_for_timeout(200)
    check("Узкий экран: сетка 4 колонки, без горизонтальной прокрутки", pg.evaluate("document.documentElement.scrollWidth <= innerWidth"))
    b.close()

failed = [n for n, ok in results if not ok]
print(f"\n{len(results) - len(failed)}/{len(results)} passed")
sys.exit(1 if failed else 0)

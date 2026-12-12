# Локальный симулятор Inventory Service

Офлайн-симулятор веб-интерфейса Steam Inventory Service (`IInventoryService`) для тестов. **Не подключается к Steam**,
не принимает API-ключи, не реализует получение ключей, подпись запросов и закрытые API. Работает без интернета.

Источники, с которыми сверялось поведение (публичная документация Steamworks, проверено 18.11.2026):
- IInventoryService Web API: https://partner.steamgames.com/doc/webapi/IInventoryService
- Inventory Schema (itemdef, bundle, exchange, promo): https://partner.steamgames.com/doc/features/inventory/schema
- Steam Inventory Service (обзор): https://partner.steamgames.com/doc/features/inventory

В коде пометки: `[DOC]` — описано в документации, `[ASSUMPTION]` — предположение симулятора.

## Запуск
    npm start             # сервер на http://127.0.0.1:8080 (стенд инвентаря + симулятор)
    npm run scenarios     # 8 повторяемых сценариев, каждый прогоняется дважды и сверяется по журналу
    npm test              # проверка офлайн-режима + модульные тесты + сценарии

Маршруты:
- `GET|POST http://127.0.0.1:8080/sim/IInventoryService/<Method>/v1`: методы симулятора.
- `/sim/control/*`: управление стендом.
- Журнал: в памяти (`GET /sim/control/journal`) и в файле `logs/invsvc-journal.jsonl`.

## Тестовые данные (`data/invsvc_fixture.json`)
- **appid:** `9990001` (вымышленный).
- **SteamID-подобные идентификаторы:** `9000000000000000N`, не из реального диапазона `7656119…`.
- **Пользователи:**
  - `…01` `test_player_1`: 7 предметов, владеет второй тестовой игрой, 120 минут игры.
  - `…02` `test_player_2`: 2 предмета.
  - `…03` `test_no_license`: нет лицензии на приложение.
  - `…04` `test_free_inactive`: бесплатная лицензия и давно не играл.
- **Тестовые токены** (заголовок `Authorization: Bearer <токен>`). Это фиксированные фейковые строки; выдать или сгенерировать токен через API нельзя.

| Токен | Права |
|---|---|
| `sim-publisher-token` | чтение и запись (аналог ключа издателя) |
| `sim-readonly-token` | только чтение |
| `sim-player1-token` | только чтение собственного инвентаря `…01` |

- **12 определений предметов (itemdef):** обычные предметы, стопкуемое зелье (`auto_stack`), крафт по рецептам с itemdef и тегами, набор (`bundle`), генератор (`generator`), промо (`manual`, `owns:`, `played:`) и `playtimegenerator`.

## Методы

| Метод | HTTP | Что делает симулятор | Права |
|---|---|---|---|
| GetInventory | GET | Активные предметы пользователя | read или read:self |
| GetItemDefs | GET | Определения; фильтр `itemdefids` | любой тестовый токен |
| GetQuantity | GET | Сумма количества по itemdefid | read или read:self |
| AddItem | POST | Выдаёт предметы; набор раскрывается, генератор выдаёт 1 предмет по весам; `trade_restriction`, `requestid` | write |
| AddPromoItem | POST | Промо по правилам `manual` / `owns` / `played` / `ach`; без itemdefid выдаёт все доступные | write |
| ConsumeItem | POST | Частичный или полный расход; при 0 состояние `removed`; `requestid` | write |
| ExchangeItem | POST | Крафт по рецептам `exchange` | write |
| ModifyItems | POST | Динамические свойства через `input_json` | write |
| Consolidate | POST | Объединение стопок, `force` | write |

Не реализованы: GetPriceSheet (цены) и методы, которых нет в публичной документации.

## Что взято из документации [DOC]
- **Имена методов, HTTP-глаголы и параметры.** В том числе синтаксис массивов `itemdefid[0]` и параметр `input_json`.
- **Формат ответа.** Обёртка `{"response": {...}}`; при ошибке `success: false` и текст в `error`.
- **Поле `item_json` / `itemdef_json`.** Это одна строка, внутри которой закодирован JSON-массив.
- **Поля предмета из примеров:** `accountid`, `itemid`, `originalitemid`, `itemdefid`, `appid`, `quantity`, `acquired`, `state`, `origin`, `state_changed_timestamp`.
- **AddItem.**
  - Набор (bundle) раскрывается, генератор выдаёт один предмет.
  - Ошибка, если itemdef не определён, нет прав на приложение или бесплатная лицензия при 30 днях без игры.
  - `requestid`: повтор возвращает текущее состояние без изменений; повтор неудачного запроса выполняется заново.
- **ConsumeItem.** Расход необратим; израсходованный предмет имеет `state: "removed"`.
- **ExchangeItem.**
  - Рецепт берётся из поля `exchange` выходного предмета; срабатывает первый подходящий.
  - Если рецепт не подошёл, инвентарь не меняется.
  - Выходной предмет получает самое позднее ограничение среди входов.
  - Длины `materialsquantity` и `materialsitemid` должны совпадать.
- **ModifyItems.**
  - Поля передаются внутри `input_json`, не больше 100 предметов за вызов.
  - Ошибка, если предмет изменён позже переданного `timestamp` (в симуляторе это «конфликт версии»).
  - Есть ограничение частоты на пользователя.
- **Consolidate.** Предметы с ограничением пропускаются без `force`; итоговая стопка получает самое строгое ограничение.
- **Грамматики** bundle / exchange (по itemdef и тегам) / promo; `auto_stack`; `granted_manually`.

## Предположения симулятора [ASSUMPTION]

| # | Предположение | Почему |
|---|---|---|
| A1 | Вместо ключа издателя — локальные тестовые токены со scope `inventory:read` / `inventory:write` / `inventory:read:self` | реальная авторизация ключом намеренно не воспроизводится |
| A2 | Параметр `key` отклоняется (`KEY_NOT_ACCEPTED`) и не пишется в журнал | защита от случайной вставки настоящего ключа |
| A3 | Коды HTTP и EResult: 400/8 — валидация, 401/15 — нет токена, 403/15 — нет прав, 429/84 — лимит, 503/20 — временная ошибка; бизнес-ошибки — HTTP 200 + `success:false`. Заголовок `x-eresult` | в документации формат ошибок не описан |
| A4 | Собственные коды ошибок в `X-Sim-Error-Code`: `UNKNOWN_ITEMDEF`, `NO_APP_LICENSE`, `FREE_LICENSE_INACTIVE`, `NO_MATCHING_RECIPE`, `INSUFFICIENT_ITEMS`, `VERSION_CONFLICT`, `INVALID_OPERATION`, `ITEM_NOT_FOUND`, … | только для тестов |
| A5 | Рецепт должен совпасть точно: лишние материалы не допускаются | документация говорит лишь «первый подходящий рецепт» |
| A6 | Ответы GetQuantity, ModifyItems, Consolidate, AddPromoItem: `item_json` с затронутыми предметами | в документации не описаны |
| A7 | Поля `trade_restricted_until` и `dynamic_props` в предмете; `trade_restriction=1` в AddItem — ограничение 7 дней | имена и срок не описаны |
| A8 | Лимит ModifyItems — 10 вызовов в минуту на пользователя (настраивается в фикстуре) | значение лимита не описано |
| A9 | Каждое промо выдаётся пользователю один раз; правило `ach:` проверяется по списку достижений в фикстуре | детали не описаны |
| A10 | `requestid` поддерживается также в AddPromoItem и ConsumeItem с той же логикой повтора | параметр есть, логика описана только для AddItem |
| A11 | Время симулятора детерминированное: +1 с на вызов; генераторы — PRNG с seed | для повторяемых сценариев |
| A12 | Изменения ModifyItems и Consolidate атомарны: всё или ничего | не описано |
| A13 | GetInventory возвращает только активные предметы (без `removed`) | не описано |
| A14 | Предмет, вернувшийся из стопки `auto_stack`, повторно не дублируется в ответе | не описано |

## Настраиваемые ответы
`POST /sim/control/scenario` с телом `{"mode": "...", "methods": [...], "times": N, "delayMs": 1500}`.

| mode | Действует на | Результат |
|---|---|---|
| `success` | — | обычное поведение |
| `empty_inventory` | GetInventory, GetQuantity | пустой массив / нули |
| `insufficient_items` | ConsumeItem, ExchangeItem, Consolidate | `INSUFFICIENT_ITEMS`, изменений нет |
| `version_conflict` | ModifyItems, ConsumeItem, ExchangeItem | `VERSION_CONFLICT`, изменений нет |
| `invalid_operation` | все изменяющие методы | `INVALID_OPERATION`, изменений нет |
| `delay` | все | пауза `delayMs` (0–30000), затем обычный ответ |
| `temporary_error` | все | HTTP 503, `Retry-After: 1`, изменений нет |

Дополнительные поля:
- `methods` ограничивает режим списком методов.
- `times` задаёт число срабатываний, после которого режим сам возвращается к `success`.

Естественные ошибки работают и без режимов: нехватка количества, конфликт `timestamp`, отсутствие рецепта, недопустимое промо, лимит частоты.

## Журнал
Каждый вызов, включая отказы, пишется в журнал. Поля записи:
- `seq`, `time` (время симулятора), `method`;
- `actor` — метка токена, сам токен не пишется;
- `steamid`;
- `params` без `key`;
- `scenario`;
- `outcome` (`ok` / `error`), а при ошибке ещё `code`, `error`, `http`;
- `changes` — по каждому предмету `before` / `after`;
- `replayed` для повторов по `requestid`.

Где смотреть журнал:
- `GET /sim/control/journal?since=<seq>`;
- файл `logs/invsvc-journal.jsonl`: только дописывается, при сбросе появляется запись `_reset`.

## Сброс и повторяемость
- `POST /sim/control/reset {"seed": 42, "clock": "2026-11-18T12:00:00Z"}` возвращает состояние к фикстуре, обнуляет журнал в памяти и режим ответа. Перезапуск сервера даёт то же самое.
- `POST /sim/control/clock {"clock": "..."}` сдвигает время симулятора, например чтобы сбросить окно лимита.
- **Сценарии** лежат в `scenarios/*.json`: последовательность шагов (`call` или `control`) с ожиданиями (`http`, `success`, `code`, `items`, `inventory`, `journalLast`). Запускалка `tools/run-scenarios.js`:
  - работает внутри процесса, без сокетов и сети;
  - прогоняет каждый сценарий дважды с одинаковым seed и сверяет хэш журналов;
  - пишет отчёт в `logs/scenario-report.json`.

## Проверка отсутствия сетевых обращений
`npm run check` (`tools/check-offline.js`) проверяет:
- нет зависимостей в `package.json` и папки `node_modules`;
- в `server.js`, `index.html`, `src/**`, `tools/**`, `scenarios/**`, `data/**` нет внешних адресов, доменов Steam и игровых площадок, сетевых модулей (`https`, `net`, `tls`, `dgram`, `dns`, `http2`, `child_process`), браузерных сетевых API и признаков реальных учётных данных;
- сервер слушает только 127.0.0.1.

Кроме того, тесты запускаются с `tests/no-network.js`: любая попытка открыть сетевое соединение из тестов падает с ошибкой.

## Пример
    curl -H "Authorization: Bearer sim-publisher-token" ^
      "http://127.0.0.1:8080/sim/IInventoryService/GetInventory/v1?appid=9990001&steamid=90000000000000001"

    curl -g -X POST -H "Authorization: Bearer sim-publisher-token" ^
      -d "appid=9990001&steamid=90000000000000001&materialsitemid[0]=7000000001&materialsitemid[1]=7000000002&materialsitemid[2]=7000000003&materialsquantity[0]=1&materialsquantity[1]=1&materialsquantity[2]=1&outputitemdefid=200" ^
      http://127.0.0.1:8080/sim/IInventoryService/ExchangeItem/v1

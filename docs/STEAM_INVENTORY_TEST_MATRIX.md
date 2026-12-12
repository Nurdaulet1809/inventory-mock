# Матрица тестирования методов Steam Inventory Service

Дата: 18.11.2026. Источники — публичная документация Steamworks (ссылки в `docs/STEAM_INVENTORY_METHODS.md`).

## Главное
- **Без собственного appID ни один метод Steam Inventory Service нельзя проверить на настоящем Steam.** Все методы работают только с инвентарём своего приложения: клиентские через Steamworks SDK с вашим appID, серверные с ключом издателя вашей группы.
- «Доступно без appID» здесь означает только одно: **локальная проверка логики**, описанной в документации, на моках и вымышленных данных (appid `9990001`, пользователи `9000000000000000N`).
- Чужой appID (CS2 730, пример Spacewar 480) не используется. `MockInventoryProvider` отказывается их моделировать — это проверяет тест M0b.
- `SteamInventoryProvider` выключен (`ENABLED = false`), сетевого кода в нём нет. Для каждой операции в нём перечислены условия (`SteamInventoryProvider.requirements()`).

## 1. Проверено локально (моки, без сети)
Как проверено:
- через `MockInventoryProvider` с локальным симулятором `src/invsvc/engine.js` в том же процессе: `tests/inventory-service-provider.test.js`, тесты M0–M14;
- на уровне симулятора: сценарии `scenarios/*.json` и отчёт `docs/METHOD_TEST_REPORT.md`.

Сетевых запросов нет:
- провайдеру передаётся `fetch`, который выбрасывает ошибку;
- глобальный `fetch` подсчитывается, итог — 0 вызовов (тест M14);
- тесты идут с `tests/no-network.js`.

**Что именно проверено:** модель поведения из документации плюс предположения симулятора (`docs/INVENTORY_SERVICE_SIM.md`). Это не доказательство поведения настоящего Steam.

| Операция провайдера | Соответствует методу Steam | Входные параметры | Успех | Отказы | Ошибки |
|---|---|---|---|---|---|
| `getAllItems()` | ISteamInventory::GetAllItems / IInventoryService GetInventory | — | 7 предметов, поля `accountid`, `appid` и др. | `FORBIDDEN` (чужой инвентарь для личности игрока) | `TEMPORARY_ERROR` 503 (retryable), задержка, пустой инвентарь |
| `getItemsByID(ids)` | ISteamInventory::GetItemsByID | пустой массив, не массив, `"abc"`, `"0"`, >100 id → `INVALID_INPUT` | только свои активные id | чужие и неизвестные id отбрасываются | — |
| `getItemDefinitions(ids?)` | GetItemDefs / LoadItemDefinitions | не массив, отрицательный id | 12 определений, фильтр по id | — | — |
| `getQuantity(ids)` | GetQuantity | пустой массив | суммы по типам | `UNKNOWN_ITEMDEF` | режим «пусто» даёт нули |
| `addItems(ids, {requestId})` | IInventoryService AddItem (доверенный сервер) | пустой массив, неверный `requestId` | набор раскрыт; повтор `requestId` → `replayed` без новых предметов | `UNKNOWN_ITEMDEF`, `FORBIDDEN` (только чтение), `NO_APP_LICENSE` | `INVALID_OPERATION` (режим) |
| `consumeItem(id, qty, {requestId})` | ConsumeItem | неверный id, количество 0, дробное или отрицательное | частичный расход; полный → `state:"removed"`; повтор → `replayed` | `INSUFFICIENT_ITEMS`, уже удалён (`INVALID_OPERATION`), чужой (`ITEM_NOT_FOUND`) | `VERSION_CONFLICT` (режим) |
| `exchangeItems({materials, outputItemDefId})` | ExchangeItems / ExchangeItem | пустые или повторяющиеся материалы, `null`, неверный output | рецепт по itemdef (наследует ограничение), рецепт по тегам | `NO_MATCHING_RECIPE` (нет рецепта или не подошёл), `INSUFFICIENT_ITEMS` | — |
| `transferItemQuantity(src, qty, dest?)` | ISteamInventory::TransferItemQuantity | `src = dest`, количество 0 | разделение стопки, объединение (источник → `removed`) | разные itemdef (`INVALID_OPERATION`), нехватка, «разделить» всю стопку | — |
| `consolidate(ids, {force})` | Consolidate | пустой массив | без `force` ограниченные пропускаются; с `force` объединяет со строгим ограничением | `UNKNOWN_ITEMDEF` | — |
| `updateItemProperties(updates, {timestamp})` | ModifyItems / StartUpdateProperties…SubmitUpdateProperties | пустой список, плохое имя, объект или NaN как значение, нет `timestamp` | string / int / bool / float, удаление свойства | `VERSION_CONFLICT` (устаревший `timestamp`) | `RATE_LIMITED` (retryable) |
| `addPromoItem(id)` / `addPromoItems(ids)` / `grantPromoItems()` | AddPromoItem / AddPromoItems / GrantPromoItems | 0, пустой массив | `owns` / `played` выдаются автоматически, `manual` — по явному id | повтор (однократность), не промо, игрок не подходит | — |

### 1b. Клиентская часть симулятора (v11)
`MockSteamInventoryClient` (`src/invsvc/clientSdk.js`) с тестами C0–C13 (`tests/client-sdk.test.js`) локально проверяет:
- **дескрипторы результата:** `pending` → `ok`, отказ до готовности, размер массива, время, `CheckResultSteamID`, `DestroyResult`;
- **чтение:** `GetAllItems` (в том числе пусто и временная ошибка), `GetItemsByID`;
- **описания предметов:** `LoadItemDefinitions`, `GetItemDefinitionIDs` / `GetItemDefinitionProperty` до и после загрузки;
- **изменения:** `ConsumeItem`, `ExchangeItems` (один выход с количеством 1), `TransferItemQuantity`;
- **промо:** `AddPromoItem` / `AddPromoItems` / `GrantPromoItems`, доступные промо;
- **транзакции свойств**;
- **ограничения:** режим игрового сервера; клиент не может выдавать предметы и менять чужой инвентарь.

Охват базовых сценариев (9 методов, 85 шагов) закреплён тестом `tests/coverage-guard.test.js`.

**Именованный предмет «AK-47 | Inheritance»** (вымышленный itemdef 110 нашего приложения 9990001): полный цикл «выдать → проверить → удалить» — сценарий `scenarios/10_add_delete_named_item.json` и тест M15. Удаление моделируется как `ConsumeItem` до состояния `removed` (документированный способ, которым предмет покидает инвентарь). Боевой Steam и CS2 не затрагиваются.

## 2. Можно проверить только с настройками Steamworks
Всё из раздела 1 на **настоящем** Steam, а также операции, которые `MockInventoryProvider` намеренно не моделирует. Они отвечают `STEAMWORKS_REQUIRED` со списком условий (тест M12).

**Общие условия, которые партнёр выполняет сам** (проект их не запрашивает и не получает):
1. Собственная учётная запись Steamworks и **собственный appID**.
2. ItemDefs загружены в разделе Steam Inventory, включена галочка «Enable Inventory Service».
3. Steam Economy Settings: видимость **Private** на время тестов — предметы в игре доступны только аккаунтам группы партнёров Steamworks.
4. **Клиентским методам** нужен игровой клиент на Steamworks SDK с вашим appID и тестовые аккаунты из группы партнёров.
5. **Серверным методам** нужен доверенный сервер и ключ издателя Web API с правом Economy, созданный администратором вашей учётной записи и хранящийся только на сервере.

| Операция | Где | Дополнительно | Официальный sandbox |
|---|---|---|---|
| `generateItems` | клиент (SDK) | только аккаунты группы издателя; метод для прототипирования | нет |
| `triggerItemDrop` | клиент (SDK) | ItemDef типа `playtimegenerator`; игровое время считает Steam | нет |
| `requestPrices`, `getItemPrice`, `getItemsWithPrices` | клиент (SDK) | цены в ItemDefs | нет |
| `startPurchase` | клиент (SDK) и оверлей Steam | цены в ItemDefs | **да**: до релиза покупки команды разработки и издателя идут через sandbox |
| `serializeResult`, `deserializeResult`, `checkResultSteamID` | клиент / игровой сервер (SDK) | подпись делает Steam; локально не эмулируется | нет |
| `requestEligiblePromoItemDefinitionsIDs` | клиент (SDK) | ItemDefs с атрибутом `promo` | нет |
| `getPriceSheet` | Web API | цены в ItemDefs; ответ в документации не описан | нет |
| служебные методы result handle (`GetResultStatus`, `GetResultItems` и др.) на **настоящем** SDK | клиент (SDK) | локально смоделированы в `clientSdk.js` (1b); настоящие значения статусов и структуры — только из SDK | нет |

**Что партнёр делает сам для sandbox `StartPurchase`:**
- собственное приложение;
- цены в ItemDefs (`price` / `price_category`);
- включённый Inventory Service;
- игровой клиент на SDK с вызовами `RequestPrices` → `StartPurchase`;
- покупки делаются с аккаунтов команды разработки или издателя до релиза.

Для остальных методов отдельного sandbox в документации нет. Тестовый режим для них — видимость Private.

## 3. Не тестировалось
| Метод | Причина |
|---|---|
| `TradeItems`, `InspectItem` (ISteamInventory) | описание в той части страницы документации, которую не удалось получить; не сверено и не моделируется |
| `SendItemDropHeartbeat` | помечен в документации как устаревший (Deprecated) |
| Любые вызовы на настоящем Steam | нет собственного appID и настроек Steamworks. По условиям задачи запросы к рабочему Steam API не отправлялись, реальные инвентари не менялись, CS2 не трогался |

## Как перепроверить
    npm test                 # проверка офлайн-режима + 106 unit-тестов (M0–M14, C0–C13, G1–G2 и др.) + 115 проверок сценариев
    npm run report:methods   # пошаговый отчёт docs/METHOD_TEST_REPORT.md

## Важно
Любые результаты симулятора (сценарии, unit-тесты, клиентская заглушка) подтверждают только **модель** поведения, описанного в документации. Они **не подтверждают** работу настоящего Steam API и не заменяют проверку на собственном приложении в Steamworks.

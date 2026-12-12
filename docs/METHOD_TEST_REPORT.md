# Отчёт: локальные тесты методов Inventory Service

Сгенерировано: `node tools/method-report.js`, 2026-11-18.

Все проверки выполняются **локально в симуляторе** (`src/invsvc`) на тестовых данных `data/invsvc_fixture.json`:
- вымышленный appid 9990001, пользователи `9000000000000000N`, тестовые токены;
- запросов к Steam нет;
- каждое «изменение» — это изменение копии фикстуры в памяти, которая сбрасывается перед каждым сценарием;
- файл фикстуры на диске не меняется.

| Метод | Шагов | Пройдено | Изменяют данные | Отказы (ожидаемые) |
|---|---|---|---|---|
| GetInventory | 20 | 20/20 | 0 | 8 |
| GetItemDefs | 3 | 3/3 | 0 | 0 |
| GetQuantity | 3 | 3/3 | 0 | 1 |
| GetItemsByID | 5 | 5/5 | 0 | 2 |
| AddItem | 19 | 19/19 | 9 | 8 |
| AddPromoItem | 8 | 8/8 | 2 | 4 |
| ConsumeItem | 14 | 14/14 | 4 | 9 |
| ExchangeItem | 8 | 8/8 | 3 | 5 |
| ModifyItems | 14 | 14/14 | 8 | 6 |
| Consolidate | 4 | 4/4 | 3 | 0 |
| TransferItemQuantity | 8 | 8/8 | 3 | 5 |

## GetInventory

| Сценарий / шаг | Кто вызывает | Что делает тест (параметры) | Ожидание | Результат | Какие данные изменены |
|---|---|---|---|---|---|
| 01_read_and_permissions / inventory_publisher | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001"}` | HTTP 200, success=true, предметы {"count":7} | ✅ HTTP 200 | нет (только чтение) |
| 01_read_and_permissions / inventory_self | игрок test_player_1 (только свой инвентарь) | `{"appid":9990001,"steamid":"90000000000000001"}` | HTTP 200, success=true, предметы {"count":7} | ✅ HTTP 200 | нет (только чтение) |
| 01_read_and_permissions / inventory_other_forbidden | игрок test_player_1 (только свой инвентарь) | `{"appid":9990001,"steamid":"90000000000000002"}` | HTTP 403, success=false, код FORBIDDEN | ✅ HTTP 403 FORBIDDEN | нет (запрос отклонён, состояние не изменено) |
| 01_read_and_permissions / no_token | без токена | `{"appid":9990001,"steamid":"90000000000000001"}` | HTTP 401, код UNAUTHORIZED | ✅ HTTP 401 UNAUTHORIZED | нет (запрос отклонён, состояние не изменено) |
| 01_read_and_permissions / unknown_token | неизвестный токен | `{"appid":9990001,"steamid":"90000000000000001"}` | HTTP 401, код UNAUTHORIZED | ✅ HTTP 401 UNAUTHORIZED | нет (запрос отклонён, состояние не изменено) |
| 01_read_and_permissions / api_key_refused | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","key":"ANYKEY"}` | HTTP 400, код KEY_NOT_ACCEPTED | ✅ HTTP 400 KEY_NOT_ACCEPTED | нет (запрос отклонён, состояние не изменено) |
| 01_read_and_permissions / wrong_appid | тестовый «издатель» (чтение+запись) | `{"appid":480,"steamid":"90000000000000001"}` | HTTP 400, код INVALID_PARAM, текст ошибки ⊃ «appid» | ✅ HTTP 400 INVALID_PARAM | нет (запрос отклонён, состояние не изменено) |
| 01_read_and_permissions / bad_steamid | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"abc"}` | HTTP 400, код INVALID_PARAM | ✅ HTTP 400 INVALID_PARAM | нет (запрос отклонён, состояние не изменено) |
| 01_read_and_permissions / unknown_user | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000999"}` | HTTP 400, код INVALID_PARAM | ✅ HTTP 400 INVALID_PARAM | нет (запрос отклонён, состояние не изменено) |
| 03_consume_and_insufficient / journal_records_result | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001"}` | предметы {"count":6} | ✅ HTTP 200 | нет (только чтение) |
| 07_forced_response_modes / success | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001"}` | HTTP 200, предметы {"count":7} | ✅ HTTP 200 | нет (только чтение) |
| 07_forced_response_modes / empty_inventory | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001"}` | HTTP 200, success=true, предметы {"count":0} | ✅ HTTP 200 | нет (только чтение) |
| 07_forced_response_modes / reads_unaffected_by_invalid | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001"}` | success=true, предметы {"count":7} | ✅ HTTP 200 | нет (только чтение) |
| 07_forced_response_modes / delayed_success | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001"}` | HTTP 200, предметы {"count":7} | ✅ HTTP 200 | нет (только чтение) |
| 07_forced_response_modes / temp_1 | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001"}` | HTTP 503, код TEMPORARY_ERROR | ✅ HTTP 503 TEMPORARY_ERROR | нет (запрос отклонён, состояние не изменено) |
| 07_forced_response_modes / temp_then_recovers | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001"}` | HTTP 200, предметы {"count":7} | ✅ HTTP 200 | нет (только чтение) |
| 07_forced_response_modes / other_method_ok | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001"}` | HTTP 200 | ✅ HTTP 200 | нет (только чтение) |
| 10_add_delete_named_item / inventory_before | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001"}` | предметы {"count":7} | ✅ HTTP 200 | нет (только чтение) |
| 10_add_delete_named_item / present_in_inventory | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001"}` | предметы {"count":8,"some":[{"itemid":"7100000001","itemdefid":"110"}]} | ✅ HTTP 200 | нет (только чтение) |
| 10_add_delete_named_item / gone_from_inventory | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001"}` | предметы {"count":7}, инвентарь {"steamid":"90000000000000001","count":7} | ✅ HTTP 200 | нет (только чтение) |

## GetItemDefs

| Сценарий / шаг | Кто вызывает | Что делает тест (параметры) | Ожидание | Результат | Какие данные изменены |
|---|---|---|---|---|---|
| 01_read_and_permissions / itemdefs_all | игрок test_player_1 (только свой инвентарь) | `{"appid":9990001}` | HTTP 200, предметы {"count":13} | ✅ HTTP 200 | нет (только чтение) |
| 01_read_and_permissions / itemdefs_filter | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"itemdefids":[200,300]}` | HTTP 200, предметы {"count":2,"some":[{"itemdefid":200,"exchange":"100x2,101;103x3"}]} | ✅ HTTP 200 | нет (только чтение) |
| 10_add_delete_named_item / def_present | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"itemdefids":[110]}` | HTTP 200, предметы {"count":1,"some":[{"itemdefid":"110","name":"AK-47 \| Inheritance","market_hash_name":"AK-47 \| Inheritance (Minimal Wear)"}]} | ✅ HTTP 200 | нет (только чтение) |

## GetQuantity

| Сценарий / шаг | Кто вызывает | Что делает тест (параметры) | Ожидание | Результат | Какие данные изменены |
|---|---|---|---|---|---|
| 01_read_and_permissions / quantity | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemdefid":[100,102,103,999]}` | HTTP 200, success=false, код UNKNOWN_ITEMDEF | ✅ HTTP 200 UNKNOWN_ITEMDEF | нет (запрос отклонён, состояние не изменено) |
| 01_read_and_permissions / quantity_ok | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemdefid":[100,102,103]}` | HTTP 200, предметы {"some":[{"itemdefid":100,"quantity":2},{"itemdefid":102,"quantity":5},{"itemdefid":103,"quantity":3}]} | ✅ HTTP 200 | нет (только чтение) |
| 07_forced_response_modes / empty_quantity | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemdefid":[100]}` | предметы {"some":[{"itemdefid":100,"quantity":0}]} | ✅ HTTP 200 | нет (только чтение) |

## GetItemsByID

| Сценарий / шаг | Кто вызывает | Что делает тест (параметры) | Ожидание | Результат | Какие данные изменены |
|---|---|---|---|---|---|
| 09_items_by_id_and_transfer / by_id_subset | игрок test_player_1 (только свой инвентарь) | `{"appid":9990001,"steamid":"90000000000000001","itemid":["7000000001","7000000004","7000000008","7999999999"]}` | HTTP 200, success=true, предметы {"count":2,"some":[{"itemid":"7000000001"},{"itemid":"7000000004","quantity":5}]} | ✅ HTTP 200 | нет (только чтение) |
| 09_items_by_id_and_transfer / by_id_foreign_forbidden | игрок test_player_1 (только свой инвентарь) | `{"appid":9990001,"steamid":"90000000000000002","itemid":["7000000008"]}` | HTTP 403, код FORBIDDEN | ✅ HTTP 403 FORBIDDEN | нет (запрос отклонён, состояние не изменено) |
| 09_items_by_id_and_transfer / by_id_missing_param | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001"}` | HTTP 400, код INVALID_PARAM | ✅ HTTP 400 INVALID_PARAM | нет (запрос отклонён, состояние не изменено) |
| 10_add_delete_named_item / by_id | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemid":["7100000001"]}` | предметы {"count":1,"some":[{"itemdefid":"110"}]} | ✅ HTTP 200 | нет (только чтение) |
| 10_add_delete_named_item / by_id_after_delete_empty | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemid":["7100000001"]}` | предметы {"count":0} | ✅ HTTP 200 | нет (только чтение) |

## AddItem

| Сценарий / шаг | Кто вызывает | Что делает тест (параметры) | Ожидание | Результат | Какие данные изменены |
|---|---|---|---|---|---|
| 01_read_and_permissions / readonly_cannot_write | только чтение | `{"appid":9990001,"steamid":"90000000000000001","itemdefid":[100]}` | HTTP 403, код FORBIDDEN | ✅ HTTP 403 FORBIDDEN | нет (запрос отклонён, состояние не изменено) |
| 02_grant_bundle_generator_idempotency / add_plain | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000002","itemdefid":[103]}` | HTTP 200, success=true, предметы {"count":1,"some":[{"itemdefid":103,"origin":"external"}]} | ✅ HTTP 200 | + создан 7100000001 (itemdef 103 ×1) |
| 02_grant_bundle_generator_idempotency / add_bundle | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000002","itemdefid":[300]}` | HTTP 200, предметы {"count":4,"some":[{"itemdefid":102,"quantity":5}]}, инвентарь {"steamid":"90000000000000002","quantityOf":{"100":3,"101":1,"102":5}} | ✅ HTTP 200 | + создан 7100000002 (itemdef 100 ×1); + создан 7100000003 (itemdef 100 ×1); + создан 7100000004 (itemdef 101 ×1); 7000000009: кол-во 2→3; 7000000009: кол-во 3→4; 7000000009: кол-во 4→5 |
| 02_grant_bundle_generator_idempotency / add_generator | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000002","itemdefid":[301]}` | HTTP 200, предметы {"count":1,"everyIn":{"itemdefid":[100,101,103]}} | ✅ HTTP 200 | + создан 7100000005 (itemdef 100 ×1) |
| 02_grant_bundle_generator_idempotency / unknown_itemdef | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000002","itemdefid":[100,999]}` | HTTP 200, success=false, код UNKNOWN_ITEMDEF | ✅ HTTP 200 UNKNOWN_ITEMDEF | нет (запрос отклонён, состояние не изменено) |
| 02_grant_bundle_generator_idempotency / no_license | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000003","itemdefid":[100]}` | success=false, код NO_APP_LICENSE | ✅ HTTP 200 NO_APP_LICENSE | нет (запрос отклонён, состояние не изменено) |
| 02_grant_bundle_generator_idempotency / free_license_inactive | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000004","itemdefid":[100]}` | success=false, код FREE_LICENSE_INACTIVE | ✅ HTTP 200 FREE_LICENSE_INACTIVE | нет (запрос отклонён, состояние не изменено) |
| 02_grant_bundle_generator_idempotency / playtimegenerator_not_grantable | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000002","itemdefid":[500]}` | success=false, код INVALID_OPERATION | ✅ HTTP 200 INVALID_OPERATION | нет (запрос отклонён, состояние не изменено) |
| 02_grant_bundle_generator_idempotency / requestid_first | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000002","itemdefid":[101],"requestid":"1001"}` | success=true, replayed=false | ✅ HTTP 200 | + создан 7100000006 (itemdef 101 ×1) |
| 02_grant_bundle_generator_idempotency / requestid_replay | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000002","itemdefid":[101],"requestid":"1001"}` | success=true, replayed=true, предметы {"count":1}, инвентарь {"steamid":"90000000000000002","quantityOf":{"101":2}} | ✅ HTTP 200 (повтор requestid) | нет (только чтение) |
| 02_grant_bundle_generator_idempotency / requestid_failed_then_retry_1 | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000002","itemdefid":[999],"requestid":"1002"}` | success=false, код UNKNOWN_ITEMDEF | ✅ HTTP 200 UNKNOWN_ITEMDEF | нет (запрос отклонён, состояние не изменено) |
| 02_grant_bundle_generator_idempotency / requestid_failed_then_retry_2 | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000002","itemdefid":[103],"requestid":"1002"}` | success=true, replayed=false | ✅ HTTP 200 | + создан 7100000007 (itemdef 103 ×1) |
| 02_grant_bundle_generator_idempotency / trade_restriction | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000002","itemdefid":[100],"trade_restriction":1}` | success=true, предметы {"some":[{"trade_restricted_until":"20261125T120012Z"}]} | ✅ HTTP 200 | + создан 7100000008 (itemdef 100 ×1) |
| 02_grant_bundle_generator_idempotency / json_body | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000002","itemdefid":[100]}` | success=true | ✅ HTTP 200 | + создан 7100000009 (itemdef 100 ×1) |
| 02_grant_bundle_generator_idempotency / input_json | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000002","itemdefid":[100]}` | success=true | ✅ HTTP 200 | + создан 7100000010 (itemdef 100 ×1) |
| 07_forced_response_modes / forced_invalid | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemdefid":[100]}` | success=false, код INVALID_OPERATION, инвентарь {"steamid":"90000000000000001","count":7} | ✅ HTTP 200 INVALID_OPERATION | нет (запрос отклонён, состояние не изменено) |
| 07_forced_response_modes / temp_2 | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemdefid":[100]}` | HTTP 503, код TEMPORARY_ERROR, инвентарь {"steamid":"90000000000000001","count":7} | ✅ HTTP 503 TEMPORARY_ERROR | нет (запрос отклонён, состояние не изменено) |
| 10_add_delete_named_item / add | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemdefid":[110],"requestid":"70110"}` | HTTP 200, success=true, предметы {"count":1,"some":[{"itemid":"7100000001","itemdefid":"110","quantity":1,"origin":"external"}]} | ✅ HTTP 200 | + создан 7100000001 (itemdef 110 ×1) |
| 10_add_delete_named_item / add_replay_idempotent | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemdefid":[110],"requestid":"70110"}` | success=true, replayed=true, инвентарь {"steamid":"90000000000000001","count":8} | ✅ HTTP 200 (повтор requestid) | нет (только чтение) |

## AddPromoItem

| Сценарий / шаг | Кто вызывает | Что делает тест (параметры) | Ожидание | Результат | Какие данные изменены |
|---|---|---|---|---|---|
| 06_promo / auto_promos_p1 | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001"}` | success=true, предметы {"count":2,"some":[{"itemdefid":401,"origin":"promo"},{"itemdefid":402}]} | ✅ HTTP 200 | + создан 7100000001 (itemdef 401 ×1); + создан 7100000002 (itemdef 402 ×1) |
| 06_promo / auto_promos_again_empty | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001"}` | success=true, предметы {"count":0} | ✅ HTTP 200 | нет (только чтение) |
| 06_promo / manual_explicit | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemdefid":400}` | success=true, предметы {"count":1,"some":[{"itemdefid":400}]} | ✅ HTTP 200 | + создан 7100000003 (itemdef 400 ×1) |
| 06_promo / manual_again | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemdefid":400}` | success=false, код INVALID_OPERATION, текст ошибки ⊃ «already granted» | ✅ HTTP 200 INVALID_OPERATION | нет (запрос отклонён, состояние не изменено) |
| 06_promo / p2_not_eligible_played | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000002","itemdefid":402}` | success=false, код INVALID_OPERATION, текст ошибки ⊃ «not eligible» | ✅ HTTP 200 INVALID_OPERATION | нет (запрос отклонён, состояние не изменено) |
| 06_promo / p2_auto_none | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000002"}` | success=true, предметы {"count":0} | ✅ HTTP 200 | нет (только чтение) |
| 06_promo / not_promo_item | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemdefid":100}` | success=false, код INVALID_OPERATION | ✅ HTTP 200 INVALID_OPERATION | нет (запрос отклонён, состояние не изменено) |
| 06_promo / no_license | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000003"}` | success=false, код NO_APP_LICENSE | ✅ HTTP 200 NO_APP_LICENSE | нет (запрос отклонён, состояние не изменено) |

## ConsumeItem

| Сценарий / шаг | Кто вызывает | Что делает тест (параметры) | Ожидание | Результат | Какие данные изменены |
|---|---|---|---|---|---|
| 01_read_and_permissions / player_cannot_write | игрок test_player_1 (только свой инвентарь) | `{"appid":9990001,"steamid":"90000000000000001","itemid":"7000000004","quantity":1}` | HTTP 403, код FORBIDDEN | ✅ HTTP 403 FORBIDDEN | нет (запрос отклонён, состояние не изменено) |
| 03_consume_and_insufficient / consume_partial | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemid":"7000000004","quantity":2}` | success=true, предметы {"some":[{"itemid":"7000000004","quantity":3,"state":""}]} | ✅ HTTP 200 | 7000000004: кол-во 5→3 |
| 03_consume_and_insufficient / insufficient | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemid":"7000000004","quantity":4}` | success=false, код INSUFFICIENT_ITEMS, инвентарь {"steamid":"90000000000000001","quantityOf":{"102":3}} | ✅ HTTP 200 INSUFFICIENT_ITEMS | нет (запрос отклонён, состояние не изменено) |
| 03_consume_and_insufficient / consume_all | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemid":"7000000004","quantity":3,"requestid":"2001"}` | success=true, предметы {"some":[{"itemid":"7000000004","quantity":0,"state":"removed"}]} | ✅ HTTP 200 | 7000000004: кол-во 3→0, state «»→«removed» |
| 03_consume_and_insufficient / consume_all_replay | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemid":"7000000004","quantity":3,"requestid":"2001"}` | success=true, replayed=true | ✅ HTTP 200 (повтор requestid) | нет (только чтение) |
| 03_consume_and_insufficient / consume_removed | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemid":"7000000004","quantity":1}` | success=false, код INVALID_OPERATION | ✅ HTTP 200 INVALID_OPERATION | нет (запрос отклонён, состояние не изменено) |
| 03_consume_and_insufficient / consume_foreign | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemid":"7000000008","quantity":1}` | success=false, код ITEM_NOT_FOUND | ✅ HTTP 200 ITEM_NOT_FOUND | нет (запрос отклонён, состояние не изменено) |
| 03_consume_and_insufficient / consume_zero | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemid":"7000000001","quantity":0}` | HTTP 400, код INVALID_PARAM | ✅ HTTP 400 INVALID_PARAM | нет (запрос отклонён, состояние не изменено) |
| 03_consume_and_insufficient / consume_bad_itemid | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemid":"-5","quantity":1}` | HTTP 400, код INVALID_PARAM | ✅ HTTP 400 INVALID_PARAM | нет (запрос отклонён, состояние не изменено) |
| 07_forced_response_modes / forced_insufficient | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemid":"7000000004","quantity":1}` | success=false, код INSUFFICIENT_ITEMS, инвентарь {"steamid":"90000000000000001","quantityOf":{"102":5}} | ✅ HTTP 200 INSUFFICIENT_ITEMS | нет (запрос отклонён, состояние не изменено) |
| 07_forced_response_modes / consume_temp | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemid":"7000000004","quantity":1}` | HTTP 503, код TEMPORARY_ERROR | ✅ HTTP 503 TEMPORARY_ERROR | нет (запрос отклонён, состояние не изменено) |
| 07_forced_response_modes / consume_ok | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemid":"7000000004","quantity":1}` | success=true, инвентарь {"steamid":"90000000000000001","quantityOf":{"102":4}} | ✅ HTTP 200 | 7000000004: кол-во 5→4 |
| 10_add_delete_named_item / delete_via_consume | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemid":"7100000001","quantity":1}` | HTTP 200, success=true, предметы {"some":[{"itemid":"7100000001","quantity":0,"state":"removed"}]} | ✅ HTTP 200 | 7100000001: кол-во 1→0, state «»→«removed» |
| 10_add_delete_named_item / delete_again_refused | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemid":"7100000001","quantity":1}` | success=false, код INVALID_OPERATION | ✅ HTTP 200 INVALID_OPERATION | нет (запрос отклонён, состояние не изменено) |

## ExchangeItem

| Сценарий / шаг | Кто вызывает | Что делает тест (параметры) | Ожидание | Результат | Какие данные изменены |
|---|---|---|---|---|---|
| 04_exchange_recipes / length_mismatch | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","materialsitemid":["7000000001","7000000002"],"materialsquantity":[1],"outputitemdefid":200}` | HTTP 400, код INVALID_PARAM | ✅ HTTP 400 INVALID_PARAM | нет (запрос отклонён, состояние не изменено) |
| 04_exchange_recipes / no_recipe_on_target | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","materialsitemid":["7000000001"],"materialsquantity":[1],"outputitemdefid":100}` | success=false, код NO_MATCHING_RECIPE | ✅ HTTP 200 NO_MATCHING_RECIPE | нет (запрос отклонён, состояние не изменено) |
| 04_exchange_recipes / not_satisfied_unchanged | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","materialsitemid":["7000000001","7000000003"],"materialsquantity":[1,1],"outputitemdefid":200}` | success=false, код NO_MATCHING_RECIPE, инвентарь {"steamid":"90000000000000001","count":7} | ✅ HTTP 200 NO_MATCHING_RECIPE | нет (запрос отклонён, состояние не изменено) |
| 04_exchange_recipes / surplus_rejected | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","materialsitemid":["7000000001","7000000002","7000000003","7000000006"],"materialsquantity":[1,1,1,1],"outputi…` | success=false, код NO_MATCHING_RECIPE | ✅ HTTP 200 NO_MATCHING_RECIPE | нет (запрос отклонён, состояние не изменено) |
| 04_exchange_recipes / recipe_2_metal_x3 | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","materialsitemid":["7000000005","7000000006","7000000007"],"materialsquantity":[1,1,1],"outputitemdefid":200}` | success=true, предметы {"count":4,"some":[{"itemdefid":200,"origin":"exchange","trade_restricted_until":"20261125T000000Z"},{"itemid":"7000000005","state":"removed"}]} | ✅ HTTP 200 | 7000000005: кол-во 1→0, state «»→«removed»; 7000000006: кол-во 1→0, state «»→«removed»; 7000000007: кол-во 1→0, state «»→«removed»; + создан 7100000001 (itemdef 200 ×1) |
| 04_exchange_recipes / recipe_1_tree2_stone | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","materialsitemid":["7000000001","7000000002","7000000003"],"materialsquantity":[1,1,1],"outputitemdefid":200}` | success=true, инвентарь {"steamid":"90000000000000001","quantityOf":{"100":0,"101":0,"200":2}} | ✅ HTTP 200 | 7000000001: кол-во 1→0, state «»→«removed»; 7000000002: кол-во 1→0, state «»→«removed»; 7000000003: кол-во 1→0, state «»→«removed»; + создан 7100000002 (itemdef 200 ×1) |
| 04_exchange_recipes / tag_recipe_needs_5_common | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","materialsitemid":["7000000004"],"materialsquantity":[5],"outputitemdefid":201}` | success=true, инвентарь {"steamid":"90000000000000001","quantityOf":{"102":0,"201":1}} | ✅ HTTP 200 | 7000000004: кол-во 5→0, state «»→«removed»; + создан 7100000003 (itemdef 201 ×1) |
| 04_exchange_recipes / insufficient_material_qty | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000002","materialsitemid":["7000000009"],"materialsquantity":[5],"outputitemdefid":201}` | success=false, код INSUFFICIENT_ITEMS | ✅ HTTP 200 INSUFFICIENT_ITEMS | нет (запрос отклонён, состояние не изменено) |

## ModifyItems

| Сценарий / шаг | Кто вызывает | Что делает тест (параметры) | Ожидание | Результат | Какие данные изменены |
|---|---|---|---|---|---|
| 05_modify_version_conflict_ratelimit / set_props | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"input_json":{"steamid":"90000000000000001","timestamp":1795003300,"updates":[{"itemid":"7000000001","property_name":"fx","property_value_st…` | success=true, предметы {"some":[{"itemid":"7000000001","dynamic_props":"{\"fx\":\"glow\",\"level\":3}"}]} | ✅ HTTP 200 | 7000000001: свойства {}→{"fx":"glow"}; 7000000001: свойства {"fx":"glow"}→{"fx":"glow","level":3} |
| 05_modify_version_conflict_ratelimit / stale_timestamp_conflict | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"input_json":{"steamid":"90000000000000001","timestamp":1795003200,"updates":[{"itemid":"7000000001","property_name":"fx","remove_property":…` | success=false, код VERSION_CONFLICT | ✅ HTTP 200 VERSION_CONFLICT | нет (запрос отклонён, состояние не изменено) |
| 05_modify_version_conflict_ratelimit / remove_prop | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"input_json":{"steamid":"90000000000000001","timestamp":1795003400,"updates":[{"itemid":"7000000001","property_name":"fx","remove_property":…` | success=true, предметы {"some":[{"dynamic_props":"{\"level\":3}"}]} | ✅ HTTP 200 | 7000000001: свойства {"fx":"glow","level":3}→{"level":3} |
| 05_modify_version_conflict_ratelimit / two_values_invalid | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"input_json":{"steamid":"90000000000000001","timestamp":1795003400,"updates":[{"itemid":"7000000002","property_name":"x","property_value_int…` | HTTP 400, код INVALID_PARAM | ✅ HTTP 400 INVALID_PARAM | нет (запрос отклонён, состояние не изменено) |
| 05_modify_version_conflict_ratelimit / bad_prop_name | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"input_json":{"steamid":"90000000000000001","timestamp":1795003400,"updates":[{"itemid":"7000000002","property_name":"bad name!","property_v…` | HTTP 400, код INVALID_PARAM | ✅ HTTP 400 INVALID_PARAM | нет (запрос отклонён, состояние не изменено) |
| 05_modify_version_conflict_ratelimit / missing_input_json | тестовый «издатель» (чтение+запись) | `{"appid":9990001}` | HTTP 400, код INVALID_PARAM | ✅ HTTP 400 INVALID_PARAM | нет (запрос отклонён, состояние не изменено) |
| 05_modify_version_conflict_ratelimit / rate_6 | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"input_json":{"steamid":"90000000000000001","timestamp":1795003400,"updates":[{"itemid":"7000000002","property_name":"n","property_value_int…` | success=true | ✅ HTTP 200 | 7000000002: свойства {}→{"n":6} |
| 05_modify_version_conflict_ratelimit / rate_7 | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"input_json":{"steamid":"90000000000000001","timestamp":1795003400,"updates":[{"itemid":"7000000002","property_name":"n","property_value_int…` | success=true | ✅ HTTP 200 | 7000000002: свойства {"n":6}→{"n":7} |
| 05_modify_version_conflict_ratelimit / rate_8 | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"input_json":{"steamid":"90000000000000001","timestamp":1795003400,"updates":[{"itemid":"7000000002","property_name":"n","property_value_int…` | success=true | ✅ HTTP 200 | 7000000002: свойства {"n":7}→{"n":8} |
| 05_modify_version_conflict_ratelimit / rate_9 | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"input_json":{"steamid":"90000000000000001","timestamp":1795003400,"updates":[{"itemid":"7000000002","property_name":"n","property_value_int…` | success=true | ✅ HTTP 200 | 7000000002: свойства {"n":8}→{"n":9} |
| 05_modify_version_conflict_ratelimit / rate_10 | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"input_json":{"steamid":"90000000000000001","timestamp":1795003400,"updates":[{"itemid":"7000000002","property_name":"n","property_value_int…` | success=true | ✅ HTTP 200 | 7000000002: свойства {"n":9}→{"n":10} |
| 05_modify_version_conflict_ratelimit / rate_11_limited | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"input_json":{"steamid":"90000000000000001","timestamp":1795003400,"updates":[{"itemid":"7000000002","property_name":"n","property_value_int…` | HTTP 429, код RATE_LIMITED | ✅ HTTP 429 RATE_LIMITED | нет (запрос отклонён, состояние не изменено) |
| 05_modify_version_conflict_ratelimit / after_window_ok | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"input_json":{"steamid":"90000000000000001","timestamp":1795003400,"updates":[{"itemid":"7000000002","property_name":"n","property_value_int…` | success=true | ✅ HTTP 200 | 7000000002: свойства {"n":10}→{"n":12} |
| 07_forced_response_modes / forced_conflict | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"input_json":{"steamid":"90000000000000001","timestamp":1895000000,"updates":[{"itemid":"7000000001","property_name":"x","property_value_int…` | success=false, код VERSION_CONFLICT | ✅ HTTP 200 VERSION_CONFLICT | нет (запрос отклонён, состояние не изменено) |

## Consolidate

| Сценарий / шаг | Кто вызывает | Что делает тест (параметры) | Ожидание | Результат | Какие данные изменены |
|---|---|---|---|---|---|
| 08_consolidate / consolidate_skips_restricted | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemdefid":[103]}` | success=true, инвентарь {"steamid":"90000000000000001","count":6,"quantityOf":{"103":3}} | ✅ HTTP 200 | 7000000007: кол-во 1→0, state «»→«removed»; 7000000006: кол-во 1→2 |
| 08_consolidate / consolidate_force | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemdefid":[103],"force":1}` | success=true, предметы {"some":[{"itemdefid":103,"quantity":3,"trade_restricted_until":"20261125T000000Z"}]}, инвентарь {"steamid":"90000000000000001","count":5} | ✅ HTTP 200 | 7000000006: кол-во 2→0, state «»→«removed»; 7000000005: кол-во 1→3 |
| 08_consolidate / consolidate_trees | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemdefid":[100]}` | success=true, инвентарь {"steamid":"90000000000000001","count":4,"quantityOf":{"100":2}} | ✅ HTTP 200 | 7000000002: кол-во 1→0, state «»→«removed»; 7000000001: кол-во 1→2 |
| 08_consolidate / nothing_to_do | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemdefid":[101]}` | success=true, предметы {"count":0} | ✅ HTTP 200 | нет (только чтение) |

## TransferItemQuantity

| Сценарий / шаг | Кто вызывает | Что делает тест (параметры) | Ожидание | Результат | Какие данные изменены |
|---|---|---|---|---|---|
| 09_items_by_id_and_transfer / split_potions | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemidsource":"7000000004","quantity":2}` | success=true, предметы {"count":2,"some":[{"itemid":"7000000004","quantity":3},{"itemdefid":102,"quantity":2}]}, инвентарь {"steamid":"90000000000000001","count":8,"quantityOf":{"102":5}} | ✅ HTTP 200 | 7000000004: кол-во 5→3; + создан 7100000001 (itemdef 102 ×2) |
| 09_items_by_id_and_transfer / merge_back | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemidsource":"7100000001","quantity":2,"itemiddest":"7000000004"}` | success=true, предметы {"some":[{"itemid":"7100000001","quantity":0,"state":"removed"},{"itemid":"7000000004","quantity":5}]}, инвентарь {"steamid":"90000000000000001","count":7} | ✅ HTTP 200 | 7100000001: кол-во 2→0, state «»→«removed»; 7000000004: кол-во 3→5 |
| 09_items_by_id_and_transfer / different_itemdef | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemidsource":"7000000001","quantity":1,"itemiddest":"7000000003"}` | success=false, код INVALID_OPERATION, текст ошибки ⊃ «same itemdef» | ✅ HTTP 200 INVALID_OPERATION | нет (запрос отклонён, состояние не изменено) |
| 09_items_by_id_and_transfer / same_source_and_dest | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemidsource":"7000000004","quantity":9,"itemiddest":"7000000004"}` | HTTP 400, код INVALID_PARAM | ✅ HTTP 400 INVALID_PARAM | нет (запрос отклонён, состояние не изменено) |
| 09_items_by_id_and_transfer / insufficient | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemidsource":"7000000004","quantity":9}` | success=false, код INSUFFICIENT_ITEMS | ✅ HTTP 200 INSUFFICIENT_ITEMS | нет (запрос отклонён, состояние не изменено) |
| 09_items_by_id_and_transfer / whole_stack_split_refused | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemidsource":"7000000001","quantity":1}` | success=false, код INVALID_OPERATION | ✅ HTTP 200 INVALID_OPERATION | нет (запрос отклонён, состояние не изменено) |
| 09_items_by_id_and_transfer / restriction_moves_with_metal | тестовый «издатель» (чтение+запись) | `{"appid":9990001,"steamid":"90000000000000001","itemidsource":"7000000005","quantity":1,"itemiddest":"7000000006"}` | success=true, предметы {"some":[{"itemid":"7000000006","quantity":2,"trade_restricted_until":"20261125T000000Z"}]} | ✅ HTTP 200 | 7000000005: кол-во 1→0, state «»→«removed»; 7000000006: кол-во 1→2 |
| 09_items_by_id_and_transfer / readonly_cannot_transfer | только чтение | `{"appid":9990001,"steamid":"90000000000000001","itemidsource":"7000000004","quantity":1}` | HTTP 403, код FORBIDDEN | ✅ HTTP 403 FORBIDDEN | нет (запрос отклонён, состояние не изменено) |

## Управляющие шаги (не методы Steam)

Переключают режим ответа или время симулятора; данные предметов не меняют.

- 05_modify_version_conflict_ratelimit / advance_clock_61s: `{"clock":{"clock":"2026-11-18T12:01:15Z"}}`
- 07_forced_response_modes / mode_success: `{"scenario":{"mode":"success"}}`
- 07_forced_response_modes / mode_empty: `{"scenario":{"mode":"empty_inventory"}}`
- 07_forced_response_modes / mode_insufficient: `{"scenario":{"mode":"insufficient_items"}}`
- 07_forced_response_modes / mode_conflict: `{"scenario":{"mode":"version_conflict"}}`
- 07_forced_response_modes / mode_invalid: `{"scenario":{"mode":"invalid_operation"}}`
- 07_forced_response_modes / mode_delay: `{"scenario":{"mode":"delay","delayMs":1500}}`
- 07_forced_response_modes / mode_temp_2x: `{"scenario":{"mode":"temporary_error","times":2}}`
- 07_forced_response_modes / mode_temp_only_consume: `{"scenario":{"mode":"temporary_error","methods":["ConsumeItem"]}}`
- 07_forced_response_modes / back_to_success: `{"scenario":{"mode":"success"}}`

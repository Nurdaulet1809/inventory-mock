# inventory-mock

An offline test stand for a game inventory UI: a Steam-like inventory page, a mock backend
and a simulator of the Steam Inventory Service API, all running locally with zero dependencies.

![inventory](screens/01_inventory.png)

I built it to try out inventory UX and the Inventory Service flows (grant, consume, exchange, promo items)
without touching any real account or real items. Everything is fake: test profiles, items, asset ids and prices.

## What's inside

**Inventory UI**
- Profile header, item grid with paging (server returns 10 items per request, grid shows 25 per page)
- 13 item types, rarity colors, StatTrak™ / Souvenir variants, server-generated SVG placeholder images
- Search (Russian and English names), filters (type, rarity, wear, tradable, marketable) and several sort orders
- Loading skeletons, empty state, "nothing found", error with retry, partial-data warning
- Item card with details and an "Inspect" mock
- Simulated actions with a confirmation dialog: sell (fee calculation, listing, mock purchase), trade offer
  (partner accepts / declines, 7-day trade lock) and delete
- Change log with before/after for every action

**Switchable API responses** for testing the UI against bad conditions: empty result, 2 s delay, HTTP 500,
429 then success, timeout, HTML instead of JSON, `success: false`, missing descriptions.

**Inventory Service simulator** (`src/invsvc/`): grant, consume, exchange recipes, promo items, consolidation,
item versions with conflict detection, rate limiting and idempotent requests. Ten replayable JSON scenarios
check that two runs produce exactly the same journal.

**Provider layer**: the UI talks to data only through an `InventoryProvider` interface.
`MockInventoryProvider` is active; `SteamInventoryProvider` is a disabled placeholder with no network code.

| | |
|---|---|
| ![card](screens/02_card.png) | ![changelog](screens/03_changelog.png) |
| ![empty](screens/04_empty.png) | ![error](screens/05_error.png) |

## Run

Only Node.js (LTS) is needed. No `npm install`.

```bash
npm start            # then open http://127.0.0.1:8080
# on Windows you can also double-click start-server.bat
```

## Tests

```bash
npm test             # static offline check + unit tests + replayable simulator scenarios (network blocked)
npm run scenarios    # simulator scenarios only
npm run ui-test      # browser UI checks (Python + Playwright, server must be running)
```

`npm run check` statically verifies there are no dependencies, no external URLs, no Steam domains
and that the server binds only to 127.0.0.1.

## Security

- Listens on 127.0.0.1 only, rejects foreign `Host` / `Origin`, accepts only GET/POST on `/mock/*` with a 64 KB body limit.
- Strict CSP (`default-src 'self'`), no inline scripts, no cookies, no localStorage.

## Docs

Detailed notes (in Russian) are in [`docs/`](docs/): the simulator design, method coverage matrix and test report.

## License

MIT. This is an independent test project and is not affiliated with Valve or Steam.

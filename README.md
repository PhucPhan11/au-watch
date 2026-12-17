# au-watch

au-watch is a small web page that shows Vietnamese gold buy/sell prices next to the world spot price converted to VND per lượng. Each Vietnamese row also shows the **gap** (chênh lệch) between the two.

It is a data layer and one server-rendered page. Phase 2 added price history (SQLite) and charts. The only npm dependency is the chart library [uPlot](https://github.com/leeoniya/uPlot) (1.6.32).

## Requirements
- Node.js **22.13 or newer** (tested on 26.5). It provides built-in `fetch`, `node:sqlite`, `node:test` and `--env-file-if-exists`.

## Setup
```bash
npm install            # installs uPlot (served to the browser by the app)
cp .env.example .env   # optional; every setting has a default
```
No API keys are needed. If keys are ever added, they belong in `.env`, which git ignores, and never in code.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `REFRESH_MINUTES` | `10` | Minutes between refreshes. Values below 5 are raised to 5. |
| `USER_AGENT` | `au-watch/0.1` | User-Agent sent to sources |
| `DATA_DIR` | `./data` | Where `cache.json`, `history.db` and `scheduler.lock` live |
| `PNJ_URL`, `GOLDAPI_URL`, `SWISSQUOTE_URL`, `VCB_URL`, `ERAPI_URL`, `NGOCTHAM_URL`, `MINHVU_URL`, `HUYTHANH_URL` | real endpoints | Override a source URL, for example to simulate an outage |

## Run
```bash
npm start
```
Then open http://localhost:3000. The first refresh runs at startup and then repeats on the schedule. The page reloads itself every 5 minutes.

**IntelliJ IDEA / WebStorm:** shared run configurations are in [.run/](.run/). Pick **au-watch: start** or **au-watch: test** in the Run/Debug dropdown; Debug works with breakpoints in `src/`. Run `npm install` once first.

## Test
```bash
npm test
```
Tests use responses saved in `test/fixtures/` and never touch the network.

## Sources

| Data | Primary | Fallback |
|---|---|---|
| SJC bars (Vàng miếng SJC 999.9, PNJ's selling price) | `edge-api.pnj.io/ecom-frontend/v1/get-gold-price?zone=00` | — |
| PNJ plain ring 999.9 | same PNJ request | — |
| World XAU/USD | `api.gold-api.com/price/XAU` | Swissquote public bid/ask feed (mid price) |
| USD/VND | Vietcombank `api/exchangerates`, **sell** rate | open.er-api.com daily mid rate, shown as "tham khảo" |
| Tỷ giá ngoại tệ table (USD, CHF, JPY → VND) | same Vietcombank request: cash buy, transfer buy, sell | open.er-api.com mid rates (CHF and JPY as cross rates via USD), shown as "tham khảo" |

The exchange-rate table isn't part of `/health` and doesn't affect the gap, which always uses the USD sell rate. Rates are in đồng per 1 unit, including JPY. A range check catches a switch to per-100-yen quoting. The table also appears on the GitHub Pages build. CHF and JPY are also recorded in history (`fx_chfvnd`, `fx_jpyvnd`, see Price history).

Each source is requested at most once per refresh (both Vietnamese rows share one PNJ request, and the USD row and the exchange-rate table share one Vietcombank request), with a 10 s timeout and no retry loop. The page shows "(dự phòng)" whenever a fallback source supplied a value.

### Giá bạc (silver)
The local app also shows silver, laid out like gold:

| Data | Primary | Fallback |
|---|---|---|
| Vietnamese silver: every product in Phú Quý's table (Hà Nội), including "Bạc miếng Phú Quý 999 1 lượng" | `giabac.phuquygroup.vn/PhuQuyPrice/SilverPricePartial`, the HTML table their own page loads, plus `GetDateTimeUpdate` for the store's update time | — |
| World XAG/USD | `api.gold-api.com/price/XAG` | Swissquote XAG/USD bid/ask feed |

- **Units.** Prices are in đ/lượng, and one Phú Quý row is in đ/kg. A range check (200k–20M đ/lượng, scaled for the kg row) catches a switch to per-chỉ or per-gram quoting.
- **The gap** uses the same formula as gold: the USD/oz price × 1.205653 oz/lượng × the USD sell rate. It's shown only for 999 rows priced per lượng.
- **VAT.** Phú Quý's prices include VAT (GTGT), so the silver gap includes about 10% VAT plus import duty and fees. The page says so.
- **Health.** The silver slots are recorded in history but aren't part of `/health`, so a Phú Quý outage doesn't mark the app degraded.
- **GitHub Pages.** Phú Quý sends no CORS headers, so the silver section only exists in the local app. The Pages build shows a note instead.

### Giá vàng tại Cần Thơ
The local app also shows every gold type listed by three Cần Thơ stores, one table per store:

| Store | Source | How it's read |
|---|---|---|
| Ngọc Thẩm | `ngoctham.com/ajax/proxy_banggia.php` | the JSON feed the store's own price page uses (unit on the site: VND/chỉ) |
| Minh Vũ | `minhvujewelry.vn/` | the "Bảng giá vàng" HTML table on the homepage |
| Huy Thanh | `huythanhjewelry.vn/gia-vang-hom-nay` | price data embedded in the page (unit on the site: Đồng/chỉ), with the store's own product labels |

- **Units:** the stores quote prices per chỉ. The app multiplies by 10 to show đ/lượng, like the rest of the page.
- **Gap:** shown only for near-pure gold (24K / 999 / 9999 / SJC). Alloys such as 18K or 610 show prices only.
- **Times:** each table shows the store's own update time and when au-watch fetched it.
- **Stale data:** if a store can't be fetched, its last known table stays visible, marked "Dữ liệu cũ".
- **No history:** store prices aren't written to the history database.
- **Not on GitHub Pages:** the stores don't allow browser requests (no CORS headers), so this section only appears in the local app.

## How the gap is calculated
```
world_vnd_luong = XAU_USD_per_oz × (37.5 / 31.1034768) × USD_VND
gap             = VN_sell − world_vnd_luong
gap_%           = gap / world_vnd_luong × 100
```
1 lượng = 37.5 g ≈ 1.205653 troy oz.

## When a source fails
If a source and its fallback both fail, that row keeps its last known value. It gets a **"Dữ liệu cũ"** badge, a highlighted background, and the time of the last successful update. The other rows are not affected. Last values are saved to `data/cache.json`, which git ignores, so they also survive a restart.

## Price history
Every scheduled refresh records into `data/history.db`, a SQLite database through Node's built-in `node:sqlite`. History survives restarts. Eight series are stored: `vn_sjc`, `vn_pnj_ring`, `world_xau`, `fx_usdvnd`, `fx_chfvnd` / `fx_jpyvnd` (taken from the exchange-rate table's CHF and JPY rows), `vn_silver` (Phú Quý's 1-lượng bar), and `world_xag`. Exchange rates store the transfer buy and sell rates.

```sql
snapshots(id, series, source, product, ts, seen_until, buy, sell, unit, currency)
-- series: vn_sjc | vn_pnj_ring | world_xau | fx_usdvnd; ts/seen_until in epoch ms
```

- **Write policy.** A new row is written only when a series' buy or sell price changes. If the values are unchanged, the latest row's `seen_until` moves forward instead. Stale or failed fetches are never written.
- **Gaps in the chart.** Because of `seen_until`, the charts can tell "price unchanged" (the line continues) apart from "app wasn't running" (the line breaks).
- **Derived values.** The world price in VND/lượng and the gap are not stored. The history API computes them for each time bucket with the same formula as the current-price table.

### History API
`GET /api/history?range=24h|7d|30d|1y|5y` (default `24h`; any other value returns HTTP 400)

| Range | Bucket | Points |
|---|---|---|
| 24h | 10 min | 144 |
| 7d | 1 hour | 168 |
| 30d | 1 day | 30 |
| 1y | 1 day | 365 |
| 5y | 1 day | 1825 |

Each bucket holds the latest value seen in it. A bucket with no data is `null`. The response uses column arrays:
`t` (bucket end, epoch ms), `sjc_buy`, `sjc_sell`, `ring_sell`, `world_vnd_luong`, `gap_sjc_abs`, `gap_sjc_pct`, `gap_ring_abs`, `gap_ring_pct`, the exchange rates `usd_buy`, `usd_sell`, `chf_buy`, `chf_sell`, `jpy_buy`, `jpy_sell` (đồng per 1 unit), and silver: `silver_buy`, `silver_sell`, `world_xag_vnd_luong`, `gap_silver_abs`, `gap_silver_pct`.
It also includes `range`, `bucket_ms`, `from`, `to`, `first_recorded` `enough`, which is `true` when at least 2 buckets have a gap value, `fx_enough`, which is `true` when at least 2 buckets have an exchange rate, and `silver_enough`, which is `true` when at least 2 buckets have the world silver line or the Phú Quý price.

### Charts
Below the price table are two charts, each with a range selector (24 giờ / 7 ngày / 30 ngày / 1 năm / 5 năm):
- **Price chart:** sell prices, with a band showing the SJC buy/sell spread, plus the converted world price.
- **Gap chart:** the gap over time, with a toggle between đồng and %.
- **Exchange-rate chart:** transfer buy and sell, with the spread as a band, and a USD / CHF / JPY switch (kept in the URL as `?fx=`). It has its **own range buttons** (24 giờ / 7 ngày / 30 ngày / 1 năm / 5 năm, kept as `?fxrange=`), independent of the gold charts' range. When both charts use the same range, they share one `/api/history` request. The chart is drawn whenever `fx_enough` is true for its range, even if the gold charts don't have enough data yet.
- **Silver ("Lịch sử giá bạc"):** its own range buttons (`?agrange=`).
  - **Price chart:** Phú Quý's 1-lượng bar as a buy/sell band, plus the converted world silver line.
  - **Gap chart:** has a đồng/% toggle (`?aggap=`). Until there are at least 2 Phú Quý points in the range, the gap chart is replaced by a note. Phú Quý has no history, so domestic silver is recorded only from the time the app runs.

If there isn't enough history for the selected range, the page says so instead of drawing a chart.

### Reset the history
Stop the app, then delete the database files:
```bash
rm data/history.db data/history.db-wal data/history.db-shm
```
On the next start the app creates a new database and imports the committed backfill seed into it (see below). `data/cache.json`, which holds the latest values for the price table, is a separate file.

### Backfill (past prices)
`npm run backfill` fetches past prices for the charted series (Phú Quý silver has no history source and is recorded only live) and saves them to **`seed/history.json.gz`**. This file is committed. The script then imports the seed into `data/history.db`. When the server starts, the process holding the scheduler lock imports the seed too, so a fresh clone has history without fetching anything. A seed is imported only once; the `meta` table records its `generated_at`.

| Series | Source | Resolution |
|---|---|---|
| SJC bar, PNJ ring | PNJ change log (`get-gold-price-history?zone=00&date=YYYYMMDD`, Hồ Chí Minh zone), one request per day | Every intraday price change, about 5 years back |
| World gold (USD/oz) | Yahoo Finance `GC=F` | 5m for the last 7 days, 15m to 60 days, 1h to 1 year, 1 day to 5 years |
| World silver (USD/oz) | Yahoo Finance `SI=F` (COMEX silver futures) | Same as world gold |
| USD/VND | Yahoo Finance `USDVND=X`, scaled to Vietcombank | Same as world gold |
| CHF/VND, JPY/VND | Yahoo Finance `CHFVND=X` / `JPYVND=X`, scaled to Vietcombank. For 5 years, the cross rate `USDVND=X ÷ CHF=X` (`÷ JPY=X`), because the direct pairs return only one daily point | Same as world gold |

- **Range tiers.** The tiers (24h/7d, 30d, 1y, 5y) are fetched independently. If one fails, it is logged (`backfill_tier`) and skipped, and the rest are still saved. A single PNJ day that fails is logged (`backfill_day`) and skipped.
- **Live data always wins.** Seed rows (`origin = 'seed'`) are clipped to the gaps between rows recorded by the scheduler (`origin = 'live'`). Importing a newer seed replaces the old seed rows and never touches live rows.
- **World gold is the COMEX futures price (`GC=F`), not spot.** The two are usually within a few USD/oz. gold-api.com, the live source, has no free history API.
- **Exchange rates are scaled.** Yahoo gives one mid-market rate; for USD it is about 0.8% below Vietcombank's sell rate. Each currency's buy is multiplied by `VCB transfer ÷ Yahoo latest` and its sell by `VCB sell ÷ Yahoo latest` (stored as `fx_ratios` in the seed). Backfilled rates therefore carry Vietcombank's spread, and backfilled gaps line up with live ones. This assumes the spread was constant over time. Vietcombank's own history (`?date=`) can't be used for 5 years because of its rate limit of one request per 5 minutes.
- **Cần Thơ stores are not backfilled.** They have no history and aren't charted.
- **Phú Quý silver is not backfilled.** It has no history endpoint (probed). Its price and the silver gap start when the app starts recording. Only the world silver line goes back 5 years.

Rerun `npm run backfill` to refresh the seed, then commit `seed/history.json.gz`.

### Automatic gap filling (downtime)
When the app was off, the computer slept or a source was down for more than 30 minutes (or 3 refresh intervals, if longer), the charts have a hole. The process holding the scheduler lock fills such holes by itself, in the background, after its first refresh and whenever a series comes back after a pause.

- It uses the same sources as the backfill and only requests what the hole needs: PNJ's change log for the missing days, and Yahoo at 5m (hole began up to 6 days ago), 15m (up to 55 days) or 1h (up to 1 year). Older holes need `npm run backfill`.
- The last recorded price stands until the first fetched change. The last fetched price stands until the app was back (for Yahoo, 3 days at most, to cover weekends).
- If a PNJ day can't be fetched, the PNJ holes touching it stay open rather than hide a price change. Exchange rates are skipped unless the current rates came from Vietcombank, because they are needed for scaling (no extra Vietcombank request is made). Failed holes are retried on the next start or resume.
- Filled rows are stored with `origin = 'seed'` and never touch live rows.
- Phú Quý silver can't be filled. Its chart lines join the recorded prices straight across the hole, and a note on the page says so. Nothing is stored for that period.

### Health check
`GET /health` always returns HTTP 200 while the process is running, even when a price source is down.
- `status` is `ok` when the scheduler is running and every price row is fresh, otherwise `degraded`.
- `scheduler` is `running`, or `standby` if another process holds the lock.
- `sources` gives each source's `last_ok_at`, `last_error`, `last_error_at` and `last_duration_ms`. Fallback sources appear only after they have been called.
- `slots` gives the freshness of each price row.
- `history` gives `last_write_at` and the total `rows`.

### Logs
One JSON object per line, written to stdout. Errors go to stderr.
- `event: "fetch"`: one line per source request, with `source`, `ok`, `duration_ms` and, on failure, `error`.
- `event: "history_fill"`: one line per downtime hole, with `series`, `from`, `to` and the number of `rows` added or, on failure, `error`.
- `slot`: whether each price row is fresh or stale.
- `history`: rows inserted and rows unchanged.
- Also `start`, `shutdown` and `scheduler`.

### One scheduler only
At startup the process takes an exclusive lock on `DATA_DIR/scheduler.lock`. The operating system releases the lock if the process dies.
- A second process using the same data directory serves pages but runs no scheduler and writes no history. It logs `scheduler: standby`.
- `history.db` itself isn't used for locking.

## GitHub Pages

A static version of the page is published to GitHub Pages at **https://phucphan11.github.io/au-watch/**.

- **How it works.** GitHub Pages can't run Node, the scheduler or SQLite. Instead, the visitor's browser fetches current prices straight from PNJ, gold-api.com, Vietcombank and ExchangeRate-API when the page opens, and again every 5 minutes. It reuses the app's own fetchers, conversion and page rendering ([pages/](pages/)).
- **No history.** The charts only exist in the local app (`npm start`).
- **No Swissquote backup.** Swissquote doesn't allow browser requests (no CORS header). If gold-api.com is down, the world row shows "Chưa có dữ liệu".
- **No stale values.** The browser doesn't remember anything between visits, so a failed source shows "Chưa có dữ liệu" rather than its last known value.
- **Load on the sources.** Every visitor's browser calls the sources directly. That's fine for personal or light use.

### Publishing
[.github/workflows/pages.yml](.github/workflows/pages.yml) builds and deploys the site on every push to `main` (and can be run by hand from the Actions tab). It copies `pages/` and the browser-safe modules from `src/` into `_site/`.

One-time setup: on GitHub, open **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.

### Preview locally
```bash
mkdir -p _site/src && cp pages/* _site/ && cp -r src/convert.js src/render.js src/scheduler.js src/fetchers _site/src/
python -m http.server 8080 --directory _site     # then open http://localhost:8080
```
`_site/` is git-ignored.

## Known limitations
- **Silver comes from a single Vietnamese source (Phú Quý, Hà Nội)**, read from the HTML table its own page loads. If the markup changes, the silver table goes stale and the log shows the parse error. There is no domestic silver history before the app started recording.
- **DOJI is not included.** There is no public feed. giavang.doji.vn redirects to a login-gated internal app, and the old XML endpoint returns 404.
- **sjc.com.vn is not used.** The SJC bar price shown is PNJ's price for SJC bars, which can differ from SJC's own quote. sjc.com.vn's robots.txt blocks AI agents, so no SJC fetcher was built and verified in Phase 1.
- **PNJ is a single point of failure for both Vietnamese rows.** If PNJ is down, both rows show their last known values marked "Dữ liệu cũ".
- gold-api.com and Swissquote are free, unofficial feeds with no SLA and no published terms found. open.er-api.com updates once a day.
- PNJ prices are for the Hồ Chí Minh zone (`zone=00`). PNJ's API returns values in units of 10,000 đ, which the app multiplies to get đ/lượng.
- The gap ignores VAT, import costs, fabrication and transport. It is for reference only.
- Backfilled history is an approximation: world gold uses COMEX futures, and USD/VND is Yahoo's mid rate scaled by a single ratio (see Backfill).
- Old history is never deleted. At one row per price change, it grows by a few MB per year.
- There are no alerts or user accounts, and no custom domain, CDN or analytics.
- **Cần Thơ stores are read from their websites, not official APIs.**
  - Minh Vũ's prices are parsed from HTML, and Huy Thanh's from the page's embedded Next.js data.
  - If either site changes its markup, that store's table goes stale and the log shows the parse error.
  - Minh Vũ doesn't state its unit. Per chỉ is inferred from the size of the numbers, and a range check rejects values that don't fit.
  - Minh Vũ updates its table rarely (sometimes once a day), so its gap can lag the market.

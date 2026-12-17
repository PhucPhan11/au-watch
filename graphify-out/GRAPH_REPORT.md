# Graph Report - au-watch  (2026-12-17)

## Corpus Check
- 53 files · ~38,399 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 7 file(s) not represented in the graph (top: .xml 2, .example 1, (none) 1)

## Summary
- 354 nodes · 746 edges · 17 communities (12 shown, 5 thin omitted)
- Extraction: 96% EXTRACTED · 4% INFERRED · 0% AMBIGUOUS · INFERRED: 29 edges (avg confidence: 0.88)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `4fdec3a0`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- Core Price Fetchers
- Can Tho Store Fetchers
- Architecture Concepts (Docs)
- { id, source, parse, fetch }
- Pages Deploy Workflow
- Server Bootstrap & Infra
- backfill.js
- render.js
- Package Manifest
- Browser Charts
- GitHub Pages Entry
- MCP Config
- PNJ Source & Limitations
- Environment Config
- Gia vang tai Can Tho (store price tables)
- { id, source, parse, fetch }
- fill.test.js

## God Nodes (most connected - your core abstractions)
1. `inRange()` - 18 edges
2. `renderPage()` - 18 edges
3. `fillGaps()` - 16 edges
4. `num()` - 15 edges
5. `main()` - 14 edges
6. `renderSilver()` - 12 edges
7. `usdOzToVndLuong()` - 9 edges
8. `gap()` - 9 edges
9. `vndPerChiToLuong()` - 9 edges
10. `logEvent()` - 9 edges

## Surprising Connections (you probably didn't know these)
- `main()` --calls--> `openHistory()`  [EXTRACTED]
  scripts/backfill.js → src/history.js
- `getHealth()` --calls--> `createHandler()`  [EXTRACTED]
  test/health.test.js → src/app.js
- `run()` --calls--> `fillGaps()`  [EXTRACTED]
  test/fill.test.js → src/backfill/fill.js
- `pages.js module script` --references--> `refreshOnce`  [INFERRED]
  pages/index.html → CLAUDE.md
- `pages.js module script` --references--> `renderPage (src/render.js)`  [INFERRED]
  pages/index.html → CLAUDE.md

## Import Cycles
- None detected.

## Hyperedges (group relationships)
- **Can Tho store scraping and parser fixtures** — readme_can_tho_stores, readme_ngoctham_store, readme_minhvu_store, readme_huythanh_store, test_fixtures_minhvu, test_fixtures_huythanh, claude_store_slots [INFERRED 0.85]
- **Core price sources feeding CORE_SLOTS** — readme_pnj_source, readme_goldapi_source, readme_swissquote_source, readme_vietcombank_source, readme_erapi_source, claude_core_slots [INFERRED 0.85]
- **Price history recording and charting flow** — claude_history_snapshots, claude_bucketize, claude_convert_gap_formula, readme_history_api, readme_charts [INFERRED 0.85]

## Communities (17 total, 5 thin omitted)

### Community 0 - "Core Price Fetchers"
Cohesion: 0.08
Nodes (42): fetch(), id, parse(), source, makeGoldApi(), parse(), xag, xau (+34 more)

### Community 1 - "Can Tho Store Fetchers"
Cohesion: 0.09
Nodes (26): fetch(), id, jsonAt(), LABELS, nextPayload(), parse(), source, fetch() (+18 more)

### Community 2 - "Architecture Concepts (Docs)"
Cohesion: 0.18
Nodes (12): au-watch (CLAUDE.md overview), bucketize, src/convert.js gap formula (single source), au-watch README, Price chart and Gap chart, open.er-api.com (USD/VND fallback), Gap calculation (world_vnd_luong, gap, gap_%), gold-api.com XAU/USD (primary world price) (+4 more)

### Community 4 - "Pages Deploy Workflow"
Cohesion: 0.08
Nodes (25): concurrency, cancel-in-progress, group, environment, runs-on, steps, name, url (+17 more)

### Community 5 - "Server Bootstrap & Infra"
Cohesion: 0.10
Nodes (25): ASSETS, createHandler(), createStatus(), healthReport(), createCache(), openHistory(), makeHttp(), acquireSchedulerLock() (+17 more)

### Community 6 - "backfill.js"
Cohesion: 0.12
Nodes (39): DATA_DIR, http, main(), NOW, pnjTier(), ROOT, SEED_FILE, TIERS (+31 more)

### Community 7 - "render.js"
Cohesion: 0.09
Nodes (35): gap(), GRAMS_PER_LUONG, GRAMS_PER_TROY_OZ, mid(), OZ_PER_LUONG, usdOzToVndLuong(), bucketize(), clip() (+27 more)

### Community 8 - "Package Manifest"
Cohesion: 0.14
Nodes (14): dependencies, uplot@1.6.32, description, engines, node, name, private, scripts (+6 more)

### Community 9 - "Browser Charts"
Cohesion: 0.22
Nodes (20): agGapChart(), agMessage(), agPriceChart(), baseOpts(), destroy(), destroyAg(), destroyFx(), draw() (+12 more)

### Community 10 - "GitHub Pages Entry"
Cohesion: 0.47
Nodes (3): http(), main(), memoryCache()

### Community 14 - "Gia vang tai Can Tho (store price tables)"
Cohesion: 0.08
Nodes (25): CORE_SLOTS (vn_sjc, vn_pnj_ring, world_xau, fx_usdvnd), History snapshots table (src/history.js, node:sqlite), logEvent (JSON-per-line logging), Normalized quote {source, code, product, buy, sell, unit, currency, fetched_at}, refreshOnce, renderPage (src/render.js), Server wiring (src/server.js, src/app.js routes), STORE_SLOTS (Can Tho stores, display-only) (+17 more)

### Community 16 - "fill.test.js"
Cohesion: 0.27
Nodes (8): BANK, CLOSE, FROM, http(), quote(), run(), slots(), yahooHttp()

## Knowledge Gaps
- **13 isolated node(s):** `{ id, source, parse, fetch }`, `{ id, source, parse, fetch }`, `PNJ gold price API (SJC bars + plain ring)`, `Environment config (PORT, REFRESH_MINUTES, DATA_DIR, *_URL overrides)`, `logEvent (JSON-per-line logging)` (+8 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 117 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **5 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `inRange()` connect `Core Price Fetchers` to `Can Tho Store Fetchers`, `backfill.js`?**
  _High betweenness centrality (0.014) - this node is a cross-community bridge._
- **What connects `{ id, source, parse, fetch }`, `{ id, source, parse, fetch }`, `PNJ gold price API (SJC bars + plain ring)` to the rest of the system?**
  _13 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Core Price Fetchers` be split into smaller, more focused modules?**
  _Cohesion score 0.07993966817496229 - nodes in this community are weakly interconnected._
- **Why does `renderPage()` connect `render.js` to `Server Bootstrap & Infra`?**
  _High betweenness centrality (0.011) - this node is a cross-community bridge._
- **Should `Can Tho Store Fetchers` be split into smaller, more focused modules?**
  _Cohesion score 0.09269162210338681 - nodes in this community are weakly interconnected._
- **Why does `openHistory()` connect `Server Bootstrap & Infra` to `fill.test.js`, `backfill.js`, `render.js`?**
  _High betweenness centrality (0.010) - this node is a cross-community bridge._
- **Should `Pages Deploy Workflow` be split into smaller, more focused modules?**
  _Cohesion score 0.07692307692307693 - nodes in this community are weakly interconnected._
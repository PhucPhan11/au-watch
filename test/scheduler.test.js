import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createCache } from '../src/cache.js';
import { refreshOnce, startScheduler } from '../src/scheduler.js';
import { renderPage } from '../src/render.js';
import * as pnj from '../src/fetchers/pnj.js';
import * as goldapi from '../src/fetchers/goldapi.js';
import * as swissquote from '../src/fetchers/swissquote.js';
import * as vcb from '../src/fetchers/vcb.js';
import * as erapi from '../src/fetchers/erapi.js';
import * as phuquy from '../src/fetchers/phuquy.js';
import { healthReport, createStatus } from '../src/app.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));

// Fake fetchers built on the real parsers + fixtures. `down` lists sources that fail.
function fakeFetchers(down = new Set(), counts = {}) {
  const make = (mod, file) => ({
    source: mod.source,
    fetch: async () => {
      counts[file] = (counts[file] ?? 0) + 1;
      if (down.has(file)) throw new Error('connect ECONNREFUSED');
      return mod.parse(fixture(`${file}.json`));
    },
  });
  return {
    pnj: make(pnj, 'pnj'),
    goldapi: make(goldapi, 'goldapi'),
    swissquote: make(swissquote, 'swissquote'),
    vcb: make(vcb, 'vcb'),
    erapi: make(erapi, 'erapi'),
    goldapi_xag: make(goldapi.xag, 'goldapi-xag'),
    swissquote_xag: make(swissquote.xag, 'swissquote-xag'),
    phuquy: {
      source: phuquy.source,
      fetch: async () => {
        counts.phuquy = (counts.phuquy ?? 0) + 1;
        if (down.has('phuquy')) throw new Error('connect ECONNREFUSED');
        return phuquy.parse(readFileSync(new URL('./fixtures/phuquy.html', import.meta.url), 'utf8'));
      },
    },
  };
}

test('all slots filled; SJC row comes from PNJ; PNJ fetched once per cycle', async () => {
  const cache = createCache(null);
  const counts = {};
  const slots = await refreshOnce({ cache, http: null, fetchers: fakeFetchers(new Set(), counts) });
  assert.equal(slots.vn_sjc.stale, false);
  assert.equal(slots.vn_sjc.source_used, 'pnj');
  assert.equal(slots.vn_sjc.primary, true);
  assert.equal(slots.vn_sjc.quotes[0].sell, 141_200_000);
  assert.equal(slots.vn_pnj_ring.quotes[0].sell, 139_200_000);
  assert.equal(slots.world_xau.source_used, 'goldapi');
  assert.equal(slots.fx_usdvnd.source_used, 'vcb');
  assert.equal(counts.pnj, 1);
});

test('fx_rates holds USD/CHF/JPY, fx_usdvnd only USD; VCB fetched once per cycle', async () => {
  const counts = {};
  const slots = await refreshOnce({ cache: createCache(null), http: null, fetchers: fakeFetchers(new Set(), counts) });
  assert.deepEqual(slots.fx_usdvnd.quotes.map((q) => q.code), ['USDVND']);
  assert.deepEqual(slots.fx_rates.quotes.map((q) => q.code), ['USDVND', 'CHFVND', 'JPYVND']);
  assert.equal(slots.fx_rates.source_used, 'vcb');
  assert.equal(counts.vcb, 1);
});

test('VCB down → fx_rates falls back to ExchangeRate-API mid rates', async () => {
  const slots = await refreshOnce({ cache: createCache(null), http: null, fetchers: fakeFetchers(new Set(['vcb'])) });
  assert.equal(slots.fx_rates.stale, false);
  assert.equal(slots.fx_rates.source_used, 'erapi');
  assert.equal(slots.fx_rates.quotes.length, 3);
  const html = renderPage(slots);
  assert.match(html, /ExchangeRate-API \(dự phòng\)/);
  assert.match(html, /tỷ giá tham khảo/);
});

test('world primary down → Swissquote fallback, not stale', async () => {
  const cache = createCache(null);
  const slots = await refreshOnce({ cache, http: null, fetchers: fakeFetchers(new Set(['goldapi'])) });
  assert.equal(slots.world_xau.stale, false);
  assert.equal(slots.world_xau.source_used, 'swissquote');
});

test('one source dead → its rows keep last value, flagged stale; others stay fresh; page renders', async () => {
  const cache = createCache(null);
  let t = new Date('2026-11-04T01:00:00Z');
  const now = () => t;
  await refreshOnce({ cache, http: null, fetchers: fakeFetchers(), now });

  t = new Date('2026-11-04T01:10:00Z');
  const slots = await refreshOnce({ cache, http: null, fetchers: fakeFetchers(new Set(['pnj'])), now });

  assert.equal(slots.vn_pnj_ring.stale, true);
  assert.equal(slots.vn_pnj_ring.quotes[0].sell, 139_200_000, 'last known value kept');
  assert.equal(slots.vn_pnj_ring.ok_at, '2026-11-04T01:00:00.000Z');
  assert.match(slots.vn_pnj_ring.last_error, /pnj: connect ECONNREFUSED/);
  assert.equal(slots.world_xau.stale, false);
  assert.equal(slots.world_xau.ok_at, '2026-11-04T01:10:00.000Z');
  assert.equal(slots.fx_usdvnd.stale, false);

  const html = renderPage(slots);
  assert.match(html, /Dữ liệu cũ/);
  assert.match(html, /139\.200\.000/);
  assert.match(html, /Giá vàng thế giới/);
});

test('source dead with no previous value → empty stale slot, page still renders', async () => {
  const cache = createCache(null);
  const slots = await refreshOnce({ cache, http: null, fetchers: fakeFetchers(new Set(['goldapi', 'swissquote'])) });
  assert.equal(slots.world_xau.stale, true);
  assert.deepEqual(slots.world_xau.quotes, []);
  assert.match(renderPage(slots), /Chưa có dữ liệu/);
});

test('silver: world XAG from gold-api, Swissquote fallback; Phú Quý table', async () => {
  const slots = await refreshOnce({ cache: createCache(null), http: null, fetchers: fakeFetchers() });
  assert.equal(slots.world_xag.source_used, 'goldapi_xag');
  assert.equal(slots.world_xag.quotes[0].code, 'XAG');
  assert.equal(slots.vn_silver_pq.quotes.length, 5);
  const fb = await refreshOnce({ cache: createCache(null), http: null, fetchers: fakeFetchers(new Set(['goldapi-xag'])) });
  assert.equal(fb.world_xag.source_used, 'swissquote_xag');
  assert.equal(fb.world_xag.primary, false);
});

test('silver: Phú Quý down → its slot is stale, but /health stays ok and gold is unaffected', async () => {
  const cache = createCache(null);
  await refreshOnce({ cache, http: null, fetchers: fakeFetchers(new Set(['phuquy'])) });
  assert.equal(cache.get('vn_silver_pq').stale, true);
  assert.equal(cache.get('vn_sjc').stale, false);
  const status = createStatus();
  status.scheduler = 'running';
  const report = healthReport({ cache, history: { count: () => 0 }, status });
  assert.equal(report.status, 'ok');
  assert.equal(report.slots.vn_silver_pq.stale, true);
});

test('onRecorded: resumed on the first write and when history reports a pause, not otherwise', async () => {
  const results = [{}, {}, { resumed: ['vn_sjc'] }];
  const seen = [];
  let timer;
  await new Promise((resolve) => {
    timer = startScheduler({
      cache: { get: () => undefined, set() {}, all: () => ({}), save: async () => {} },
      http: async () => { throw new Error('offline'); },
      intervalMs: 5,
      log() {},
      history: { record: () => ({ inserted: 0, touched: 0, ...results[seen.length] }) },
      onRecorded: ({ resumed }) => { seen.push(resumed); if (seen.length === 3) { clearInterval(timer); resolve(); } },
    });
  });
  assert.deepEqual(seen.slice(0, 3), [true, false, true]);
});

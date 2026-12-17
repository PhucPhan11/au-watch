// Downtime gap filling: real history store, stubbed http, no network.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { openHistory } from '../src/history.js';
import { fillGaps } from '../src/backfill/fill.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const FROM = Date.parse('2026-12-10T03:00:00Z'); // Thursday 10:00 in Vietnam
const TO = FROM + 2 * DAY;
const BANK = [
  { code: 'USDVND', buy: 25_900, sell: 26_200 },
  { code: 'CHFVND', buy: 32_000, sell: 33_000 },
  { code: 'JPYVND', buy: 160, sell: 170 },
];

const quote = (key, buy, sell, code) => ({ source: 'test', code, product: key, buy, sell, unit: 'x', currency: 'VND' });
const slots = (at) => Object.fromEntries(Object.entries({
  vn_sjc: [quote('sjc', 138e6, 141e6)],
  vn_pnj_ring: [quote('ring', 136e6, 139e6)],
  world_xau: [quote('xau', 4000, 4000)],
  world_xag: [quote('xag', 50, 50)],
  fx_usdvnd: [quote('usd', 25_900, 26_200)],
  fx_rates: [quote('chf', 32_000, 33_000, 'CHFVND'), quote('jpy', 160, 170, 'JPYVND')],
  vn_silver_pq: [quote('ag', 1.9e6, 2e6, 'PQ_1L')],
}).map(([key, quotes]) => [key, { key, quotes, stale: false, ok_at: new Date(at).toISOString() }]));

let h;
let calls;
beforeEach(() => {
  h = openHistory(':memory:');
  h.record(slots(FROM));
  h.record(slots(TO)); // same prices, two days later
  calls = [];
});
afterEach(() => h.close());

// One SJC/ring change per day at 14:00 Vietnam time.
const http = (failDay) => async (url) => {
  calls.push(url);
  const ymd = /date=(\d{8})/.exec(url)[1];
  if (ymd === failDay) throw new Error('HTTP 500');
  const row = { gia_mua: '139.000', gia_ban: `${142 + Number(ymd.slice(6)) % 10}.000`, updated_at: `${ymd.slice(6)}/${ymd.slice(4, 6)}/${ymd.slice(0, 4)} 14:00:00` };
  return { locations: [{ name: 'TPHCM', gold_type: [{ name: 'SJC', data: [row] }, { name: 'PNJ', data: [row] }] }] };
};
const CLOSE = { 'GC=F': 4100, 'SI=F': 55, 'USDVND=X': 26_000, 'CHFVND=X': 32_500, 'JPYVND=X': 165 };
const yahooHttp = async (url) => {
  calls.push(url);
  const base = CLOSE[decodeURIComponent(/chart\/([^?]+)/.exec(url)[1])];
  const timestamp = [];
  const close = [];
  for (let t = FROM + 5 * HOUR; t <= TO - 5 * HOUR; t += HOUR) { timestamp.push(t / 1000); close.push(base + timestamp.length); }
  return { chart: { result: [{ timestamp, indicators: { quote: [{ close }] } }] } };
};
const run = (opts = {}) => {
  const logs = [];
  return fillGaps({ history: h, http: http(), yahooHttp, bankQuotes: BANK, now: TO, pauseMs: 0, log: (level, event, f) => logs.push({ level, event, ...f }), ...opts })
    .then((r) => ({ ...r, logs }));
};
const gapped = () => Object.keys(h.gaps({ since: 0 })).sort();

test('fills every series with a history source; edges held; second run fetches nothing', async () => {
  assert.equal(gapped().length, 8);
  const r = await run();
  assert.deepEqual([r.filled, r.failed], [7, 0]);
  assert.deepEqual(gapped(), ['vn_silver']); // no source, never invented
  const q = h.query('7d', TO);
  const at = (ts) => q.t.findIndex((t) => t >= ts);
  assert.equal(q.sjc_sell[at(FROM + HOUR)], 141e6); // last known price until the first logged change
  assert.equal(q.sjc_sell[at(FROM + 5 * HOUR)], 142e6); // 10 Dec 14:00 change
  assert.equal(q.sjc_sell.at(-2), 143e6); // 11 Dec change stands until the app is back
  assert.equal(q.sjc_sell.at(-1), 141e6); // live row untouched
  for (let i = at(FROM); i < q.t.length; i++) {
    for (const k of ['sjc_sell', 'ring_sell', 'world_vnd_luong', 'usd_sell', 'chf_sell', 'jpy_sell', 'world_xag_vnd_luong']) {
      assert.notEqual(q[k][i], null, `${k} at ${i}`);
    }
  }
  assert.ok(q.usd_sell.at(-2) > q.usd_buy.at(-2)); // carries the bank spread

  calls.length = 0;
  const again = await run();
  assert.deepEqual([again.filled, calls.length], [0, 0]);
});

test('each PNJ day and Yahoo symbol is requested once', async () => {
  await run();
  assert.equal(calls.length, new Set(calls).size);
  assert.equal(calls.length, 3 + 5);
});

test('a failed PNJ day leaves both PNJ holes for a retry, others are filled', async () => {
  const r = await run({ http: http('20261211') });
  assert.deepEqual(gapped(), ['vn_pnj_ring', 'vn_silver', 'vn_sjc']);
  assert.match(r.logs.find((l) => l.series === 'vn_sjc').error, /20261211/);
  await run();
  assert.deepEqual(gapped(), ['vn_silver']);
});

test('without fresh Vietcombank rates only FX is skipped', async () => {
  await run({ bankQuotes: null });
  assert.deepEqual(gapped(), ['fx_chfvnd', 'fx_jpyvnd', 'fx_usdvnd', 'vn_silver']);
});

test('Yahoo down: metals and FX fail independently of PNJ', async () => {
  const r = await run({ yahooHttp: async () => { throw new Error('HTTP 429'); } });
  assert.deepEqual([r.filled, r.failed], [2, 5]);
});

test('Yahoo data ending long before the gap end is held for 3 days at most', async () => {
  h.record(slots(TO + 10 * DAY));
  await run({ now: TO + 10 * DAY });
  const g = h.gaps({ since: 0 }).world_xau;
  assert.equal(g.length, 1);
  assert.equal(g[0].from, TO - 5 * HOUR + 3 * DAY);
});

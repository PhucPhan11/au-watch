// One-off history backfill: fetches past prices for the charted series (gold, world silver, USD/CHF/JPY rates), writes the committed
// seed (seed/history.json.gz) and imports it into DATA_DIR/history.db.
// Each range tier (5y, 1y, 30d, 7d/24h) is fetched independently; a tier that fails is skipped.
// Usage: npm run backfill
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeHttp } from '../src/http.js';
import { logEvent } from '../src/scheduler.js';
import { openHistory } from '../src/history.js';
import * as vcb from '../src/fetchers/vcb.js';
import { META as PNJ_META } from '../src/backfill/pnj.js';
import { fetchChart } from '../src/backfill/yahoo.js';
import { mergeTiers, toChangeRows, vnDays } from '../src/backfill/build.js';
import {
  METALS, FX, YAHOO_UA, metalInfo, metalQuotes, fxInfo, fxRatio, fxQuotes, fetchPnjDays, fetchFx,
} from '../src/backfill/sources.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DATA_DIR = resolve(process.env.DATA_DIR || join(ROOT, 'data'));
const SEED_FILE = join(ROOT, 'seed', 'history.json.gz');
const DAY = 86_400_000;
const NOW = Date.now();

// Finest → coarsest. Yahoo serves 5m only for recent days, 15m ≤ 60d, 1h ≤ 730d.
const TIERS = [
  { name: '7d/24h', yahoo: ['7d', '5m'], pnjDays: [0, 7] },
  { name: '30d', yahoo: ['60d', '15m'], pnjDays: [7, 30] },
  { name: '1y', yahoo: ['1y', '1h'], pnjDays: [30, 365] },
  { name: '5y', yahoo: ['5y', '1d'], pnjDays: [365, 5 * 365 + 1] },
];

const http = makeHttp({ userAgent: process.env.USER_AGENT || 'au-watch/0.1', timeoutMs: 20_000 });
const yahooHttp = makeHttp({ userAgent: YAHOO_UA, timeoutMs: 20_000 });

async function pnjTier(tier) {
  const [nearDays, farDays] = tier.pnjDays;
  const newest = vnDays(NOW - nearDays * DAY, NOW - nearDays * DAY)[0];
  const days = vnDays(NOW - farDays * DAY, NOW - nearDays * DAY).filter((d) => nearDays === 0 || d !== newest);
  const { failed, ...out } = await fetchPnjDays(http, days);
  if (failed.length === days.length) throw new Error(`all ${days.length} PNJ days failed`);
  return { ...out, days: days.length, failed: failed.length };
}

/** Today's VCB quotes (transfer buy, sell): fresh call, else the last cached table. */
async function vcbQuotes() {
  let quotes = null;
  try {
    quotes = await vcb.fetch(http);
  } catch (err) {
    logEvent('error', 'backfill_fx_ratio', { source: 'vcb', error: err.message });
    const cacheFile = join(DATA_DIR, 'cache.json');
    if (existsSync(cacheFile)) {
      const c = JSON.parse(readFileSync(cacheFile, 'utf8'));
      const slots = c.slots ?? c;
      if (slots.fx_rates?.source_used === 'vcb') quotes = slots.fx_rates.quotes;
    }
  }
  if (!quotes) throw new Error('no Vietcombank rates available to scale Yahoo rates');
  return quotes;
}

async function main() {
  // per-series lists of tiers, finest first
  const series = Object.fromEntries(['vn_sjc', 'vn_pnj_ring', ...Object.keys(METALS), ...FX.map((f) => f.key)].map((k) => [k, []]));

  for (const tier of TIERS) {
    const status = { tier: tier.name };
    try {
      const p = await pnjTier(tier);
      series.vn_sjc.push(p.vn_sjc);
      series.vn_pnj_ring.push(p.vn_pnj_ring);
      status.pnj = `ok (${p.days - p.failed}/${p.days} days)`;
    } catch (err) {
      status.pnj = `skipped: ${err.message}`;
    }
    for (const [key, m] of Object.entries(METALS)) {
      try {
        series[key].push(await fetchChart(yahooHttp, m.symbol, ...tier.yahoo));
        status[key] = `ok (${series[key].at(-1).length} points @${tier.yahoo[1]})`;
      } catch (err) {
        series[key].push([]);
        status[key] = `skipped: ${err.message}`;
      }
    }
    for (const fx of FX) {
      try {
        const { points, via } = await fetchFx(yahooHttp, fx, tier.yahoo, series.fx_usdvnd.at(-1));
        series[fx.key].push(points);
        status[fx.key] = `ok (${points.length} points @${tier.yahoo[1]}${via === fx.direct ? '' : `, ${via}`})`;
      } catch (err) {
        series[fx.key].push([]);
        status[fx.key] = `skipped: ${err.message}`;
      }
    }
    logEvent(Object.values(status).some((v) => String(v).startsWith('skipped')) ? 'error' : 'info', 'backfill_tier', status);
  }

  // PNJ tiers cover disjoint day windows, so merging is a plain concatenation.
  const merged = Object.fromEntries(Object.entries(series).map(([k, tiers]) => [k, k.startsWith('vn_') ? tiers.flat() : mergeTiers(tiers)]));

  const seed = { version: 2, generated_at: new Date(NOW).toISOString(), fx_ratios: {}, series: {} };
  for (const key of ['vn_sjc', 'vn_pnj_ring']) {
    if (merged[key].length) seed.series[key] = { ...PNJ_META[key], rows: toChangeRows(merged[key]) };
  }
  for (const [key, m] of Object.entries(METALS)) {
    if (!merged[key].length) continue;
    seed.series[key] = { ...metalInfo(m), rows: toChangeRows(metalQuotes(m, merged[key])) };
  }
  let bank = null;
  try {
    bank = await vcbQuotes();
  } catch (err) {
    logEvent('error', 'backfill_series', { series: 'fx_*', state: 'skipped', error: err.message });
  }
  for (const fx of FX) {
    const points = merged[fx.key];
    const ratio = points.length ? fxRatio(bank, fx.ccy, points.at(-1).close) : null;
    if (!ratio) continue;
    seed.fx_ratios[fx.ccy] = ratio;
    seed.series[fx.key] = { ...fxInfo(fx), rows: toChangeRows(fxQuotes(fx, points, ratio)) };
  }
  if (Object.keys(seed.series).length === 0) throw new Error('nothing fetched; seed not written');

  mkdirSync(dirname(SEED_FILE), { recursive: true });
  const gz = gzipSync(JSON.stringify(seed), { level: 9 });
  writeFileSync(SEED_FILE, gz);
  const rows = Object.fromEntries(Object.entries(seed.series).map(([k, s]) => [k, s.rows.length]));
  logEvent('info', 'backfill_seed', { file: SEED_FILE, bytes: gz.length, fx_ratios: seed.fx_ratios, rows });

  const history = openHistory(join(DATA_DIR, 'history.db'));
  try {
    logEvent('info', 'backfill_import', history.importSeed(SEED_FILE));
  } finally {
    history.close();
  }
}

main().catch((err) => {
  logEvent('error', 'backfill', { error: err.message });
  process.exit(1);
});

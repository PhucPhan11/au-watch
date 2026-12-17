// Where past prices come from, shared by scripts/backfill.js (full seed) and fill.js (downtime gaps).
import * as pnjHistory from './pnj.js';
import { fetchChart } from './yahoo.js';
import { closeToQuotes, crossRate } from './build.js';
import { logEvent } from '../scheduler.js';

// Yahoo rejects unknown clients; use a browser-like UA for those calls only.
export const YAHOO_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';

// World metal prices (USD/oz): COMEX futures. Vietnamese silver (Phú Quý) has no history source.
export const METALS = {
  world_xau: { symbol: 'GC=F', product: 'XAU/USD', digits: 2 },
  world_xag: { symbol: 'SI=F', product: 'XAG/USD', digits: 3 },
};

export const FX = [
  { ccy: 'USD', key: 'fx_usdvnd', direct: 'USDVND=X', cross: null, digits: 0 },
  { ccy: 'CHF', key: 'fx_chfvnd', direct: 'CHFVND=X', cross: 'CHF=X', digits: 0 },
  { ccy: 'JPY', key: 'fx_jpyvnd', direct: 'JPYVND=X', cross: 'JPY=X', digits: 2 },
];
const MIN_POINTS = 10; // Yahoo returns a single point for CHFVND=X / JPYVND=X at 5y@1d

export const metalInfo = (m) => ({
  source: `Yahoo Finance (COMEX ${m.symbol})`, product: m.product, unit: 'oz', currency: 'USD',
});
export const metalQuotes = (m, points) => closeToQuotes(points, { digits: m.digits });

export const fxInfo = (fx) => ({
  source: 'Yahoo Finance (scaled to Vietcombank)', product: `${fx.ccy}/VND (bán ra)`, unit: fx.ccy, currency: 'VND',
});

/** Yahoo rates are mid-market; scale buy/sell separately so history carries VCB's spread. */
export function fxRatio(bankQuotes, ccy, latestClose) {
  const q = bankQuotes?.find((x) => x.code === `${ccy}VND`);
  if (!q?.buy || !q?.sell) return null;
  const r = (v) => Math.round((v / latestClose) * 1e6) / 1e6;
  return { buy: r(q.buy), sell: r(q.sell) };
}
export const fxQuotes = (fx, points, ratio) =>
  closeToQuotes(points, { buyRatio: ratio.buy, sellRatio: ratio.sell, digits: fx.digits });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pool(items, size, pauseMs, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (next < items.length) {
      await fn(items[next++]);
      await sleep(pauseMs);
    }
  }));
}

/** PNJ change log for several days ('YYYYMMDD'). Failed days are logged and listed in `failed`. */
export async function fetchPnjDays(http, days, { log = logEvent, pauseMs = 150 } = {}) {
  const out = { vn_sjc: [], vn_pnj_ring: [], failed: [] };
  await pool(days, 3, pauseMs, async (ymd) => {
    try {
      const day = await pnjHistory.fetchDay(http, ymd, {
        onReject: (err, row) => log('error', 'backfill_row', { source: 'pnj', date: ymd, error: err.message, row }),
      });
      out.vn_sjc.push(...day.vn_sjc);
      out.vn_pnj_ring.push(...day.vn_pnj_ring);
    } catch (err) {
      out.failed.push(ymd);
      log('error', 'backfill_day', { source: 'pnj', date: ymd, error: err.message });
    }
  });
  out.vn_sjc.sort((a, b) => a.ts - b.ts);
  out.vn_pnj_ring.sort((a, b) => a.ts - b.ts);
  return out;
}

/**
 * Yahoo points for one currency: the direct VND pair, or USDVND ÷ USD/XXX when that pair is too thin.
 * `yahoo` is [range, interval].
 */
export async function fetchFx(http, fx, yahoo, usdPoints) {
  let direct = [];
  try {
    direct = await fetchChart(http, fx.direct, ...yahoo);
  } catch (err) {
    if (!fx.cross) throw err;
  }
  if (direct.length >= MIN_POINTS || !fx.cross) return { points: direct, via: fx.direct };
  if (!usdPoints?.length) throw new Error(`${fx.direct} too thin and no USDVND=X points for a cross rate`);
  const points = crossRate(usdPoints, await fetchChart(http, fx.cross, ...yahoo));
  if (points.length < MIN_POINTS) throw new Error(`cross rate via ${fx.cross} too thin (${points.length} points)`);
  return { points, via: `USDVND=X ÷ ${fx.cross}` };
}

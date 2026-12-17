// Fills history holes left while the app wasn't running, from the same sources as the backfill.
// Holes come from history.gaps(); each is filled only between the rows on either side of it.
// Phú Quý silver (vn_silver) has no history source and is never filled.
import { META as PNJ_META } from './pnj.js';
import { fetchChart } from './yahoo.js';
import { toChangeRows, vnDays } from './build.js';
import { METALS, FX, metalInfo, metalQuotes, fxInfo, fxRatio, fxQuotes, fetchPnjDays, fetchFx } from './sources.js';
import { logEvent } from '../scheduler.js';

const DAY = 86_400_000;
const LOOKBACK = 365 * DAY;
const YAHOO_HOLD = 3 * DAY; // a last price may stand this long (weekend, holiday, delayed feed)
const PNJ_SILENT_MAX = 10 * DAY; // no PNJ change for longer than this (Tết included) = broken source

/** Finest Yahoo [range, interval] that still reaches back `age` ms. */
function yahooFor(age) {
  if (age <= 6 * DAY) return ['7d', '5m'];
  if (age <= 55 * DAY) return ['60d', '15m'];
  return ['1y', '1h'];
}

/**
 * Rows for one gap: the price before the gap stands until the first fetched change, and the last
 * one stands until `holdTo`, so no sliver is left to refetch on the next start.
 */
export function gapRows(gap, points, holdTo = gap.to) {
  const inside = points.filter((p) => p.ts > gap.from && p.ts < gap.to);
  const rows = toChangeRows([{ ts: gap.from, buy: gap.prev.buy, sell: gap.prev.sell }, ...inside]);
  const last = rows.at(-1);
  last[1] = Math.max(last[1], Math.min(gap.to, holdTo));
  return rows;
}

/** `bankQuotes`: fresh Vietcombank quotes used to scale FX, or null to skip FX. Never throws. */
export async function fillGaps({ history, http, yahooHttp, bankQuotes = null, now = Date.now(), log = logEvent, pauseMs }) {
  const gaps = history.gaps({ since: now - LOOKBACK });
  const result = { filled: 0, failed: 0 };

  async function fill(series, info, rowsFor) {
    for (const gap of gaps[series] ?? []) {
      const at = { series, from: new Date(gap.from).toISOString(), to: new Date(gap.to).toISOString() };
      try {
        const rows = history.fillGap(series, info, gap, await rowsFor(gap));
        result.filled++;
        log('info', 'history_fill', { ...at, rows });
      } catch (err) {
        result.failed++;
        log('error', 'history_fill', { ...at, error: err.message });
      }
    }
  }

  const pnjKeys = Object.keys(PNJ_META);
  const daysOf = (gap) => vnDays(gap.from, gap.to);
  const days = [...new Set(pnjKeys.flatMap((k) => (gaps[k] ?? []).flatMap(daysOf)))];
  if (days.length) {
    const pnj = await fetchPnjDays(http, days, { log, pauseMs });
    for (const key of pnjKeys) {
      await fill(key, PNJ_META[key], (gap) => {
        // The log lists changes, so a missing day could hide one: leave the hole for a later retry.
        const missing = daysOf(gap).filter((d) => pnj.failed.includes(d));
        if (missing.length) throw new Error(`PNJ days failed: ${missing.join(', ')}`);
        if (gap.to - gap.from > PNJ_SILENT_MAX && !pnj[key].some((p) => p.ts > gap.from && p.ts < gap.to)) {
          throw new Error('PNJ lists no price change for the whole gap');
        }
        return gapRows(gap, pnj[key]);
      });
    }
  }

  // Each symbol/resolution is requested once, also when several gaps or currencies need it.
  const memo = new Map();
  const once = (key, fn) => {
    if (!memo.has(key)) memo.set(key, fn());
    return memo.get(key);
  };
  const yahooRows = (gap, points, quotes) => {
    const last = points.filter((p) => p.ts <= gap.to).at(-1);
    if (!last || last.ts + YAHOO_HOLD <= gap.from) throw new Error('Yahoo has no data for this gap');
    return gapRows(gap, quotes, last.ts + YAHOO_HOLD);
  };

  for (const [key, m] of Object.entries(METALS)) {
    await fill(key, metalInfo(m), async (gap) => {
      const range = yahooFor(now - gap.from);
      const points = await once(`${m.symbol} ${range}`, () => fetchChart(yahooHttp, m.symbol, ...range));
      return yahooRows(gap, points, metalQuotes(m, points));
    });
  }
  const fxPoints = (fx, range) => once(`${fx.key} ${range}`, async () => {
    const usd = fx.cross ? await fxPoints(FX[0], range).catch(() => null) : null;
    return (await fetchFx(yahooHttp, fx, range, usd)).points;
  });
  for (const fx of FX) {
    await fill(fx.key, fxInfo(fx), async (gap) => {
      if (!bankQuotes) throw new Error('no fresh Vietcombank rates to scale Yahoo rates');
      const points = await fxPoints(fx, yahooFor(now - gap.from));
      const ratio = fxRatio(bankQuotes, fx.ccy, points.at(-1).close);
      if (!ratio) throw new Error(`no Vietcombank ${fx.ccy} rate`);
      return yahooRows(gap, points, fxQuotes(fx, points, ratio));
    });
  }
  return result;
}

// Refresh loop. Each slot tries its sources in order (primary → fallback); if all fail it
// keeps its last known quotes and is marked stale. Slots are independent of each other.
import * as pnj from './fetchers/pnj.js';
import * as goldapi from './fetchers/goldapi.js';
import * as swissquote from './fetchers/swissquote.js';
import * as vcb from './fetchers/vcb.js';
import * as erapi from './fetchers/erapi.js';
import * as ngoctham from './fetchers/ngoctham.js';
import * as minhvu from './fetchers/minhvu.js';
import * as huythanh from './fetchers/huythanh.js';
import * as phuquy from './fetchers/phuquy.js';

export const FETCHERS = {
  pnj, goldapi, swissquote, vcb, erapi, ngoctham, minhvu, huythanh, phuquy,
  goldapi_xag: goldapi.xag, swissquote_xag: swissquote.xag,
};

const byCode = (code) => (quotes) => quotes.filter((q) => q.code === code);
const first = (quotes) => quotes.slice(0, 1);
const all = (quotes) => quotes;
const FX_CODES = ['USDVND', 'CHFVND', 'JPYVND'];
const fxCodes = (quotes) => FX_CODES.flatMap((c) => quotes.filter((q) => q.code === c));

/** Cần Thơ store slots: one slot per store holding its whole price list. */
export const STORE_SLOTS = [
  { key: 'cantho_ngoctham', sources: [{ fetcher: 'ngoctham', pick: all }] },
  { key: 'cantho_minhvu', sources: [{ fetcher: 'minhvu', pick: all }] },
  { key: 'cantho_huythanh', sources: [{ fetcher: 'huythanh', pick: all }] },
];

export const CORE_SLOTS = [
  // SJC bars come from PNJ's price list (sjc.com.vn's robots.txt blocks AI agents; not used).
  { key: 'vn_sjc', sources: [{ fetcher: 'pnj', pick: byCode('SJC') }] },
  { key: 'vn_pnj_ring', sources: [{ fetcher: 'pnj', pick: byCode('N24K') }] },
  { key: 'world_xau', sources: [{ fetcher: 'goldapi', pick: first }, { fetcher: 'swissquote', pick: first }] },
  { key: 'fx_usdvnd', sources: [{ fetcher: 'vcb', pick: byCode('USDVND') }, { fetcher: 'erapi', pick: byCode('USDVND') }] },
];

/** Exchange-rate table (USD, CHF, JPY → VND): display-only, shares the VCB/erapi calls with fx_usdvnd. */
export const FX_SLOTS = [
  { key: 'fx_rates', sources: [{ fetcher: 'vcb', pick: fxCodes }, { fetcher: 'erapi', pick: fxCodes }] },
];

/** Silver: world XAG (gold-api → Swissquote) and Phú Quý's table. Recorded in history, not in /health. */
export const SILVER_SLOTS = [
  { key: 'world_xag', sources: [{ fetcher: 'goldapi_xag', pick: first }, { fetcher: 'swissquote_xag', pick: first }] },
  { key: 'vn_silver_pq', sources: [{ fetcher: 'phuquy', pick: all }] },
];

export const SLOTS = [...CORE_SLOTS, ...FX_SLOTS, ...SILVER_SLOTS, ...STORE_SLOTS];

export async function refreshOnce({ cache, http, fetchers = FETCHERS, slots = SLOTS, now = () => new Date(), onFetch = null }) {
  // Each source is requested at most once per cycle, even if several slots use it.
  const calls = new Map();
  const report = (event) => {
    try { onFetch?.(event); } catch { /* observers must not break a refresh */ }
  };
  const call = (fid) => {
    if (!calls.has(fid)) {
      const started = Date.now();
      const p = Promise.resolve().then(() => fetchers[fid].fetch(http));
      p.then(
        () => report({ source: fid, ok: true, duration_ms: Date.now() - started }),
        (err) => report({ source: fid, ok: false, duration_ms: Date.now() - started, error: err.message }),
      );
      calls.set(fid, p);
    }
    return calls.get(fid);
  };

  await Promise.allSettled(slots.map(async (slot) => {
    const errors = [];
    for (const { fetcher, pick } of slot.sources) {
      try {
        const quotes = pick(await call(fetcher));
        if (quotes.length === 0) throw new Error('product not found in response');
        cache.set(slot.key, {
          key: slot.key, quotes, source_used: fetcher, primary: fetcher === slot.sources[0].fetcher,
          ok_at: now().toISOString(), last_error: null, stale: false,
        });
        return;
      } catch (err) {
        errors.push(`${fetcher}: ${err.message}`);
      }
    }
    const prev = cache.get(slot.key);
    cache.set(slot.key, {
      key: slot.key, quotes: prev?.quotes ?? [], source_used: prev?.source_used ?? null,
      primary: prev?.primary ?? false, ok_at: prev?.ok_at ?? null,
      last_error: errors.join('; '), stale: true,
    });
  }));
  return cache.all();
}

/** One JSON object per line on stdout (errors on stderr). */
export function logEvent(level, event, fields = {}) {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, event, ...fields });
  (level === 'error' ? console.error : console.log)(line);
}

/**
 * `onRecorded({ slots, resumed })` runs after each history write; `resumed` is true on the first write
 * of this process and whenever a series comes back after a pause (sleep, source outage).
 */
export function startScheduler({ cache, http, intervalMs, history = null, status = null, log = logEvent, onRecorded = null }) {
  let first = true;
  const onFetch = (e) => {
    status?.recordFetch(e);
    log(e.ok ? 'info' : 'error', 'fetch', e);
  };
  const tick = async () => {
    const slots = await refreshOnce({ cache, http, onFetch });
    for (const s of Object.values(slots)) {
      log(s.stale ? 'error' : 'info', 'slot', {
        slot: s.key, stale: s.stale, source_used: s.source_used, ...(s.stale ? { error: s.last_error } : {}),
      });
    }
    if (history) {
      try {
        const { inserted, touched, resumed } = history.record(slots);
        status?.recordHistoryWrite();
        log('info', 'history', { inserted, unchanged: touched });
        onRecorded?.({ slots, resumed: first || resumed != null });
        first = false;
      } catch (err) {
        log('error', 'history', { error: err.message });
      }
    }
    await cache.save().catch((err) => log('error', 'cache', { error: err.message }));
  };
  tick();
  return setInterval(tick, intervalMs);
}

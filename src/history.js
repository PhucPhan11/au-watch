// Price history in SQLite (built-in node:sqlite).
// One row per (series, value change). Unchanged values only advance `seen_until`, so
// "price unchanged" (line continues) stays distinct from "app not running" (chart gap).
// World price and gap are derived per bucket at query time from convert.js.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { dirname } from 'node:path';
import { mid, usdOzToVndLuong, gap } from './convert.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const RANGES = {
  '24h': { span: DAY, bucket: 10 * MIN },
  '7d': { span: 7 * DAY, bucket: HOUR },
  '30d': { span: 30 * DAY, bucket: DAY },
  '1y': { span: 365 * DAY, bucket: DAY },
  '5y': { span: 5 * 365 * DAY, bucket: DAY },
};

// Charted series → where the scheduler's slots hold them (code picks one quote of a multi-quote slot).
export const SERIES_FROM = {
  vn_sjc: { slot: 'vn_sjc' },
  vn_pnj_ring: { slot: 'vn_pnj_ring' },
  world_xau: { slot: 'world_xau' },
  fx_usdvnd: { slot: 'fx_usdvnd' },
  fx_chfvnd: { slot: 'fx_rates', code: 'CHFVND' },
  fx_jpyvnd: { slot: 'fx_rates', code: 'JPYVND' },
  vn_silver: { slot: 'vn_silver_pq', code: 'PQ_1L' },
  world_xag: { slot: 'world_xag' },
};
const SERIES = Object.keys(SERIES_FROM);

export function openHistory(file, { graceMs = 10 * MIN } = {}) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  // Shortest pause between observations that counts as "app not running" (or source down).
  const gapMs = Math.max(30 * MIN, 3 * graceMs);
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS snapshots (
      id INTEGER PRIMARY KEY,
      series TEXT NOT NULL,
      source TEXT NOT NULL,
      product TEXT NOT NULL,
      ts INTEGER NOT NULL,
      seen_until INTEGER NOT NULL,
      buy REAL NOT NULL,
      sell REAL NOT NULL,
      unit TEXT NOT NULL,
      currency TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS snapshots_series_ts ON snapshots(series, ts);
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  // origin: 'live' (recorded by the scheduler) or 'seed' (imported backfill, replaceable).
  if (!db.prepare('PRAGMA table_info(snapshots)').all().some((c) => c.name === 'origin')) {
    db.exec("ALTER TABLE snapshots ADD COLUMN origin TEXT NOT NULL DEFAULT 'live'");
  }

  const latest = db.prepare('SELECT id, seen_until, buy, sell, origin FROM snapshots WHERE series = ? ORDER BY ts DESC, id DESC LIMIT 1');
  const insert = db.prepare(`INSERT INTO snapshots (series, source, product, ts, seen_until, buy, sell, unit, currency)
                             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const touch = db.prepare('UPDATE snapshots SET seen_until = ? WHERE id = ? AND seen_until < ?');
  const inRange = db.prepare(`SELECT series, ts, seen_until, buy, sell FROM snapshots
                              WHERE ts <= ? AND seen_until + ? >= ? ORDER BY series, ts, id`);
  const firstTs = db.prepare('SELECT MIN(ts) AS t FROM snapshots');
  const countRows = db.prepare('SELECT COUNT(*) AS n FROM snapshots');
  const liveSpans = db.prepare(`SELECT ts, seen_until FROM snapshots WHERE series = ? AND origin = 'live' ORDER BY ts`);
  const spansSince = db.prepare('SELECT ts, seen_until, buy, sell FROM snapshots WHERE series = ? AND seen_until >= ? ORDER BY ts, id');
  const insertSeed = db.prepare(`INSERT INTO snapshots (series, source, product, ts, seen_until, buy, sell, unit, currency, origin)
                                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'seed')`);
  const getMeta = db.prepare('SELECT value FROM meta WHERE key = ?');
  const setMeta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');

  /** Insert seed rows clipped to the gaps between live rows (live data always wins). */
  function importRows(series, info, rows) {
    const live = liveSpans.all(series);
    let inserted = 0;
    for (const [ts, until, buy, sell] of rows) {
      for (const [a, b] of clip(ts, until, live)) {
        insertSeed.run(series, info.source, info.product, a, b, buy, sell, info.unit, info.currency);
        inserted++;
      }
    }
    return inserted;
  }

  return {
    /** Total stored rows (for /health). */
    count() { return countRows.get().n; },

    /**
     * Save fresh slots. Stale/failed slots are skipped. Returns counts, plus `resumed` (series that
     * were not observed for longer than the gap threshold) when there are any.
     */
    record(slots) {
      let inserted = 0;
      let touched = 0;
      const resumed = [];
      db.exec('BEGIN');
      try {
        for (const [series, from] of Object.entries(SERIES_FROM)) {
          const slot = slots[from.slot];
          const q = from.code ? slot?.quotes?.find((x) => x.code === from.code) : slot?.quotes?.[0];
          if (!slot || slot.stale || !q || !slot.ok_at || q.buy == null || q.sell == null) continue;
          const ts = Date.parse(slot.ok_at);
          const last = latest.get(series);
          const paused = last != null && ts - last.seen_until > gapMs;
          if (paused) resumed.push(series);
          // After a pause start a new row even if the price is the same: it may have moved meanwhile.
          // Never extend a seed row: it would be dropped when a newer seed is imported.
          if (last && !paused && last.origin === 'live' && last.buy === q.buy && last.sell === q.sell) {
            touch.run(ts, last.id, ts);
            touched++;
          } else {
            insert.run(series, q.source, q.product, ts, ts, q.buy, q.sell, q.unit, q.currency);
            inserted++;
          }
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return { inserted, touched, ...(resumed.length ? { resumed } : {}) };
    },

    /**
     * Holes longer than the gap threshold, per series, that begin after `since` (ms):
     * { series: [{ from, to, prev }] } with `prev` the { buy, sell } seen last before the hole.
     */
    gaps({ since }) {
      const out = {};
      for (const series of SERIES) {
        let prev = null;
        for (const row of spansSince.all(series, since)) {
          if (prev && row.ts - prev.seen_until > gapMs) {
            (out[series] ??= []).push({ from: prev.seen_until, to: row.ts, prev: { buy: prev.buy, sell: prev.sell } });
          }
          if (!prev || row.seen_until >= prev.seen_until) prev = row;
        }
      }
      return out;
    },

    /** Insert fetched rows [ts, seen_until, buy, sell] strictly inside one gap, as seed rows. Returns the count. */
    fillGap(series, info, { from, to }, rows) {
      const inside = rows
        .map(([ts, until, buy, sell]) => [Math.max(ts, from + 1), Math.min(until, to - 1), buy, sell])
        .filter(([ts, until]) => ts <= until);
      db.exec('BEGIN');
      try {
        const n = importRows(series, info, inside);
        db.exec('COMMIT');
        return n;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },

    /** Downsampled history for a named range ending at `now` (ms). */
    query(range, now = Date.now()) {
      const r = RANGES[range];
      if (!r) throw new RangeError(`Unknown range: ${range}`);
      const to = now;
      const from = to - r.span;
      const rows = inRange.all(to, graceMs, from);
      const first = firstTs.get().t;
      return { range, ...bucketize(rows, { from, to, bucketMs: r.bucket, graceMs }), first_recorded: first ?? null };
    },

    /**
     * Import a backfill seed (gzipped JSON from scripts/backfill.js). Replaces earlier seed rows,
     * never touches live rows. Skipped when the file is missing or this seed was already imported.
     */
    importSeed(file) {
      if (!existsSync(file)) return { imported: false, reason: 'missing' };
      const seed = JSON.parse(gunzipSync(readFileSync(file)).toString('utf8'));
      if (!seed?.generated_at || typeof seed.series !== 'object') throw new Error('Invalid history seed');
      if (getMeta.get('seed_generated_at')?.value === seed.generated_at) return { imported: false, reason: 'already imported' };
      const counts = {};
      db.exec('BEGIN');
      try {
        db.exec("DELETE FROM snapshots WHERE origin = 'seed'");
        for (const [series, s] of Object.entries(seed.series)) {
          if (!SERIES.includes(series)) continue;
          counts[series] = importRows(series, s, s.rows ?? []);
        }
        setMeta.run('seed_generated_at', seed.generated_at);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return { imported: true, generated_at: seed.generated_at, rows: counts };
    },

    close() { db.close(); },
  };
}

/** Parts of [from, to] not covered by `spans` ([{ts, seen_until}] sorted by ts). Pure. */
export function clip(from, to, spans) {
  const out = [];
  let start = from;
  for (const { ts, seen_until: end } of spans) {
    if (end < start) continue;
    if (ts > to) break;
    if (ts > start) out.push([start, Math.min(to, ts - 1)]);
    start = Math.max(start, end + 1);
    if (start > to) return out;
  }
  if (start <= to) out.push([start, to]);
  return out;
}

/**
 * Pure downsampling. For each bucket, each series takes its latest row that started before the
 * bucket end and was still valid (seen_until + grace) at the bucket start; otherwise null.
 */
export function bucketize(rows, { from, to, bucketMs, graceMs }) {
  const n = Math.ceil((to - from) / bucketMs);
  const bySeries = Object.fromEntries(SERIES.map((s) => [s, []]));
  for (const row of rows) bySeries[row.series]?.push(row);

  const t = [];
  const pick = Object.fromEntries(SERIES.map((s) => [s, []]));
  const ptr = Object.fromEntries(SERIES.map((s) => [s, -1]));
  for (let i = 0; i < n; i++) {
    const end = to - (n - 1 - i) * bucketMs;
    const start = end - bucketMs;
    t.push(end);
    for (const s of SERIES) {
      const list = bySeries[s];
      while (ptr[s] + 1 < list.length && list[ptr[s] + 1].ts <= end) ptr[s]++;
      const row = list[ptr[s]];
      pick[s].push(row && row.seen_until + graceMs >= start ? row : null);
    }
  }

  const out = {
    bucket_ms: bucketMs, from, to, t,
    sjc_buy: [], sjc_sell: [], ring_sell: [], world_vnd_luong: [],
    gap_sjc_abs: [], gap_sjc_pct: [], gap_ring_abs: [], gap_ring_pct: [],
    usd_buy: [], usd_sell: [], chf_buy: [], chf_sell: [], jpy_buy: [], jpy_sell: [],
    silver_buy: [], silver_sell: [], world_xag_vnd_luong: [], gap_silver_abs: [], gap_silver_pct: [],
  };
  let fxComplete = 0;
  let silverComplete = 0;
  let complete = 0;
  for (let i = 0; i < n; i++) {
    const sjc = pick.vn_sjc[i];
    const ring = pick.vn_pnj_ring[i];
    const xau = pick.world_xau[i];
    const fx = pick.fx_usdvnd[i];
    const world = xau && fx ? usdOzToVndLuong(mid(xau), fx.sell) : null;
    const gs = sjc && world ? gap(sjc.sell, world) : null;
    const gr = ring && world ? gap(ring.sell, world) : null;
    out.sjc_buy.push(sjc ? sjc.buy : null);
    out.sjc_sell.push(sjc ? sjc.sell : null);
    out.ring_sell.push(ring ? ring.sell : null);
    out.world_vnd_luong.push(world);
    out.gap_sjc_abs.push(gs ? gs.abs : null);
    out.gap_sjc_pct.push(gs ? gs.pct : null);
    out.gap_ring_abs.push(gr ? gr.abs : null);
    out.gap_ring_pct.push(gr ? gr.pct : null);
    if (gs || gr) complete++;
    let anyFx = false;
    for (const [ccy, series] of [['usd', 'fx_usdvnd'], ['chf', 'fx_chfvnd'], ['jpy', 'fx_jpyvnd']]) {
      const r = pick[series][i];
      out[`${ccy}_buy`].push(r ? r.buy : null);
      out[`${ccy}_sell`].push(r ? r.sell : null);
      if (r) anyFx = true;
    }
    if (anyFx) fxComplete++;
    const ag = pick.vn_silver[i];
    const xag = pick.world_xag[i];
    const agWorld = xag && fx ? usdOzToVndLuong(mid(xag), fx.sell) : null;
    const ga = ag && agWorld ? gap(ag.sell, agWorld) : null;
    out.silver_buy.push(ag ? ag.buy : null);
    out.silver_sell.push(ag ? ag.sell : null);
    out.world_xag_vnd_luong.push(agWorld);
    out.gap_silver_abs.push(ga ? ga.abs : null);
    out.gap_silver_pct.push(ga ? ga.pct : null);
    if (ag || agWorld) silverComplete++;
  }
  out.enough = complete >= 2;
  out.fx_enough = fxComplete >= 2;
  out.silver_enough = silverComplete >= 2;
  return out;
}

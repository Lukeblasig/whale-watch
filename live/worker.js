// Fast watcher: checks Polymarket every 8 seconds for a skilled whale's pre-game buy and saves the price you could
// actually pay at that moment. It runs in two places: here on Cloudflare every minute (Polymarket often turns its shared
// addresses away), and inside each collector run (run.mjs). The collector copies these into the Skilled whales paper log.
import { usMarket, usPrice } from "../us.mjs";
const LIST = "https://raw.githubusercontent.com/lukeblasig/whale-watch/data/live.json"; // who counts as skilled, written by collect.mjs
const TRADES = "https://data-api.polymarket.com/v2/trades?filter_type=CASH&filter_amount=1000&limit=50&taker_only=true";
const EVERY = 8000, sleep = ms => new Promise(r => setTimeout(r, ms));
const get = async u => { const r = await fetch(u, { signal: AbortSignal.timeout(6000), headers: { "User-Agent": "whale-watch-live" } }); if (!r.ok) throw Object.assign(new Error(r.status + " " + u.slice(0, 40)), { wait: +r.headers.get("retry-after") || 0 }); return r.json(); };
const startOf = (ev, cid) => { const m = ((ev && ev.markets) || []).find(x => x.conditionId === cid) || {};
  const t = Date.parse(String(m.gameStartTime || (ev && ev.startTime) || m.eventStartTime || "").replace(" ", "T").replace(/\+00$/, "Z")); return isNaN(t) ? null : t / 1000; };

const d1 = DB => ({
  claim: async b => (await DB.prepare("INSERT INTO bets (cid, idx, wallet, ts, seen, q, usd, title, outcome, slug, tok, name) VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(cid) DO NOTHING")
    .bind(b.cid, b.idx, b.wallet, b.ts, b.seen, b.q, b.usd, b.title, b.outcome, b.slug, b.tok, b.name).run()).meta.changes > 0,
  fill: (cid, start, ask, us) => DB.prepare("UPDATE bets SET start = ?, ask = ?, us = ? WHERE cid = ?").bind(start, ask, us, cid).run() });

export async function save(db, t, seen, list) {
  const cid = t.condition_id, idx = +t.outcome_index, w = t.proxy_wallet.toLowerCase();
  // the first look claims the market, so overlapping runs never save it twice (one side per market)
  const claimed = await db.claim({ cid, idx, wallet: w, ts: t.timestamp, seen, q: Math.round(t.price * 1000) / 1000, usd: Math.round(t.price * t.size),
    title: t.title || "", outcome: t.outcome || "", slug: t.event_slug || "", tok: String(t.token_id), name: t.name || t.pseudonym || "" });
  if (!claimed) return false;
  const usSlug = (list.usLinks || {})[t.event_slug];
  const [ev, book, us] = await Promise.all([
    get(`https://gamma-api.polymarket.com/events?slug=${encodeURIComponent(t.event_slug)}`).then(a => a[0]).catch(() => null),
    get(`https://clob.polymarket.com/book?token_id=${t.token_id}`).catch(() => null),
    usSlug ? get(`https://gateway.polymarket.us/v1/events/slug/${usSlug}`).then(async j => { const m = usMarket(((j.event || j).markets) || [], t.title, t.outcome);
      return m ? usPrice(await get(`https://gateway.polymarket.us/v1/markets/${m.slug}/bbo`), m.long) : null; }).catch(() => null) : null ]);
  const asks = ((book && book.asks) || []).map(a => +a.price).filter(p => p > 0 && p < 1), ask = asks.length ? Math.min(...asks) : null, start = startOf(ev, cid);
  await db.fill(cid, start, ask, us);
  return { title: t.title, outcome: t.outcome, delay: seen - t.timestamp, whale: t.price, ask, us, start, pregame: !!start && seen < start };
}

export async function watch(db, { ms = 52000, isSkilled } = {}) {
  const list = await get(LIST), skilled = isSkilled || (w => !!list.skilled[w]), done = new Set(), out = [], t0 = Date.now(); let polls = 0, fails = 0, wait = 0;
  while (Date.now() - t0 < ms) {
    const a = Date.now();
    try {
      const j = await get(TRADES + "&_=" + a), seen = Math.floor(Date.now() / 1000); polls++;
      for (const t of j.data || j) {
        if (t.side !== "BUY" || !t.proxy_wallet || done.has(t.condition_id) || t.price < 0.03 || t.price > 0.97 || seen - t.timestamp > 600 || !skilled(t.proxy_wallet.toLowerCase())) continue;
        done.add(t.condition_id); if (out.length >= 6) break; // stay inside Cloudflare's request limit
        const s = await save(db, t, seen, list); if (s) out.push(s);
      }
    } catch (e) { fails++; wait = Math.max(wait, e.wait || 0); if (e.wait) await sleep(Math.min(e.wait, 50) * 1000); } // when Polymarket says slow down, do
    await sleep(Math.max(0, EVERY - (Date.now() - a)));
  }
  return { polls, fails, wait, out };
}

const start = async DB => { await DB.prepare("CREATE TABLE IF NOT EXISTS bets (cid TEXT PRIMARY KEY, idx INTEGER, wallet TEXT, ts INTEGER, seen INTEGER, start INTEGER, q REAL, usd INTEGER, ask REAL, us REAL, title TEXT, outcome TEXT, slug TEXT, tok TEXT, name TEXT)").run(); return watch(d1(DB)); };

export default {
  async scheduled(ev, env, ctx) { ctx.waitUntil(start(env.DB).then(r => { console.log(`ok ${r.polls} fail ${r.fails} wait ${r.wait}`, JSON.stringify(r.out)); })); },
  async fetch(req, env) {
    const h = { "content-type": "application/json", "access-control-allow-origin": "*", "cache-control": "no-store" };
    try { const r = await env.DB.prepare("SELECT * FROM bets WHERE start IS NOT NULL AND seen < start AND seen > ? ORDER BY seen DESC LIMIT 1500").bind(Math.floor(Date.now() / 1000) - 7 * 86400).all();
      return new Response(JSON.stringify({ bets: r.results }), { headers: h }); }
    catch (e) { return new Response(JSON.stringify({ bets: [], note: "starting up" }), { headers: h }); }
  },
};

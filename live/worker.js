// Fast watcher. Every trade on Polymarket settles on the Polygon blockchain, and each one names the wallet that made it,
// so every 4 seconds this asks a public Polygon node for new buys by the skilled whales, then saves the price you could
// actually pay right then. The paper page reads it directly; the collector copies it into the Skilled whales paper log.
import { usMarket, usPrice } from "../us.mjs";
const LIST = "https://raw.githubusercontent.com/lukeblasig/whale-watch/data/live.json"; // who counts as skilled, written by collect.mjs
const NODES = ["https://polygon.gateway.tenderly.co", "https://polygon-bor-rpc.publicnode.com", "https://polygon.drpc.org"];
const EXCHANGES = ["0xe3333700ca9d93003f00f0f71f8515005f6c00aa", "0xe111180000d2663c0091e4f400237545b87b996b"];
const FILLED = "0xd543adfd945773f1a62f74f0ee55a5e3b9b1a28262980ba90b1a89f2ea84d8ee"; // OrderFilled(hash, wallet, counterparty; side, token, paid, received, fee, ..)
const EVERY = 4000, sleep = ms => new Promise(r => setTimeout(r, ms)), pad = a => "0x" + a.slice(2).toLowerCase().padStart(64, "0"), hex = n => "0x" + n.toString(16);
const get = async (u, o = {}) => { const r = await fetch(u, { signal: AbortSignal.timeout(5000), ...o }); if (!r.ok) throw new Error(r.status + " " + u.slice(0, 45)); return r.json(); };
let node = 0;
const rpc = async (method, params) => { const u = NODES[node % NODES.length];
  try { const j = await get(u, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }); if (j.error || j.result == null) throw new Error(u.slice(8, 30) + " " + JSON.stringify(j.error || "empty").slice(0, 80)); return j.result; }
  catch (e) { node++; throw e; } }; // a node that fails hands over to the next one

// one log -> { wallet, token, usd, q } for a buy of $1,000+ that took a price on offer; anything else -> null
export function readFill(l) {
  const w = l.data.slice(2).match(/.{64}/g); if (!w || BigInt("0x" + w[0]) !== 0n || !EXCHANGES.includes("0x" + l.topics[3].slice(26))) return null;
  const usd = Number(BigInt("0x" + w[2])) / 1e6, q = usd / (Number(BigInt("0x" + w[3])) / 1e6);
  return usd >= 1000 && q >= 0.03 && q <= 0.97 ? { wallet: "0x" + l.topics[2].slice(26), token: BigInt("0x" + w[1]).toString(), usd, q, block: l.blockNumber, time: l.blockTimestamp } : null;
}

async function save(DB, f, seen, list) {
  const m = (await get(`https://gamma-api.polymarket.com/markets?clob_token_ids=${f.token}`))[0]; if (!m) return { skip: "no market" };
  const start = Date.parse(String(m.gameStartTime || "").replace(" ", "T").replace(/\+00$/, "Z")) / 1000; if (!(seen < start)) return { skip: "not pre-game", title: m.question, start: m.gameStartTime || null };
  const idx = JSON.parse(m.clobTokenIds).indexOf(f.token), outcome = JSON.parse(m.outcomes)[idx], slug = ((m.events || [])[0] || {}).slug || "", usSlug = (list.usLinks || {})[slug];
  const [time, book, us] = await Promise.all([
    f.time ? f.time : rpc("eth_getBlockByNumber", [f.block, false]).then(b => b.timestamp).catch(() => null),
    get(`https://clob.polymarket.com/book?token_id=${f.token}`).catch(() => null),
    usSlug ? get(`https://gateway.polymarket.us/v1/events/slug/${usSlug}`).then(async j => { const k = usMarket(((j.event || j).markets) || [], m.question, outcome);
      return k ? usPrice(await get(`https://gateway.polymarket.us/v1/markets/${k.slug}/bbo`), k.long) : null; }).catch(() => null) : null ]);
  const asks = ((book && book.asks) || []).map(a => +a.price).filter(p => p > 0 && p < 1), ask = asks.length ? Math.min(...asks) : null, ts = time ? Number(time) : seen;
  // one side per market: the first whale in wins
  const r = await DB.prepare("INSERT INTO bets (cid, idx, wallet, ts, seen, start, q, usd, ask, us, title, outcome, slug, tok, name) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(cid) DO NOTHING")
    .bind(m.conditionId, idx, f.wallet, ts, seen, start, Math.round(f.q * 1000) / 1000, Math.round(f.usd), ask, us, m.question || "", outcome || "", slug, f.token, "").run();
  return { saved: r.meta.changes > 0, title: m.question, outcome, delay: seen - ts, q: f.q, ask, us };
}

export async function watch(DB, { ms = 54000, wallets } = {}) {
  await DB.batch([DB.prepare("CREATE TABLE IF NOT EXISTS bets (cid TEXT PRIMARY KEY, idx INTEGER, wallet TEXT, ts INTEGER, seen INTEGER, start INTEGER, q REAL, usd INTEGER, ask REAL, us REAL, title TEXT, outcome TEXT, slug TEXT, tok TEXT, name TEXT)"),
    DB.prepare("CREATE TABLE IF NOT EXISTS looked (tok TEXT PRIMARY KEY, at INTEGER)"),
    DB.prepare("CREATE INDEX IF NOT EXISTS bets_seen ON bets (seen)")]);
  const t0 = Date.now(), list = await get(LIST), who = (wallets || Object.keys(list.skilled)).map(pad), done = new Set(), out = []; let polls = 0, fails = 0, from = 0, tries = 0, err = "";
  while (Date.now() - t0 < ms) {
    const a = Date.now();
    try {
      if (!from) from = Number(await rpc("eth_blockNumber", [])) - 90; // overlap the last few minutes, so nothing slips between runs
      const logs = await rpc("eth_getLogs", [{ fromBlock: hex(from), toBlock: "latest", address: EXCHANGES, topics: [FILLED, null, who] }]), seen = Math.floor(Date.now() / 1000); polls++;
      for (const l of logs) { const id = l.transactionHash + l.logIndex; if (done.has(id)) continue; const f = readFill(l);
        if (f && tries >= 6) break; // stay inside Cloudflare's free request limit; the next run picks up the rest
        done.add(id); if (!f || done.has(f.token)) continue; done.add(f.token);
        if (!(await DB.prepare("INSERT OR IGNORE INTO looked (tok, at) VALUES (?, ?)").bind(f.token, seen).run()).meta.changes) continue; // each outcome is looked up once, ever
        tries++; const s = await save(DB, f, seen, list).catch(async e => { done.delete(id); done.delete(f.token); await DB.prepare("DELETE FROM looked WHERE tok = ?").bind(f.token).run(); return { skip: e.message }; }); out.push(s); }
    } catch (e) { fails++; err = e.message; }
    await sleep(Math.max(0, EVERY - (Date.now() - a)));
  }
  return { polls, fails, err, out };
}

export default {
  async scheduled(ev, env, ctx) { ctx.waitUntil(watch(env.DB).then(r => console.log(`ok ${r.polls} fail ${r.fails} ${r.err}`, JSON.stringify(r.out)))); },
  async fetch(req, env) {
    const h = { "content-type": "application/json", "access-control-allow-origin": "*", "cache-control": "no-store" }, now = Math.floor(Date.now() / 1000);
    const since = Math.max(+new URL(req.url).searchParams.get("since") || now - 2 * 86400, now - 7 * 86400);
    try { const r = await env.DB.prepare("SELECT * FROM bets WHERE seen > ? AND seen < start ORDER BY seen DESC LIMIT 500").bind(since).all(); return new Response(JSON.stringify({ bets: r.results }), { headers: h }); }
    catch (e) { return new Response(JSON.stringify({ bets: [] }), { headers: h }); }
  },
};

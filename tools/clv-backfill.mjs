// One shard of the closing-line backfill: for every pre-game $1k+ Polymarket bet in the log, the price ~5 min after the bet and the close.
import fs from "node:fs"; import { createRequire } from "node:module";
const FL = createRequire(import.meta.url)("../filters.js"), [shard, shards] = process.argv.slice(2).map(Number);
const RAW = "https://raw.githubusercontent.com/lukeblasig/whale-watch/data/", sleep = ms => new Promise(r => setTimeout(r, ms));
const get = async (u, tries = 4) => { for (let i = 0; ; i++) { try { const r = await fetch(u, { signal: AbortSignal.timeout(20000) }); if (r.status === 429 || r.status >= 500) throw new Error("HTTP " + r.status); return r.ok ? await r.json() : null; } catch (e) { if (i >= tries) return null; await sleep(800 * 2 ** i); } } };
const pool = async (a, n, f) => { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < a.length) await f(a[i++]); })); };
const hash = s => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };
const idx = await get(RAW + "index.json"), minTs = Date.now() / 1000 - 59 * 86400, toks = new Map(); let nb = 0;
for (const k of Object.keys(idx.lite)) { const o = await get(RAW + `lite-${k}.json`); if (!o) throw new Error("no " + k); const S = o.s;
  for (const r of o.rows) { if (S[r[1]] !== "Polymarket" || !r[22] || r[11] >= r[22] || r[10] < 1000 || r[11] < minTs || S[r[15]] === "backfill") continue;
    if (r[23] && r[23] < r[22] + 1800) continue;
    const cid = S[r[2]]; if (hash(cid) % shards !== shard) continue;
    const key = cid + "|" + r[6], t = toks.get(key) || { cid, i: r[6], start: r[22], bets: [] }; t.bets.push([S[r[0]], r[11], r[8]]); toks.set(key, t); nb++; } }
const cids = [...new Set([...toks.values()].map(t => t.cid))], ids = new Map(), chunks = [];
for (let i = 0; i < cids.length; i += 40) chunks.push(cids.slice(i, i + 40));
await pool(chunks, 4, async c => { for (const closed of [true, false]) { const ms = await get(`https://gamma-api.polymarket.com/markets?limit=100&closed=${closed}&` + c.map(x => "condition_ids=" + x).join("&"));
  (ms || []).forEach(m => { try { ids.set(m.conditionId, JSON.parse(m.clobTokenIds)); } catch {} }); } });
console.log(`shard ${shard}: ${nb} bets, ${toks.size} outcomes, ${cids.length} markets, ${ids.size} with token ids`);
const out = []; let miss = 0, done = 0;
await pool([...toks.values()], 12, async t => { const tok = (ids.get(t.cid) || [])[t.i]; if (!tok) { miss++; return; }
  const from = Math.max(Math.min(...t.bets.map(b => b[1])) - 900, t.start - 5 * 86400);
  const j = await get(`https://data-api.polymarket.com/v2/prices-history?token_id=${tok}&start=${Math.floor(from)}&end=${t.start}&bucket_seconds=300`);
  const p = ((j && j.data) || []).filter(x => x.timestamp < t.start && x.price > 0 && x.price < 1).sort((a, b) => a.timestamp - b.timestamp);
  if (!p.length || t.start - p[p.length - 1].timestamp > 3 * 3600) { miss++; return; }
  const med = p.slice(-3).map(x => +x.price).sort((a, b) => a - b), close = med[med.length >> 1];
  for (const [w, ts, q] of t.bets) { const a = p.find(x => x.timestamp >= ts + 300); const b4 = p.filter(x => x.timestamp <= ts - 60).pop();
    // limit-order test: lowest price seen from 7 min after the bet (when we'd have the order up) to 5 min before the start
    const later = p.filter(x => x.timestamp >= ts + 420 && x.timestamp <= t.start - 300).map(x => +x.price), lo = later.length ? Math.min(...later) : null;
    out.push([w, t.cid, t.i, ts, q, +close.toFixed(4), a ? +(+a.price).toFixed(4) : null, b4 ? +(+b4.price).toFixed(4) : null, lo]); }
  if (++done % 250 === 0) console.log(done, "done", Math.round(process.uptime()), "s"); });
fs.writeFileSync(`clv-${shard}.json`, JSON.stringify(out)); console.log(`shard ${shard}: ${out.length} bets priced, ${miss} outcomes missing`);

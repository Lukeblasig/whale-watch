// Pinnacle and Novig closing lines for the paper log, from OddsPapi. Runs a few times a day (books.yml), after games end.
// Price history is free there; only looking up games costs a request (250 a month free), so games are looked up one sport
// at a time, at most once every 20 hours, and only when a finished bet needs them.
// Writes books/books.json: { bets: { betKey: { pin, nov } } } = that bet's fair chance at the close, with the book's cut taken out.
import fs from "node:fs";
const KEY = (process.env.ODDSPAPI_KEY || "").trim(), API = "https://api.oddspapi.io/v4", DIR = process.env.STORE || "books", MAX_MIN = +process.env.MAX_MIN || 40, MONTHLY = 200;
const DATA = "https://raw.githubusercontent.com/lukeblasig/whale-watch/data/paper.json", t0 = Date.now(), now = t0 / 1000, sleep = ms => new Promise(r => setTimeout(r, ms));
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(`${DIR}/${f}`, "utf8")); } catch { return d; } };
const books = read("books.json", { bets: {} }), cache = read("cache.json", { fixtures: {}, looked: {}, markets: {}, used: {} }), month = new Date().toISOString().slice(0, 7);
if (!KEY) { console.log("No ODDSPAPI_KEY, nothing to do."); process.exit(0); }
let last = 0, stop = "";
async function api(path, costs) {
  if (costs) { if ((cache.used[month] || 0) >= MONTHLY) { stop = "monthly lookups used up"; return null; } cache.used = { [month]: (cache.used[month] || 0) + 1 }; }
  await sleep(Math.max(0, 5300 - (Date.now() - last)));
  for (let i = 0; i < 2; i++) { try { const r = await fetch(`${API}${path}&apiKey=${encodeURIComponent(KEY)}`, { signal: AbortSignal.timeout(90000) }); last = Date.now();
    if (r.ok) return await r.json(); if (r.status === 429) { await sleep(8000); continue; } console.log(path.split("?")[0], r.status); return null; } catch (e) { last = Date.now(); console.log(path.split("?")[0], e.name); } }
  return null;
}
const list = x => Array.isArray(x) ? x : (x && x.data) || [];

// ---------- which sport, which game, which side ----------
const SPORT = { nba: 11, cbb: 11, wnba: 11, ncaab: 11, cwbb: 11, euroleague: 11, nfl: 14, cfb: 14, nhl: 15, mlb: 13, atp: 12, wta: 12, boxing: 0, ufc: 0 };
const ESPORT = /^(cs2|lol|dota2|val|cod|codmw|r6|rl|sc2|crint|mma)$/;
const sportOf = b => { const p = (b.slug || "").split("-")[0]; return p in SPORT ? SPORT[p] : !p || ESPORT.test(p) ? 0 : /soccer|EPL|La Liga|Serie|Ligue|Bundes|UCL|UEL|MLS/i.test(b.league || "") ? 10 : 0; };
const norm = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/&/g, " and ").replace(/\bst\b\.?/g, "state").replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(w => w && !/^(fc|afc|cf|sc|ac|as|cd|ud|rc|fk|sk|the|de|club|cp)$/.test(w));
const like = (a, b) => { const A = norm(a), B = norm(b); if (!A.length || !B.length) return 0; const hit = A.filter(w => B.some(v => v === w || (w.length > 3 && v.length > 3 && (v.startsWith(w) || w.startsWith(v))))).length; return hit / Math.min(A.length, B.length) - .02 * Math.abs(A.length - B.length); };
export function parse(b) {
  const t = b.title || "", o = b.outcome || ""; let m;
  const half = /\b1H\b|1st Half/i.test(t), s = t.replace(/\b1H\b\s*/i, "");
  if ((m = s.match(/^Spread:\s*(.+?)\s*\(([+-]?[\d.]+)\)$/))) return { type: "spreads", half, teams: [m[1], o === m[1] ? "" : o], side: m[1], line: +m[2], yes: o === m[1] };
  if ((m = s.match(/^(.+?) vs\.? (.+?):\s*O\/U\s*([\d.]+)$/))) return { type: "totals", half, teams: [m[1], m[2]], line: +m[3], yes: /^over/i.test(o) };
  if ((m = s.match(/^Will (.+?) vs\.? (.+?) end in a draw/i))) return { type: "result", half, teams: [m[1], m[2]], side: "X", yes: /^yes/i.test(o) };
  if ((m = s.match(/^Will (.+?) win on /i))) return { type: "result", half, teams: [m[1], ""], side: m[1], yes: /^yes/i.test(o) };
  if ((m = s.match(/^([^:]+?) vs\.? ([^:]+)$/))) return { type: "moneyline", half, teams: [m[1], m[2]], side: o, yes: true };
  return null;
}
export function findGame(games, p, start) {
  const c = games.filter(g => Math.abs(g.t - start) <= 5400).map(g => { const [a, z] = p.teams, s1 = like(a, g.a) + (z ? like(z, g.b) : 0), s2 = like(a, g.b) + (z ? like(z, g.a) : 0); return { g, s: Math.max(s1, s2) / (z ? 2 : 1) }; }).sort((x, y) => y.s - x.s);
  return c[0] && c[0].s >= .6 && (!c[1] || c[0].s - c[1].s > .1) ? c[0].g : null;
}
// the market and the outcome that match the bet; `flip` means the bet wins when that outcome doesn't
export function findMarket(markets, p, g) {
  const two = like(p.side, g.b) > like(p.side, g.a), full = m => /^(result|fulltime|full)/i.test(m.p) || /incl\. /i.test(m.n), half = m => /first half/i.test(m.n) || /^p1(\+p2)?$/i.test(m.p) && /half/i.test(m.n);
  const pool = markets.filter(m => p.half ? half(m) : full(m) && !/half|quarter|period|inning|set /i.test(m.n));
  if (p.type === "totals") { const m = pool.find(m => m.y === "totals" && m.h === p.line && m.o.length === 2 && !/team|corner|card|booking/i.test(m.n)); return m && { m, i: p.yes ? 0 : 1 }; }
  if (p.type === "spreads") { const m = pool.find(m => m.y === "spreads" && m.h === (two ? -p.line : p.line) && m.o.length === 2 && !/corner|card|booking|set|european/i.test(m.n)); return m && { m, i: (two ? 1 : 0) ^ (p.yes ? 0 : 1) }; }
  if (p.type === "moneyline") { const m = pool.find(m => m.y === "moneyline" && m.o.length === 2 && !/draw no bet|corner|card/i.test(m.n)); return m && { m, i: two ? 1 : 0 }; }
  const m = pool.find(m => m.o.length === 3 && /^(1x2|moneyline|result|3way|winner)/i.test(m.y) && !/corner|card|booking|handicap/i.test(m.n)); return m && { m, i: p.side === "X" ? 1 : two ? 2 : 0, flip: !p.yes };
}
const lastBefore = (rows, t) => { let z = null, zt = 0; for (const r of rows) { const c = Date.parse(r.createdAt) / 1000; if (c < t && c >= zt) { z = r; zt = c; } } return z && z.active !== false && z.price > 1 ? z.price : null; }; // pulled before the start = no close
const memo = new Map();
async function closes(g, m, t) {
  const id = g.id + "|" + m.id; if (memo.has(id)) return memo.get(id);
  const px = { pinnacle: [], "novig.us": [] };
  for (const o of m.o) { const h = await api(`/historical-odds?fixtureId=${g.id}&bookmakers=pinnacle,novig.us&outcomeId=${o}`); if (!h) { memo.set(id, null); return null; }
    for (const bk in px) { const rows = Object.values(((h.bookmakers || {})[bk] || {}).markets || {}).flatMap(x => Object.values(x.outcomes || {})).flatMap(x => Object.values(x.players || {}).flat()); px[bk].push(lastBefore(rows, t)); } }
  const fair = {}; for (const bk in px) { const s = px[bk].reduce((a, p) => a + (p ? 1 / p : NaN), 0); fair[bk] = s > .97 && s < 1.15 ? px[bk].map(p => 1 / p / s) : null; }
  memo.set(id, fair); return fair;
}

async function main() {
  fs.mkdirSync(DIR, { recursive: true });
  const paper = await (await fetch(DATA + "?x=" + t0)).json(), why = {}, ex = {}, miss = (b, w) => { why[w] = (why[w] || 0) + 1; (ex[w] = ex[w] || []).length < 4 && ex[w].push(`${b.title} / ${b.outcome} (${b.slug})`); books.bets[b.k] = { x: w, at: Math.round(now) }; };
  const save = () => { books.updated = Math.round(Date.now() / 1000); fs.writeFileSync(`${DIR}/books.json`, JSON.stringify(books)); fs.writeFileSync(`${DIR}/cache.json`, JSON.stringify(cache)); };
  const seen = new Set(), todo = [...paper.skill, ...paper.bets].filter(b => { if (seen.has(b.k)) return false; seen.add(b.k); const d = books.bets[b.k];
    return b.start < now - 4 * 3600 && b.start > now - 9 * 86400 && (!d || (d.x && process.env.RETRY) || (d.x && now - d.at > 43200 && b.start > now - 3 * 86400)); });
  // "Spread: Warriors (-3.5) / Warriors" names one team, and college teams share names, so borrow both from another bet on the same game
  const base = s => (String(s).match(/^.*?\d{4}-\d{2}-\d{2}/) || [s])[0], both2 = new Map();
  [...paper.skill, ...paper.bets].forEach(b => { const p = parse(b); if (p && p.teams[0] && p.teams[1]) both2.set(base(b.slug), p.teams); });
  let got = 0; const n = todo.length;
  for (const b of todo) {
    if (stop || (Date.now() - t0) / 6e4 > MAX_MIN) break;
    const sp = sportOf(b), p = parse(b); if (!sp) { miss(b, "sport not covered"); continue; } if (!p) { miss(b, "bet type not covered"); continue; } if (!p.teams[1] && both2.has(base(b.slug))) p.teams = both2.get(base(b.slug));
    let g = findGame(Object.values(cache.fixtures).filter(f => f.s === sp), p, b.start);
    if (!g && now - (cache.looked[sp] || 0) > 72000) {
      const days = todo.filter(x => sportOf(x) === sp).map(x => x.start), day = s => new Date(s * 1000).toISOString().slice(0, 10), from = Math.min(...days) - 43200, to = Math.min(Math.max(...days) + 2 * 86400, from + 9 * 86400);
      const fx = list(await api(`/fixtures?sportId=${sp}&from=${day(from)}&to=${day(to)}`, true)); if (fx.length) cache.looked[sp] = now; console.log("games", sp, day(from), day(to), fx.length);
      const want = new Set(todo.map(x => Math.round(x.start / 5400))), near = t => [-1, 0, 1].some(d => want.has(Math.round(t / 5400) + d));
      fx.forEach(f => { const t = Date.parse(f.startTime) / 1000; if (sp !== 10 && sp !== 12 || near(t) || t > now) cache.fixtures[f.fixtureId] = { id: f.fixtureId, s: sp, t, a: f.participant1Name, b: f.participant2Name }; });
      g = findGame(Object.values(cache.fixtures).filter(f => f.s === sp), p, b.start);
    }
    if (!g) { miss(b, "game not found"); continue; }
    if (!cache.markets[sp]) { const mk = list(await api(`/markets?sportId=${sp}`, true)); if (!mk.length) { miss(b, "no market list"); continue; }
      cache.markets[sp] = mk.filter(m => !m.playerProp && m.outcomes.length <= 3).map(m => ({ id: m.marketId, n: m.marketName, y: m.marketType, h: m.handicap, p: m.period || "", o: m.outcomes.map(o => o.outcomeId) }));
      console.log("markets", sp, JSON.stringify([...new Set(cache.markets[sp].filter(m => m.h === 0 || m.h === 2.5 || m.h === -1.5).map(m => [m.y, m.n, m.p, m.o.length].join("|")))].slice(0, 25))); }
    const f = findMarket(cache.markets[sp], p, g); if (!f) { miss(b, "line not listed"); continue; }
    const c = await closes(g, f.m, Math.min(b.start, g.t)); if (!c) { miss(b, "no answer"); continue; }
    const v = bk => c[bk] ? +(f.flip ? 1 - c[bk][f.i] : c[bk][f.i]).toFixed(4) : null, r = { pin: v("pinnacle"), nov: v("novig.us") };
    if (r.pin == null && r.nov == null) { miss(b, "no close"); continue; }
    books.bets[b.k] = r; got++; if (got % 10 === 0) save(); // got one
  }
  // drop games nobody needs any more
  for (const id in cache.fixtures) if (cache.fixtures[id].t < now - 10 * 86400) delete cache.fixtures[id];
  save();
  const both = paper.skill.filter(b => b.close != null && books.bets[b.k]), avg = k => { const l = both.filter(b => books.bets[b.k][k] != null); return l.length ? `${l.length} bets, vs Polymarket close ${(l.reduce((a, b) => a + (books.bets[b.k][k] - b.close) * 100, 0) / l.length).toFixed(2)}¢, biggest gaps ${l.sort((x, y) => Math.abs(books.bets[y.k][k] - y.close) - Math.abs(books.bets[x.k][k] - x.close)).slice(0, 4).map(b => `${b.title}/${b.outcome} ${b.close} vs ${books.bets[b.k][k]}`).join("; ")}` : "none"; };
  console.log(`Books: ${got} of ${n} priced this run. Lookups used this month: ${cache.used[month] || 0}. ${stop}`); console.log("Missed:", JSON.stringify(why)); console.log(JSON.stringify(ex)); console.log("Pinnacle:", avg("pin")); console.log("Novig:", avg("nov"));
}
if (!process.env.TEST) await main();

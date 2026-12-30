// Whale Watch collector. Runs on GitHub Actions every ~15 minutes.
// Pulls Polymarket + Kalshi sports whale bets, scores them, settles finished ones,
// and writes data/feed.json (recent bets) and data/ledger.json (every logged bet + result).
import fs from "node:fs";
import { execSync } from "node:child_process";
import { createRequire } from "node:module";
import { usMarket, usPrice } from "./us.mjs";

const DATA = "https://data-api.polymarket.com";
const GAMMA = "https://gamma-api.polymarket.com";
const KALSHI_HOSTS = ["https://external-api.kalshi.com/trade-api/v2", "https://api.elections.kalshi.com/trade-api/v2"];
const FLOOR = 1000;
const STORE = process.env.STORE || "store";
const PENDING_DAYS = 14;
const now = () => Math.floor(Date.now() / 1000);
// Time budget: optional catch-up work is skipped once a run gets long, so every run finishes and saves.
const T0 = Date.now(), elapsed = () => (Date.now() - T0) / 1000, skipped = [];
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const parseArr = v => { try { return Array.isArray(v) ? v : JSON.parse(v || "[]"); } catch { return []; } };
const readJSON = (p, d) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return d; } };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function getJSON(url, tries = 3) {
  let err;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: { accept: "application/json", "user-agent": "whale-watch/1.0" }, signal: AbortSignal.timeout(20000) });
      if (r.status === 429) { await sleep(1500 * (i + 1)); throw new Error("HTTP 429"); }
      if (!r.ok) throw new Error("HTTP " + r.status);
      return await r.json();
    } catch (e) { err = e; }
  }
  throw new Error(url.split("?")[0] + ": " + err.message);
}
let kHost = 0;
async function kget(path) {
  let err;
  for (let n = 0; n < KALSHI_HOSTS.length; n++) {
    const i = (kHost + n) % KALSHI_HOSTS.length;
    try { const j = await getJSON(KALSHI_HOSTS[i] + path, 2); kHost = i; return j; } catch (e) { err = e; }
  }
  throw err;
}
async function pool(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
  return out;
}

/* ---------- leagues ---------- */
const PM_LEAGUES = [
  [/^nfl-/, "NFL"], [/^(cfb|ncaaf)-/, "CFB"], [/^nba-/, "NBA"], [/^wnba-/, "WNBA"], [/^(cbb|ncaab|cwbb|ncaaw)-/, "CBB"],
  [/^mlb-/, "MLB"], [/^(kbo|npb|cpbl)-/, "Intl baseball"], [/^nhl-/, "NHL"], [/^(khl|shl|ahl)-/, "Intl hockey"],
  [/^epl-/, "EPL"], [/^(lal|laliga)-/, "La Liga"], [/^ucl-/, "UCL"], [/^uel-/, "UEL"], [/^(uecl|uefcl)-/, "Conference League"],
  [/^(bun|bundesliga)-/, "Bundesliga"], [/^(sea|seriea)-/, "Serie A"], [/^(fl1|ligue1)-/, "Ligue 1"], [/^mls-/, "MLS"], [/^nwsl-/, "NWSL"],
  [/^(ere|eredivisie|por|primeira|efl|elc|championship|sco|spfl|tur|bel|den|nor|swe|sui|aut|gre|arg|bra|mex|ligamx|col|chi|jpn|j1|kor|k1|aus|aleague|csl|sau|spl|mar|egy|bun2|lal2|sea2|fl2|fifwc|wcq|afcon|copa|euro|unl|concacaf|friendly|intl)-/, "Other soccer"],
  [/^ufc-/, "UFC"], [/^(boxing|box)-/, "Boxing"], [/^(atp|wta|itf|tennis)-/, "Tennis"], [/^(pga|golf|liv|lpga|dpw)-/, "Golf"],
  [/^(f1|formula|nascar|indycar|motogp)/, "Motorsport"], [/^(ipl|cricket|crint|bbl|psl|cpl|t20|odi|test)-/, "Cricket"],
  [/^(cs2|csgo|cs|lol|val|valorant|dota2|dota|r6|cod|rl|ow|esports)-/, "Esports"],
  [/^(nrl|afl|rugby|super-rugby|six-nations|urc)-/, "Rugby/Aussie rules"], [/^(euroleague|nbl|bbl-basket|acb|lnb)-/, "Intl basketball"],
  [/^(darts|snooker|table-tennis|volleyball|handball|mma|pfl|bellator)-/, "Other sports"]
];
const pmLeague = s => { for (const [re, n] of PM_LEAGUES) if (re.test(s || "")) return n; return "Other"; };
// league from Polymarket's own event tags, for slugs the prefix list doesn't recognize
const TAG_LEAGUES = [
  [/^(nfl)$/, "NFL"], [/^(ncaaf|cfb|college-football)$/, "CFB"], [/^(nba)$/, "NBA"], [/^(wnba)$/, "WNBA"],
  [/^(ncaab|cbb|college-basketball|march-madness|ncaaw)$/, "CBB"], [/^(mlb)$/, "MLB"], [/^(nhl)$/, "NHL"],
  [/^(epl|premier-league)$/, "EPL"], [/^(la-liga|laliga)$/, "La Liga"], [/^(ucl|champions-league)$/, "UCL"], [/^(uel|europa-league)$/, "UEL"],
  [/^(bundesliga)$/, "Bundesliga"], [/^(serie-a)$/, "Serie A"], [/^(ligue-1)$/, "Ligue 1"], [/^(mls)$/, "MLS"], [/^(nwsl)$/, "NWSL"],
  [/^(ufc|mma)$/, "UFC"], [/^(boxing)$/, "Boxing"], [/^(tennis|atp|wta)$/, "Tennis"], [/^(golf|pga)$/, "Golf"],
  [/^(f1|formula-1|nascar|motorsport)$/, "Motorsport"], [/^(cricket|ipl)$/, "Cricket"],
  [/^(esports|cs2|counter-strike|league-of-legends|lol|valorant|dota-2|dota2)$/, "Esports"],
  [/^(soccer|football-soccer)$/, "Other soccer"], [/^(baseball)$/, "Intl baseball"], [/^(hockey)$/, "Intl hockey"], [/^(basketball)$/, "Intl basketball"]
];
const GENERIC_TAGS = new Set(["sports", "games", "all", "featured", "trending", "recurring", "hide-from-new", "daily", "weekly", "new", "breaking"]);
function tagsLeague(tags) {
  const slugs = (Array.isArray(tags) ? tags : []).map(t => String(t.slug || t.label || "").toLowerCase().replace(/\s+/g, "-")).filter(s => s && !GENERIC_TAGS.has(s));
  // specific leagues first, then sport-level fallbacks (the last few patterns)
  for (const [re, n] of TAG_LEAGUES.slice(0, -4)) if (slugs.some(s => re.test(s))) return n;
  for (const [re, n] of TAG_LEAGUES.slice(-4)) if (slugs.some(s => re.test(s))) return n;
  return null;
}
const evLeagueBySlug = new Map(), startByCid = new Map();
const parseStart = v => { const t = Date.parse(String(v || "").replace(" ", "T").replace(/\+00$/, "Z")); return isNaN(t) ? null : Math.floor(t / 1000); };
const K_NO_START = /^KX(ITF|CS2|LOL|VALORANT|DOTA)/;
const K_LEAGUES = [[/^KXNFL/, "NFL"], [/^KXNCAAF/, "CFB"], [/^KXWNBA/, "WNBA"], [/^KXNBA/, "NBA"], [/^KXNCAA(MB|B)/, "CBB"], [/^KXMLB/, "MLB"],
  [/^KXNHL/, "NHL"], [/^KXEPL/, "EPL"], [/^KXUCL/, "UCL"], [/^KXUEL/, "UEL"], [/^KXMLS/, "MLS"], [/^KXLALIGA/, "La Liga"], [/^KXSERIEA/, "Serie A"],
  [/^KXBUNDESLIGA/, "Bundesliga"], [/^KXLIGUE1/, "Ligue 1"], [/^KXUFC/, "UFC"], [/^KX(ATP|WTA)/, "Tennis"], [/^KXITF/, "ITF tennis"], [/^KXPGA/, "Golf"], [/^KXF1/, "F1"]];
const kLeague = t => { for (const [re, n] of K_LEAGUES) if (re.test(t || "")) return n; return "Other"; };
const K_SERIES = ["KXNFLGAME", "KXNFLSPREAD", "KXNFLTOTAL", "KXNCAAFGAME", "KXNCAAFSPREAD", "KXNCAAFTOTAL",
  "KXMLBGAME", "KXMLBSPREAD", "KXMLBTOTAL", "KXNHLGAME", "KXNBAGAME", "KXWNBAGAME", "KXNCAAMBGAME",
  "KXEPLGAME", "KXUCLGAME", "KXLALIGAGAME", "KXSERIEAGAME", "KXBUNDESLIGAGAME", "KXLIGUE1GAME", "KXMLSGAME",
  "KXUFCFIGHT", "KXATPMATCH", "KXWTAMATCH"];
const kNames = m => { const y = m.yes_sub_title || "Yes"; return [y, m.no_sub_title && m.no_sub_title !== y ? m.no_sub_title : "Not " + y]; };

/* ---------- state ---------- */
// Data lives on a separate "data" branch (checked out into ./store) that is force-pushed each run,
// so it never bloats the repo history. Settled bets are split into one file per month; nothing is ever trimmed.
fs.mkdirSync(STORE, { recursive: true });
const names = {};           // conditionId/ticker -> [outcome0, outcome1]
const pmMarkets = new Map(); // conditionId -> gamma market
const kMarkets = new Map();  // ticker -> kalshi market
const errors = [];

function applyResult(e, r) {
  if (r === "P") return Object.assign(e, { result: "P", units: 0, whale: 0 });
  const won = r === "W";
  return Object.assign(e, { result: r, units: won ? (1 - e.q) / e.q : -1, whale: won ? e.shares * (1 - e.q) : -e.shares * e.q });
}
// keep the best copy of a bet: newest score version first, then the largest position; never lose a result
function mergeEntry(L, e) {
  if (!e || !e.key) return;
  const c = L[e.key];
  if (!c) { L[e.key] = { ...e }; return; }
  const better = (e.sv || 1) !== (c.sv || 1) ? ((e.sv || 1) > (c.sv || 1) ? e : c) : (e.usd > c.usd ? e : c);
  const res = c.result || e.result;
  const out = { ...better };
  if (res) applyResult(out, res); else Object.assign(out, { result: null });
  L[e.key] = out;
}
function recoverHistory(L) {
  try { execSync("git fetch --unshallow --quiet", { stdio: "ignore" }); } catch {}
  let shas = [];
  try { shas = execSync("git log --format=%H -- data/ledger.json", { encoding: "utf8" }).trim().split("\n").filter(Boolean); } catch { return 0; }
  if (shas.length > 60) shas = Array.from({ length: 60 }, (_, i) => shas[Math.floor(i * (shas.length - 1) / 59)]);
  let before = Object.keys(L).length;
  shas.forEach(sha => {
    try { Object.values(JSON.parse(execSync(`git show ${sha}:data/ledger.json`, { encoding: "utf8", maxBuffer: 1 << 29 }))).forEach(e => mergeEntry(L, e)); } catch {}
  });
  return Object.keys(L).length - before;
}
function loadStore() {
  const idx = readJSON(`${STORE}/index.json`, null);
  const L = {};
  if (idx) {
    // each month can be split into several part files (see "write" below)
    (idx.months || []).forEach(m => ((idx.parts || {})[m] || [m]).forEach(k => Object.assign(L, readJSON(`${STORE}/settled-${k}.json`, {}))));
    Object.assign(L, readJSON(`${STORE}/pending.json`, {}));
    return { L, meta: idx.meta || {}, feed: readJSON(`${STORE}/feed.json`, { trades: [], names: {}, vols: {} }) };
  }
  // Safety: if the data branch exists but didn't load, stop without saving so nothing gets overwritten.
  let remote = "";
  try { remote = execSync("git ls-remote --heads origin data", { encoding: "utf8" }).trim(); } catch {}
  if (remote) { console.error("Saved data exists on the data branch but didn't load. Stopping without saving; the next run will retry."); process.exit(1); }
  // first run on the new layout: import the old ledger from main, plus every bet the old 12k cap trimmed or shrank
  Object.values(readJSON("data/ledger.json", {})).forEach(e => mergeEntry(L, e));
  const recovered = recoverHistory(L);
  console.log(`Migrated ${Object.keys(L).length} bets from the old log (${recovered} recovered from history).`);
  return { L, meta: readJSON("data/meta.json", {}), feed: readJSON("data/feed.json", { trades: [], names: {}, vols: {} }) };
}
const loaded = loadStore();
const ledger = loaded.L, prevFeed = loaded.feed, meta = loaded.meta;
Object.entries(prevFeed.names || {}).forEach(([k, v]) => { if (!names[k]) names[k] = v; });

// Kalshi's occurrence time for a game is 3 hours after the real start (checked against Polymarket's start times for the
// same NBA, NFL, CFB, college hoops, UCL and tennis games). Start times are taken back 3 hours, and once, every Kalshi
// start saved before this fix is moved back too, so in-game Kalshi bets stop being counted as pre-game.
const K_START_LAG = 3 * 3600;
// Kalshi's ITF tennis series (KXITFMATCH, KXITFWMATCH) used to fall into "Other"; label saved ones once
if (!meta.itfLabeled) {
  let n = 0;
  Object.values(ledger).forEach(e => { if (e.venue === "Kalshi" && /^KXITF/.test(e.conditionId || "") && e.league !== "ITF tennis") { e.league = "ITF tennis"; n++; } });
  meta.itfLabeled = now();
  console.log(`Labeled ${n} saved Kalshi ITF bets as ITF tennis.`);
}
if (!meta.kStartFixed) {
  let n = 0;
  Object.values(ledger).forEach(e => { if (e.venue === "Kalshi" && e.start) { e.start -= K_START_LAG; n++; } });
  (prevFeed.trades || []).forEach(t => { if (t.venue === "Kalshi" && t.start) t.start -= K_START_LAG; });
  meta.kStartFixed = now();
  console.log(`Moved ${n} saved Kalshi start times back 3 hours.`);
}

// Polymarket moved trades to /v2 (snake_case fields, {data:[...]}); map back to the field names used here
const v2list = j => Array.isArray(j) ? j : (j && j.data) || [];
const v2t = t => t && ({ ...t, proxyWallet: t.proxyWallet ?? t.proxy_wallet, transactionHash: t.transactionHash ?? t.transaction_hash,
  asset: t.asset ?? t.token_id, conditionId: t.conditionId ?? t.condition_id, outcomeIndex: t.outcomeIndex ?? t.outcome_index, eventSlug: t.eventSlug ?? t.event_slug });
const V2_PERIOD = { DAY: "day", WEEK: "week", MONTH: "month", ALL: "all" };
/* ---------- sharps ---------- */
async function sharps(period) {
  const j = await getJSON(`${DATA}/v2/leaderboard?category=sports&time_period=${V2_PERIOD[period]}&limit=100`).catch(e => { errors.push(e.message); return []; });
  const out = {};
  v2list(j).forEach(r => { const w = r && (r.user_id || r.proxyWallet); if (w && Number(r.pnl) > 0) out[w.toLowerCase()] = { rank: Number(r.rank), pnl: Number(r.pnl) }; });
  return out;
}

/* ---------- Polymarket ---------- */
function indexEvents(evs) {
  evs.forEach(e => {
    const lg = tagsLeague(e.tags);
    if (e.slug && lg) evLeagueBySlug.set(e.slug, lg);
  });
  evs.forEach(e => (e.markets || []).forEach(m => {
    if (!m.conditionId) return;
    pmMarkets.set(m.conditionId, m);
    const st = parseStart(m.gameStartTime || e.startTime || m.eventStartTime);
    if (st) startByCid.set(m.conditionId, st);
    const o = parseArr(m.outcomes); if (o.length) names[m.conditionId] = o;
  }));
}
async function pmTrades(evs) {
  const ids = evs.map(e => e.id), chunks = [];
  for (let i = 0; i < ids.length; i += 20) chunks.push(ids.slice(i, i + 20));
  const lists = await pool(chunks, 4, c =>
    getJSON(`${DATA}/v2/trades?event_id=${c.join(",")}&filter_type=CASH&filter_amount=${FLOOR}&limit=1000&taker_only=true`).then(v2list).catch(e => { errors.push(e.message); return []; }));
  const seen = new Set(), out = [];
  lists.flat().map(v2t).forEach(t => {
    if (!t || !t.conditionId) return;
    const id = t.transactionHash + t.asset + "|" + t.size;
    if (seen.has(id)) return; seen.add(id);
    const price = Number(t.price), size = Number(t.size), idx = Number(t.outcomeIndex);
    if (isJunkPrice(price)) return; // 0–2¢ / 98–100¢ fills are after-the-fact clean-up, not real bets
    const endT = Date.parse((pmMarkets.get(t.conditionId) || {}).endDate || "");
    if (endT && endT / 1000 - now() > 7 * 86400) return; // season-long futures, not games
    if (!names[t.conditionId]) names[t.conditionId] = [];
    if (!names[t.conditionId][idx]) names[t.conditionId][idx] = t.outcome;
    out.push({ venue: "Polymarket", id, wallet: (t.proxyWallet || "").toLowerCase(), name: t.name || t.pseudonym || "",
      conditionId: t.conditionId, side: t.side, idx, outcome: t.outcome, price, size, usd: price * size,
      timestamp: t.timestamp, title: t.title, eventSlug: t.eventSlug, league: pmLeague(t.eventSlug) !== "Other" ? pmLeague(t.eventSlug) : (evLeagueBySlug.get(t.eventSlug) || "Other") });
  });
  return out;
}
async function pmLive() {
  let evs = await getJSON(`${GAMMA}/events?tag_slug=sports&active=true&closed=false&limit=200&order=volume24hr&ascending=false`).catch(e => { errors.push(e.message); return []; });
  evs = Array.isArray(evs) ? evs.filter(e => e && e.id) : [];
  indexEvents(evs);
  return evs.length ? pmTrades(evs.slice(0, 150)) : [];
}

/* ---------- Kalshi ---------- */
const kDiag = { sportsSeries: 0, events: 0, markets: 0, busy: 0, tradesScanned: 0, bigFills: 0, tradeErrors: 0, errors: [] };
const TITLE_LEAGUES = [[/college football|ncaa ?f/i, "CFB"], [/\bnfl\b|pro football/i, "NFL"], [/\bwnba\b/i, "WNBA"], [/\bnba\b|pro basketball/i, "NBA"],
  [/college basketball|ncaa ?b/i, "CBB"], [/\bmlb\b|baseball/i, "MLB"], [/\bnhl\b|hockey/i, "NHL"], [/premier league|\bepl\b/i, "EPL"],
  [/champions league/i, "UCL"], [/la ?liga/i, "La Liga"], [/serie a/i, "Serie A"], [/bundesliga/i, "Bundesliga"], [/ligue 1/i, "Ligue 1"],
  [/\bmls\b/i, "MLS"], [/\bufc\b|\bmma\b/i, "UFC"], [/tennis|\batp\b|\bwta\b/i, "Tennis"], [/golf|\bpga\b/i, "Golf"], [/formula 1|\bf1\b/i, "F1"]];
const leagueFromTitle = t => { for (const [re, n] of TITLE_LEAGUES) if (re.test(t || "")) return n; return null; };
async function kalshiLive() {
  const since = now() - 86400;
  const kErr = (where, e) => { if (kDiag.errors.length < 8) kDiag.errors.push(where + ": " + e.message); };

  // 1) which series are sports (Kalshi's own category list), plus the ones we know by name
  const sports = new Map(); // series ticker -> league
  try {
    const j = await kget(`/series?category=Sports`);
    (j.series || []).forEach(s => sports.set(s.ticker, leagueFromTitle(s.title) || kLeague(s.ticker)));
  } catch (e) { kErr("series list", e); }
  K_SERIES.forEach(s => { if (!sports.has(s)) sports.set(s, kLeague(s)); });
  kDiag.sportsSeries = sports.size;

  // 2) open events for game-type series only. Scanning every open Kalshi event no longer reaches the sports
  //    games (the full list is far too long), so ask each game series for its events directly.
  // main game markets only (moneyline, spread, total); skip halves, quarters, team totals, props and parlays
  const GAME_RE = /(GAME|SPREAD|TOTAL|MATCH|FIGHT)$/, SKIP_RE = /(1H|2H|1Q|2Q|3Q|4Q|1P|2P|3P|TEAMTOTAL|BTTS|MVE|PREPACK|SGP|CELEBRITY|SERIES)/;
  const gameSeries = [...new Set([...K_SERIES, ...[...sports.keys()].filter(s => GAME_RE.test(s) && !SKIP_RE.test(s))])].slice(0, 900);
  kDiag.gameSeries = gameSeries.length;
  const events = [];
  const evLists = await pool(gameSeries, 8, async st => {
    if (elapsed() > 300) return [];
    try { const j = await kget(`/events?series_ticker=${st}&status=open&with_nested_markets=true&limit=200`); return (j.events || []).map(ev => ({ ...ev, _league: sports.get(st) || kLeague(st) })); }
    catch (err) { kErr("events " + st, err); return []; }
  });
  evLists.flat().forEach(ev => events.push(ev));
  if (elapsed() > 300) skipped.push("rest of Kalshi series");
  kDiag.events = events.length;

  const markets = [];
  events.forEach(ev => (ev.markets || []).forEach(m => {
    if (!m.ticker) return;
    if (!/\d{2}[A-Z]{3}\d{2}/.test(m.event_ticker || ev.event_ticker || m.ticker)) return; // season-long futures, not games
    m.title = m.title || ev.title || m.ticker;
    m._league = ev._league && ev._league !== "Other" ? ev._league : (leagueFromTitle(m.title) || kLeague(m.ticker));
    kMarkets.set(m.ticker, m); names[m.ticker] = kNames(m); markets.push(m);
    const st = parseStart(m.occurrence_datetime || ev.occurrence_datetime || ev.strike_date);
    // ITF tennis and esports times on Kalshi are rough schedule guesses (a quarter of ITF matches settled before the
    // listed start), so those games get no start time: no countdown, and their bets never count as pre-game
    if (st && !K_NO_START.test(m.ticker)) startByCid.set(m.ticker, st - K_START_LAG);
  }));
  kDiag.markets = markets.length;

  // 3) trades from the busiest markets over the last 24h
  const act = m => Number(m.volume_24h_fp ?? m.volume_24h ?? 0) || Number(m.open_interest_fp ?? m.open_interest ?? 0) / 10;
  const top = markets.filter(m => act(m) > 0).sort((a, b) => act(b) - act(a)).slice(0, 120);
  kDiag.busy = top.length;
  const tl = await pool(top, 5, m => kget(`/markets/trades?ticker=${m.ticker}&limit=1000&min_ts=${since}`).then(j => j.trades || [])
    .catch(e => { kDiag.tradeErrors++; kErr("trades " + m.ticker, e); return []; }));
  const out = [];
  tl.flat().forEach(t => {
    kDiag.tradesScanned++;
    const idx = (t.taker_outcome_side || t.taker_side) === "no" ? 1 : 0;
    const price = Number(idx ? (t.no_price_dollars ?? t.no_price / 100) : (t.yes_price_dollars ?? t.yes_price / 100));
    const size = Number(t.count_fp ?? t.count), usd = price * size;
    if (!(usd >= FLOOR) || !(price > 0) || isJunkPrice(price)) return;
    const m = kMarkets.get(t.ticker);
    out.push({ venue: "Kalshi", id: t.trade_id, wallet: "", name: "", conditionId: t.ticker, side: "BUY", idx,
      outcome: m ? kNames(m)[idx] : (idx ? "No" : "Yes"), price, size, usd, timestamp: Math.floor(Date.parse(t.created_time) / 1000),
      title: (m && m.title) || t.ticker, eventSlug: (m && m.event_ticker) || t.ticker, league: (m && m._league) || kLeague(t.ticker), block: !!t.is_block_trade });
  });
  kDiag.bigFills = out.length;
  return out;
}

/* ---------- score v2 (identical in index.html and collect.mjs) ---------- */
const SCORE_VERSION = 2;
function scorePositions(m, ctx){
  const cl = (x, a, b) => Math.max(a, Math.min(b, x));
  const rankPts = (r, lo, hi) => lo + (hi - lo) * (1 - cl((r - 1) / 99, 0, 1));
  const byMkt = new Map();
  m.forEach(p => { (byMkt.get(p.conditionId) || byMkt.set(p.conditionId, []).get(p.conditionId)).push(p); });
  m.forEach(p => {
    const peers = byMkt.get(p.conditionId).filter(o => o !== p);
    let on = 0, off = 0; peers.forEach(o => { if (o.idx === p.idx) on += o.usd; else off += o.usd; });
    const f = on + off ? (on - off) / (on + off) : 0;
    const flow = cl(Math.round(f * 25 * Math.min(1, peers.length / 3)), -15, 25);
    const abs = cl(15 * (Math.log10(Math.max(p.usd, 1)) - 3) / 2, 0, 15);
    const vol = ctx.volOf(p.conditionId) || 0;
    const rel = vol > 0 ? cl(7.5 * Math.log10((p.usd / vol) / 0.002), 0, 20) : 8;
    const price = p.q >= .9 ? 0 : p.q >= .8 ? 5 : p.q >= .25 ? 15 : 5;
    let edge = 0, edgeWhy = "";
    if (p.venue === "Kalshi"){
      const burst = peers.filter(o => o.idx === p.idx && Math.abs(o.ts - p.ts) <= 7200).length;
      edge = (p.block ? 10 : 0) + Math.min(15, 5 * burst);
      edgeWhy = (p.block ? "block trade, " : "") + burst + " other big fill" + (burst === 1 ? "" : "s") + " on this side within 2h";
    } else {
      const mo = ctx.sharpM(p.wallet), al = ctx.sharpA(p.wallet);
      edge = (mo ? rankPts(mo.rank, 5, 15) : 0) + (al ? rankPts(al.rank, 3, 10) : 0);
      edgeWhy = mo || al ? "sports board: 30-day #" + (mo ? mo.rank : "–") + ", all-time #" + (al ? al.rank : "–") : "not on the sports profit boards";
    }
    const sellPen = p.venue !== "Kalshi" && !p.entryBuy ? -5 : 0;
    p.parts = { abs: Math.round(abs), rel: Math.round(rel), relKnown: vol > 0, flow, n: peers.length, price, edge: Math.round(edge), edgeWhy, sellPen };
    p.score = cl(Math.round(abs + rel + flow + price + edge + sellPen), 0, 100);
    p.sv = SCORE_VERSION;
  });
  return m;
}
function volOf(cid){
  const k = kMarkets.get(cid);
  if (k) return Number(k.volume_24h_fp ?? k.volume_24h ?? 0) * Number(k.last_price_dollars ?? 0.5);
  const pm = pmMarkets.get(cid);
  if (pm) return Number(pm.volume24hr ?? pm.volume24hrClob ?? 0);
  return Number((prevFeed.vols || {})[cid] || 0);
}
function buildPositions(trades, S) {
  const isSharp = w => !!(S.MONTH[w] || S.ALL[w]);
  const m = new Map();
  trades.forEach(t => {
    let idx = t.idx, name = t.outcome, q = t.price;
    if (t.side !== "BUY") { idx = 1 - t.idx; name = (names[t.conditionId] || [])[idx] || "Not " + t.outcome; q = 1 - t.price; }
    const key = (t.wallet || "anon:" + t.id) + "|" + t.conditionId + "|" + idx;
    const p = m.get(key) || { key, venue: t.venue, block: !!t.block, wallet: t.wallet, conditionId: t.conditionId, title: t.title,
      slug: t.eventSlug, league: t.league, idx, name, shares: 0, cost: 0, usd: 0, ts: t.timestamp, buys: 0, sells: 0 };
    p.shares += t.size; p.cost += t.size * q; p.usd += t.usd; p.ts = Math.min(p.ts, t.timestamp);
    t.side === "BUY" ? p.buys++ : p.sells++;
    m.set(key, p);
  });
  m.forEach(p => { p.q = p.shares ? p.cost / p.shares : 0; p.entryBuy = p.buys >= p.sells; p.sharp = isSharp(p.wallet); });
  return scorePositions(m, { volOf, sharpM: w => S.MONTH[w], sharpA: w => S.ALL[w] });
}

/* ---------- ledger ---------- */
function resolvePM(mk) {
  if (!mk || !mk.closed) return null;
  const px = parseArr(mk.outcomePrices).map(Number);
  const w = px.findIndex(x => x >= 0.99);
  if (w >= 0) return w;
  if (px.length && px.every(x => Math.abs(x - 0.5) < 0.02)) return "push";
  return null;
}
const resolveK = mk => {
  if (!mk) return null;
  const r = String(mk.result || "").toLowerCase();
  if (r === "yes") return 0; if (r === "no") return 1;
  if (r === "void") return "push";
  return null;
};
const clobMarkets = new Map(); // conditionId -> CLOB market (fallback when Gamma can't see a market)
function resolveClob(mk, cid) {
  if (!mk || !mk.closed || !Array.isArray(mk.tokens)) return null;
  const w = mk.tokens.findIndex(t => t.winner === true);
  if (w < 0) return null;
  const ix = (names[cid] || []).indexOf(mk.tokens[w].outcome);
  return ix >= 0 ? ix : w;
}
const resolveEntry = e => e.venue === "Kalshi" ? resolveK(kMarkets.get(e.conditionId))
  : (resolvePM(pmMarkets.get(e.conditionId)) ?? resolveClob(clobMarkets.get(e.conditionId), e.conditionId));
function settle(e, res) {
  if (res === null || res === undefined) return;
  if (res === "push") { Object.assign(e, { result: "P", units: 0, whale: 0 }); return; }
  const won = res === e.idx;
  Object.assign(e, { result: won ? "W" : "L", units: won ? (1 - e.q) / e.q : -1, whale: won ? e.shares * (1 - e.q) : -e.shares * e.q });
}
// stamp when a result first lands, so the page can show "last result logged"
function settleStamp(e, res) { const was = e.result; settle(e, res); if (!was && e.result) e.settledAt = now(); }
const r2 = x => Math.round(x * 1e4) / 1e4;
function isJunkPrice(p) { return p < 0.03 || p > 0.97; }
function log(pm, source) {
  pm.forEach(p => {
    const cur = ledger[p.key];
    if (cur && cur.result && cur.sv === SCORE_VERSION) return;
    if (cur && cur.result) { cur.score = p.score; cur.sv = SCORE_VERSION; cur.sharp = p.sharp; return; }
    const keep = cur && cur.sv === SCORE_VERSION && cur.source === "live";
    // never shrink a pending position just because older fills fell out of the API window
    const src = cur && cur.usd > p.usd ? { q: cur.q, shares: cur.shares, usd: cur.usd, ts: Math.min(cur.ts, p.ts) } : { q: r2(p.q), shares: r2(p.shares), usd: Math.round(p.usd), ts: cur ? Math.min(cur.ts, p.ts) : p.ts };
    ledger[p.key] = { key: p.key, venue: p.venue, wallet: p.wallet, conditionId: p.conditionId, title: p.title, slug: p.slug, league: p.league,
      idx: p.idx, name: p.name, q: src.q, shares: src.shares, usd: src.usd, ts: src.ts,
      score: keep ? Math.max(cur.score, p.score) : p.score, sv: SCORE_VERSION,
      sharp: p.sharp, entryBuy: p.entryBuy, source: cur ? cur.source : source, result: null,
      // what went into the score, kept so the page can show which factors actually win
      f: { abs: p.parts.abs, rel: p.parts.rel, relKnown: p.parts.relKnown, flow: p.parts.flow, n: p.parts.n, price: p.parts.price, edge: p.parts.edge },
      block: !!p.block, start: K_NO_START.test(p.conditionId) ? null : startByCid.get(p.conditionId) || (cur && cur.start) || null,
      // a0 = the alert: score, money flow and price the first time this bet was seen. Never updated, so filter
      // records only use what a bettor could have known then (later money, including in-game bets, keeps changing f)
      a0: cur ? cur.a0 : { score: p.score, flow: p.parts.flow, n: p.parts.n, q: r2(p.q), t: now() } };
    settleStamp(ledger[p.key], resolveEntry(ledger[p.key]));
  });
}
async function settlePending() {
  const open = Object.values(ledger).filter(e => !e.result && now() - e.ts > 3600);
  const kp = [...new Set(open.filter(e => e.venue === "Kalshi").map(e => e.conditionId))];
  const pp = [...new Set(open.filter(e => e.venue !== "Kalshi").map(e => e.conditionId))];
  const kc = []; for (let i = 0; i < kp.length; i += 40) kc.push(kp.slice(i, i + 40));
  await pool(kc, 4, c => kget(`/markets?tickers=${c.join(",")}&limit=100`).then(j => (j.markets || []).forEach(m => { if (kp.includes(m.ticker)) kMarkets.set(m.ticker, m); })).catch(() => {}));
  // The batch lookup doesn't always return settled markets, so look up anything still unresolved one at a time
  const kStuck = kp.filter(t => resolveK(kMarkets.get(t)) === null).slice(0, 200);
  if (elapsed() > 480) skipped.push("Kalshi result lookups"); else await pool(kStuck, 5, t => kget(`/markets/${encodeURIComponent(t)}`).then(j => { if (j && j.market) kMarkets.set(t, j.market); }).catch(() => {}));
  const pc = []; for (let i = 0; i < pp.length; i += 20) pc.push(pp.slice(i, i + 20));
  await pool(pc, 4, c => getJSON(`${GAMMA}/markets?limit=50&closed=true&` + c.map(x => "condition_ids=" + x).join("&"))
    .then(ms => (Array.isArray(ms) ? ms : []).forEach(m => m.conditionId && pmMarkets.set(m.conditionId, m))).catch(() => {}));
  // Gamma misses some markets entirely; ask Polymarket's order-book API for anything still unresolved after 3h
  const stuck = [...new Set(Object.values(ledger).filter(e => !e.result && e.venue !== "Kalshi" && now() - e.ts > 3 * 3600
    && resolvePM(pmMarkets.get(e.conditionId)) === null).map(e => e.conditionId))].slice(0, 120);
  if (elapsed() > 540) skipped.push("Polymarket backup result lookups"); else await pool(stuck, 4, cid => getJSON(`https://clob.polymarket.com/markets/${cid}`, 2).then(m => clobMarkets.set(cid, m)).catch(() => {}));
  Object.values(ledger).forEach(e => { if (!e.result) settleStamp(e, resolveEntry(e)); });
}

/* ---------- run ---------- */
// Kalshi is off (Dec 15): its bets never made money after fees. Bets already logged still settle.
const COLLECT_KALSHI = false;
const [WEEK, MONTH, ALL] = await Promise.all(["WEEK", "MONTH", "ALL"].map(sharps));
const S = { WEEK, MONTH, ALL };
const [pm, k] = await Promise.all([pmLive().catch(e => { errors.push(e.message); return []; }), (COLLECT_KALSHI ? kalshiLive() : Promise.resolve([])).catch(e => { errors.push(e.message); return []; })]);
const fresh = [...pm, ...k];

// last 24h of fills, merged with the previous run; positions are built from this so a wallet's
// earlier fills still count when it adds to a bet later
const cutoff = now() - 86400, byId = new Map();
[...(prevFeed.trades || []), ...fresh].forEach(t => { if (t.timestamp >= cutoff) byId.set(t.id, t); });
const feedTrades = [...byId.values()].sort((a, b) => b.timestamp - a.timestamp).slice(0, 6000);
feedTrades.forEach(t => { t.start = K_NO_START.test(t.conditionId || "") ? null : startByCid.get(t.conditionId) || t.start || null; });
log(buildPositions(feedTrades, S), "live");

if (!meta.backfilledAt || meta.sv !== SCORE_VERSION || process.env.BACKFILL === "true") {
  let evs = await getJSON(`${GAMMA}/events?tag_slug=sports&closed=true&limit=150&order=endDate&ascending=false`).catch(() => []);
  evs = Array.isArray(evs) ? evs.filter(e => e && e.id) : [];
  indexEvents(evs);
  const bt = await pmTrades(evs);
  log(buildPositions(bt, S), "backfill");
  meta.backfilledAt = now(); meta.sv = SCORE_VERSION;
}
await settlePending();

// One-time: re-score bets that were logged under an older score system so they count in Results again.
// Market volume from back then isn't saved, so "size vs market" uses the neutral middle value for these.
if (meta.rescoredV !== SCORE_VERSION) {
  const old = Object.values(ledger).filter(e => e.sv !== SCORE_VERSION);
  const m = new Map(old.map(e => [e.key, { ...e, block: !!e.block, entryBuy: e.entryBuy !== false }]));
  scorePositions(m, { volOf: () => 0, sharpM: w => S.MONTH[w], sharpA: w => S.ALL[w] });
  m.forEach(p => {
    const e = ledger[p.key];
    e.oldScore = e.score; e.score = p.score; e.sv = SCORE_VERSION; e.rescored = true;
    e.f = { abs: p.parts.abs, rel: p.parts.rel, relKnown: false, flow: p.parts.flow, n: p.parts.n, price: p.parts.price, edge: p.parts.edge };
  });
  meta.rescoredV = SCORE_VERSION;
  console.log(`Re-scored ${old.length} older bets with the current score system.`);
}

// Re-label bets stuck in "Other": first the prefix list, then Polymarket's own event tags (cached between runs)
const leagueCache = readJSON(`${STORE}/leagues.json`, {});
Object.values(ledger).forEach(e => { if (e.league === "Other" && e.venue !== "Kalshi") { const l = pmLeague(e.slug); if (l !== "Other") e.league = l; } });
const unknown = [...new Set(Object.values(ledger).filter(e => e.league === "Other" && e.venue !== "Kalshi" && e.slug && !(e.slug in leagueCache)).map(e => e.slug))].slice(0, 60);
if (elapsed() > 600) skipped.push("league lookups"); else await pool(unknown, 4, slug => getJSON(`${GAMMA}/events?slug=${encodeURIComponent(slug)}`, 2)
  .then(j => { const ev = Array.isArray(j) ? j[0] : null; leagueCache[slug] = (ev && tagsLeague(ev.tags)) || "Other"; }).catch(() => {}));
Object.values(ledger).forEach(e => { if (e.league === "Other" && leagueCache[e.slug] && leagueCache[e.slug] !== "Other") e.league = leagueCache[e.slug]; });
fs.writeFileSync(`${STORE}/leagues.json`, JSON.stringify(leagueCache));

Object.values(ledger).forEach(e => { if (isJunkPrice(e.q)) e.junk = true; });
// drop bets that never settled after two weeks (voided or delisted markets)
Object.values(ledger).forEach(e => { if (!e.result && now() - e.ts > PENDING_DAYS * 86400) delete ledger[e.key]; });

const feedNames = {}, feedVols = {};
feedTrades.forEach(t => {
  feedNames[t.conditionId] = names[t.conditionId] || [];
  feedVols[t.conditionId] = volOf(t.conditionId) || 0;
});

// write: pending.json + settled-YYYY-MM.json per month + feed.json + index.json
// Bets saved before a0 existed: rebuild the money flow as it stood about 15 minutes after the bet (about when an
// alert went out), counting only other big bets placed by then and before the start. Checked against the earlier test bot's
// real alert-time snapshots: this matched the alert's flow label 80% of the time, the saved label 59%.
{
  const ALERT_LAG = 15 * 60, byMkt = new Map(); let rebuilt = 0;
  Object.values(ledger).forEach(e => { (byMkt.get(e.conditionId) || byMkt.set(e.conditionId, []).get(e.conditionId)).push(e); });
  byMkt.forEach(list => {
    if (!list.some(e => !e.a0)) return;
    const peers = list.filter(o => !o.start || o.ts < o.start).sort((a, b) => a.ts - b.ts);
    list.forEach(e => {
      if (e.a0) return;
      let on = 0, off = 0, n = 0;
      for (const o of peers) { if (o.ts >= e.ts + ALERT_LAG) break; if (o === e) continue; n++; if (o.idx === e.idx) on += o.usd; else off += o.usd; }
      const f = on + off ? (on - off) / (on + off) : 0;
      const flow = clamp(Math.round(f * 25 * Math.min(1, n / 3)), -15, 25);
      // Kalshi pattern points counted big fills up to 2h AFTER the bet too; keep only the ones before the alert
      let score = e.score;
      if (e.venue === "Kalshi" && e.f) {
        const burst = peers.filter(o => o !== e && o.idx === e.idx && o.ts >= e.ts - 7200 && o.ts < e.ts + ALERT_LAG).length;
        score = clamp(e.score - (e.f.edge || 0) + (e.block ? 10 : 0) + Math.min(15, 5 * burst), 0, 100);
      }
      e.a0 = { score, flow, n, q: e.q, rebuilt: 1 }; rebuilt++;
    });
  });
  if (rebuilt) console.log(`Rebuilt alert-time money flow for ${rebuilt} saved bets.`);
}
const pending = {}, months = {};
Object.values(ledger).forEach(e => {
  if (!e.result) { pending[e.key] = e; return; }
  const m = new Date(e.ts * 1000).toISOString().slice(0, 7);
  (months[m] ||= {})[e.key] = e;
});
// Safety: settled results should only ever grow. If the count dropped, something went wrong, so don't save.
const prevSettled = Object.values((readJSON(`${STORE}/index.json`, {}) || {}).counts || {}).reduce((a, b) => a + b, 0);
const newSettled = Object.values(months).reduce((a, o) => a + Object.keys(o).length, 0);
if (newSettled < prevSettled) { console.error(`Settled results would drop from ${prevSettled} to ${newSettled}. Stopping without saving.`); process.exit(1); }
// GitHub refuses any file over 100 MB (November hit 105 MB and every save failed), so a busy month is split
// into parts of at most PART_SIZE bets, oldest first: settled-2026-11.1.json, settled-2026-11.2.json, ...
const PART_SIZE = 40000, parts = {}, lite = {};
fs.readdirSync(STORE).filter(f => /^(settled|lite)-\d{4}-\d{2}(\.\d+)?\.json$/.test(f)).forEach(f => fs.unlinkSync(`${STORE}/${f}`));
// The page reads "lite" copies: only the fields it uses, as rows with a shared string table (much smaller to download and parse).
// lite[k] = a signature that changes only when that part's content does, so the page re-downloads only changed parts.
const LITE_COLS = ["owner", "venue", "conditionId", "title", "slug", "league", "idx", "name", "q", "shares", "usd", "ts", "score", "sharp", "entryBuy",
  "source", "result", "relKnown", "rel", "flow", "n", "block", "start", "settledAt", "a0score", "a0flow", "a0n"];
function toLite(list) {
  const S = [], si = new Map();
  const s = x => { x = x == null ? "" : String(x); let i = si.get(x); if (i === undefined) { i = S.length; S.push(x); si.set(x, i); } return i; };
  const rows = list.map(e => { const f = e.f || {}, a = e.a0 || {};
    return [s(e.key.split("|")[0]), s(e.venue || "Polymarket"), s(e.conditionId), s(e.title), s(e.slug), s(e.league), e.idx, s(e.name), e.q, e.shares, e.usd, e.ts,
      e.score, e.sharp ? 1 : 0, e.entryBuy ? 1 : 0, s(e.source), s(e.result), f.relKnown ? 1 : 0, e.f ? f.rel ?? null : null, e.f ? f.flow ?? null : null, e.f ? f.n ?? null : null,
      e.block ? 1 : 0, e.start || 0, e.settledAt || 0, e.a0 ? a.score : null, e.a0 ? a.flow : null, e.a0 ? a.n : null]; });
  return { v: 1, cols: LITE_COLS, s: S, rows };
}
const sigOf = list => { let h = 0; for (const e of list) h = (h * 31 + (e.ts % 100000) + Math.round(e.q * 1000) + (e.result === "W" ? 7 : e.result === "L" ? 3 : 1) + (e.a0 ? e.a0.score : 0)) % 1000000007; return list.length + "-" + h; };
Object.entries(months).forEach(([m, o]) => {
  const list = Object.values(o).sort((a, b) => a.ts - b.ts || (a.key < b.key ? -1 : 1));
  const n = Math.max(1, Math.ceil(list.length / PART_SIZE));
  parts[m] = [];
  for (let i = 0; i < n; i++) {
    const k = n === 1 ? m : `${m}.${i + 1}`, part = {};
    list.slice(i * PART_SIZE, (i + 1) * PART_SIZE).forEach(e => part[e.key] = e);
    fs.writeFileSync(`${STORE}/settled-${k}.json`, JSON.stringify(part));
    const slice = list.slice(i * PART_SIZE, (i + 1) * PART_SIZE);
    fs.writeFileSync(`${STORE}/lite-${k}.json`, JSON.stringify(toLite(slice)));
    lite[k] = sigOf(slice);
    parts[m].push(k);
  }
});
fs.writeFileSync(`${STORE}/pending.json`, JSON.stringify(pending));
meta.updated = now(); meta.errors = errors.slice(0, 10); meta.kalshi = kDiag; meta.runSeconds = Math.round(elapsed()); meta.skipped = skipped;
// Polymarket US (polymarket.us) is a separate exchange with its own slugs (it has nba-gs-mem where polymarket.com has
// nba-gsw-mem), so each polymarket.com game is matched to its US event by start time plus both team or player names.
// The page builds the link as https://polymarket.us/sports/<first part of slug>/<slug>. No match (most soccer) = no link.
const usLinks = {};
if (elapsed() > 640) skipped.push("Polymarket US links"); else try {
  const US = [];
  const have = new Set(); // soccer isn't filed under "games" there, so it's asked for separately
  for (const tag of ["games", "soccer", "ufc", "tennis"]) for (let off = 0; off < 6000; off += 500) {
    const j = await getJSON(`https://gateway.polymarket.us/v1/events?limit=500&offset=${off}&active=true&closed=false&tagSlug=${tag}`, 2);
    const ev = (j && j.events) || []; ev.forEach(e => { if (!have.has(e.slug)){ have.add(e.slug); US.push(e); } }); if (ev.length < 500) break;
  }
  // Combo Edge (combos.html) reuses this same download, so it costs no second pull
  try { const { buildCombos } = await import("./combos.mjs"), c = await buildCombos(US, getJSON); fs.writeFileSync(`${STORE}/combos.json`, JSON.stringify(c)); console.log(`Combo Edge: ${c.games.length} games, ${c.games.reduce((n, g) => n + g.legs.length, 0)} legs.`); } catch (e) { errors.push("combos: " + e.message); }
  const GENERIC = new Set(["state", "university", "city", "united", "women", "the", "club", "team", "basketball", "basket", "saint", "san", "los", "new", "north", "south", "east", "west"]);
  const words = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").split(" ").filter(w => w.length >= 3 && !GENERIC.has(w));
  const usEv = US.map(e => ({ slug: e.slug, t: Date.parse(e.startTime || e.startDate) / 1000,
    sides: (e.teams && e.teams.length === 2 ? e.teams.map(x => `${x.name} ${x.safeName || ""} ${x.alias || ""}`) : String(e.title || "").split(/\s+vs\.?\s+/i)).map(words) }))
    .filter(e => e.slug && e.t && e.sides.length === 2 && e.sides.every(s => s.length));
  // what we know about each polymarket.com game: words from its market titles and picks, and its start time
  const intl = new Map();
  const add = (slug, text, start) => { if (!slug) return; const g = intl.get(slug) || { w: new Set(), start: 0 }; words(text).forEach(w => g.w.add(w)); if (start) g.start = start; intl.set(slug, g); };
  feedTrades.forEach(t => { if (t.venue === "Polymarket") add(t.eventSlug, `${t.title} ${t.outcome}`, t.start); });
  Object.values(pending).forEach(e => { if (e.venue !== "Kalshi") add(e.slug, `${e.title} ${e.name}`, e.start); });
  // same league code and team codes in both slugs (e.g. nfl-bal-car) is enough on its own; the date can differ by a day
  const teamsKey = s => String(s).replace(/-\d{4}-\d{2}-\d{2}.*$/, "");
  const byKey = new Map(); usEv.forEach(u => (byKey.get(teamsKey(u.slug)) || byKey.set(teamsKey(u.slug), []).get(teamsKey(u.slug))).push(u));
  intl.forEach((g, slug) => {
    if (!g.start) return;
    let best = null;
    const near = (byKey.get(teamsKey(slug)) || []).filter(u => Math.abs(u.t - g.start) <= 36 * 3600);
    if (near.length === 1) best = { slug: near[0].slug };
    else usEv.forEach(u => { const d = Math.abs(u.t - g.start); if (d <= 12 * 3600 && u.sides.every(s => s.some(w => g.w.has(w))) && (!best || d < best.d)) best = { d, slug: u.slug }; });
    if (best) usLinks[slug] = best.slug;
  });
  console.log(`Polymarket US: ${usEv.length} games listed, ${Object.keys(usLinks).length} of ${intl.size} polymarket.com games matched.`);
} catch (e) { errors.push("Polymarket US links: " + e.message); }
// How many settled $1k+ bets each wallet has in the log, before any given time ("new to the tracker" filters)
const wSettled = new Map();
Object.values(ledger).forEach(e => { if (!e.result || e.usd < 1000 || e.venue === "Kalshi" || !e.wallet) return;
  const s = e.settledAt || ((e.start || e.ts) + 4 * 3600); (wSettled.get(e.wallet) || wSettled.set(e.wallet, []).get(e.wallet)).push(s); });
wSettled.forEach(v => v.sort((a, b) => a - b));
const walletCountAt = (w, t) => { const v = wSettled.get(w); if (!v) return 0; let lo = 0, hi = v.length; while (lo < hi){ const m = (lo + hi) >> 1; if (v[m] < t) lo = m + 1; else hi = m; } return lo; };
// Closing lines: the last price before the start for every outcome a whale bet pre-game (clv.json, "market|side" -> price).
// The close is the best estimate of the true odds, so beating it measures a whale's skill with far less luck than wins do.
const closes = readJSON(`${STORE}/clv.json`, {});
if (!Object.keys(closes).length) for (let i = 0; i < 6; i++) (await getJSON(`https://raw.githubusercontent.com/lukeblasig/whale-watch/clv/clv-${i}.json`).catch(e => { errors.push("clv seed: " + e.message); return []; })).forEach(r => { closes[r[1] + "|" + r[2]] = r[5]; });
const graded = Object.values(ledger).filter(e => e.venue === "Polymarket" && e.usd >= 1000 && e.start && e.ts < e.start && e.source !== "backfill" && !(e.settledAt && e.settledAt < e.start + 1800));
if (elapsed() < 540) try {
  const need = new Map(), t = now();
  graded.forEach(e => { const k = e.conditionId + "|" + e.idx; if (closes[k] == null && e.start < t - 180 && e.start > t - 4 * 86400) need.set(k, { cid: e.conditionId, i: e.idx, start: e.start }); });
  const list = [...need.values()].sort((a, b) => a.start - b.start).slice(0, 400), ids = new Map(), cids = [...new Set(list.map(x => x.cid))], ch = [];
  for (let i = 0; i < cids.length; i += 40) ch.push(cids.slice(i, i + 40));
  await pool(ch, 4, async c => { for (const closed of [true, false]) (await getJSON(`${GAMMA}/markets?limit=100&closed=${closed}&` + c.map(x => "condition_ids=" + x).join("&"), 2).catch(() => [])).forEach(m => { const a = parseArr(m.clobTokenIds); if (a.length) ids.set(m.conditionId, a); }); });
  let got = 0;
  await pool(list, 8, async x => { const tok = (ids.get(x.cid) || [])[x.i]; let p = [];
    if (tok && elapsed() < 600) { const j = await getJSON(`https://data-api.polymarket.com/v2/prices-history?token_id=${tok}&start=${x.start - 3 * 3600}&end=${x.start}&bucket_seconds=300`, 2).catch(() => null);
      p = ((j && j.data) || []).filter(z => z.timestamp < x.start && z.price > 0 && z.price < 1).sort((a, b) => a.timestamp - b.timestamp).slice(-3).map(z => +z.price).sort((a, b) => a - b); }
    if (p.length) { closes[x.cid + "|" + x.i] = +p[p.length >> 1].toFixed(4); got++; } else if (elapsed() < 600 && x.start < t - 2 * 86400) closes[x.cid + "|" + x.i] = 0; }); // 0 = no price to be had
  console.log(`Closing lines: ${got} of ${list.length} new, ${Object.keys(closes).length} saved.`);
} catch (e) { errors.push("closing lines: " + e.message); }
const clvOf = e => { const c = closes[e.conditionId + "|" + e.idx], v = c ? (c - e.q) * 100 : null; return v == null || Math.abs(v) >= 30 ? null : v; }; // 30¢+ is a wrong start time, not skill
const skill = {};
graded.forEach(e => { const v = clvOf(e); if (v == null) return; const s = skill[e.wallet] || (skill[e.wallet] = [0, 0, 0]); s[0]++; s[1] += v; s[2] += v / e.q; }); // [bets, average in cents (picks who counts as skilled), average in % (shown)]
for (const w in skill) for (const i of [1, 2]) skill[w][i] = Math.round(skill[w][i] / skill[w][0] * 100) / 100;
fs.writeFileSync(`${STORE}/clv.json`, JSON.stringify(closes));
// what the fast watcher (live/worker.js) needs, kept tiny because it reloads every minute
{ const FLS = createRequire(import.meta.url)("./filters.js"); fs.writeFileSync(`${STORE}/live.json`, JSON.stringify({ updated: now(), skilled: Object.fromEntries(Object.entries(skill).filter(([, s]) => FLS.isSkilled(s))), usLinks })); }
const feedWn = {}; feedTrades.forEach(t => { if (t.wallet && !(t.wallet in feedWn)) feedWn[t.wallet] = walletCountAt(t.wallet, now()); });
fs.writeFileSync(`${STORE}/feed.json`, JSON.stringify({ updated: meta.updated, sharps: S, names: feedNames, vols: feedVols, usLinks, wn: feedWn, skill: Object.fromEntries(Object.entries(skill).filter(([, s]) => s[0] >= 20)), trades: feedTrades }));
// best.json: every Best filter's record over ALL saved results, worked out here once so the page doesn't have to download
// and crunch hundreds of thousands of bets. Same rules as filters.js: pre-game, first alert per pick, alert-time data.
try {
  const FL = createRequire(import.meta.url)("./filters.js");
  const picks = FL.presetPicks(Object.values(ledger));
  picks.forEach(e => { e.wn = walletCountAt(e.wallet, e.ts); });
  const tenDays = now() - 10 * 86400;
  const PB = [[0, .4, "Under 40¢"], [.4, .5, "40–49¢"], [.5, .6, "50–59¢"], [.6, .7, "60–69¢"], [.7, .8, "70–79¢"], [.8, .9, "80–89¢"], [.9, 1.01, "90¢+"]];
  const SB = [[0, 50, "Under 50"], [50, 60, "50–59"], [60, 70, "60–69"], [70, 80, "70–79"], [80, 101, "80+"]];
  const band = (B, v) => (B.find(([a, b]) => v >= a && v < b) || B[B.length - 1])[2];
  const r2 = x => Math.round(x * 100) / 100;
  const groupRows = (list, keyFn, order) => {
    const g = new Map(); list.forEach(e => { const k = keyFn(e); const c = g.get(k) || { n: 0, w: 0, l: 0, u: 0 }; c.n++; if (e.result === "W") c.w++; else if (e.result === "L") c.l++; c.u += FL.netUnits(e); g.set(k, c); });
    const keys = order ? order.filter(k => g.has(k)) : [...g.keys()].sort((a, b) => g.get(b).n - g.get(a).n);
    return keys.map(k => { const c = g.get(k); return [k, c.n, c.w, c.l, r2(c.u)]; });
  };
  const mon = e => new Date(e.ts * 1000).toISOString().slice(0, 7);
  const filters = FL.PRESETS.map(pr => {
    const r = FL.presetRecord(pr, picks), list = [...r.list].sort((a, b) => a.ts - b.ts);
    const recent = list.filter(e => e.ts >= tenDays), rn = recent.length;
    let c = 0; const pts = [0, ...list.map(e => c += FL.netUnits(e))];
    const t0 = FL.ADDED[pr.id], since = t0 ? list.filter(e => e.ts > t0 + 86400) : [], sn = since.length;
    const step = Math.max(1, Math.ceil(pts.length / 150)), curve = pts.filter((_, i) => i % step === 0 || i === pts.length - 1).map(r2);
    return { id: pr.id, name: pr.name, venues: pr.venues || ["Polymarket"], n: r.n, w: r.w, l: r.l, u: r2(list.reduce((a, e) => a + FL.netUnits(e), 0)), roi: r2(r.roi), net: r2(r.net),
      clv: (() => { const v = list.map(e => { const c = clvOf(e); return c == null ? null : c / e.q; }).filter(x => x != null); if (v.length < 10) return null; const m = v.reduce((a, b) => a + b, 0) / v.length;
        return { n: v.length, avg: r2(m), se: r2(Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length / v.length)) }; })(),
      added: t0 || null, since: { n: sn, w: since.filter(e => e.result === "W").length, l: since.filter(e => e.result === "L").length,
        net: sn ? r2(since.reduce((a, e) => a + FL.netUnits(e), 0) / sn * 100) : null },
      avgQ: r.n ? r2(list.reduce((a, e) => a + e.q, 0) / r.n) : null, signal: { key: r.signal.key, label: r.signal.label, z: r.signal.z == null ? null : r2(r.signal.z) },
      recent: { n: rn, net: rn ? r2(recent.reduce((a, e) => a + FL.netUnits(e), 0) / rn * 100) : null },
      curve, byPrice: groupRows(list, e => band(PB, e.q), PB.map(b => b[2]).reverse()), byScore: groupRows(list, e => band(SB, FL.normL(e).score), SB.map(b => b[2])),
      byVenue: groupRows(list, e => FL.venueOf(e)), byLeague: groupRows(list, e => e.league || "Other"), byMonth: groupRows(list, mon).sort((a, b) => b[0] < a[0] ? -1 : 1),
      latest: list.slice(-12).reverse().map(e => ({ r: e.result, q: e.q, s: FL.normL(e).score, u: r2(FL.netUnits(e)), t: e.title || "", ts: e.ts })) };
  });
  const sig = new Set(), uniq = filters.filter(f => { const k = f.n + "|" + f.w + "|" + f.u; if (sig.has(k)) return false; sig.add(k); return true; });
  uniq.forEach(f => { f.tier = FL.tierOf(f); });
  fs.writeFileSync(`${STORE}/best.json`, JSON.stringify({ updated: meta.updated, settled: picks.filter(e => FL.venueOf(e) === "Polymarket").length, filters: uniq }));
  // Every bet the shown Best filters counted, each pick once (its first alert), for Results history's "In Best filters" view
  const inBest = {};
  uniq.filter(f => f.tier).forEach(f => { const pr = FL.PRESETS.find(x => x.id === f.id);
    FL.presetRecord(pr, picks).list.forEach(e => { const pk = FL.pickKey(e), cur = inBest[pk];
      if (!cur) inBest[pk] = { k: e.key, ts: e.ts, f: [f.id] }; else { cur.f.push(f.id); if (e.ts < cur.ts) { cur.k = e.key; cur.ts = e.ts; } } }); });
  fs.writeFileSync(`${STORE}/best-picks.json`, JSON.stringify({ updated: meta.updated, picks: Object.values(inBest).map(x => [x.k, x.f]) }));

  // ---------- Paper trader: every pre-game bet a shown Best filter flags, from paper-config.json's start until its stop ----------
  // Logged the first run it is seen, only if its game hasn't started yet (what you could actually have bet), at the
  // whale's alert price; 1 unit each, after Polymarket's fee and a fill half a cent worse (netUnits). Each pick once.
  const cfg = readJSON("paper-config.json", {}), nowS = now();
  const paper = readJSON(`${STORE}/paper.json`, { bets: [] });
  paper.start = cfg.start || null; paper.stop = cfg.stop || null;
  if (cfg.start && (!cfg.stop || nowS < cfg.stop)) {
    const shown = uniq.filter(f => f.tier).map(f => ({ f, pr: FL.PRESETS.find(x => x.id === f.id) })).filter(x => x.pr);
    const have = new Set(paper.bets.map(b => b.pk)), mkts = new Set(paper.bets.map(b => b.pk.split("|")[1]));
    Object.values(ledger).filter(e => !e.result && FL.venueOf(e) === "Polymarket" && e.ts >= cfg.start && e.usd >= 1000 && e.source !== "backfill"
        && !e.junk && e.start && e.ts < e.start && nowS < e.start).sort((a, b) => a.ts - b.ts).forEach(e => {
      const q = e.a0 && e.a0.q ? e.a0.q : e.q, pk = FL.pickKey(e);
      // one side per market: never hold both sides of the same game line (a sure loss to fees)
      if (have.has(pk) || mkts.has(e.conditionId) || q < 0.03 || q > 0.97) return;
      e.wn = walletCountAt(e.wallet, e.ts);
      const b = FL.normL({ ...e, q }), hits = shown.filter(({ pr }) => b.timing === "pre" && pr.t(b));
      if (!hits.length) return;
      have.add(pk); mkts.add(e.conditionId);
      const best = hits.reduce((a, x) => x.f.net > a.f.net ? x : a);
      paper.bets.push({ k: e.key, pk, ts: e.ts, seen: nowS, start: e.start, q, usd: Math.round(e.usd), score: b.score, sharp: !!e.sharp,
        title: e.title || "", outcome: ((typeof names !== "undefined" && names[e.conditionId]) || [])[e.idx] || null, league: e.league || "Other", slug: e.slug || e.eventSlug || null,
        filters: hits.map(x => x.f.id), top: best.f.name, result: null, settledAt: null, u: null });
    });
  }
  // Second log, same rules, different trigger: any pre-game bet by a skilled whale (see isSkilled), to compare with Best filters
  paper.skill = paper.skill || []; paper.skillStart = paper.skillStart || nowS;
  if (cfg.start && (!cfg.stop || nowS < cfg.stop)) {
    const mkts = new Set(paper.skill.map(b => b.pk.split("|")[1]));
    const whale = w => skill[w] ? `Whale ${skill[w][2] > 0 ? "+" : ""}${skill[w][2]}% on ${skill[w][0]}` : "Whale";
    // bets the fast watcher caught within seconds go in first, at the price on offer right then; the collector's own (slower) finds fill any gaps
    const fast = await getJSON("https://whale-watch-live.luke-blasig.workers.dev/", 1).then(j => j.bets || []).catch(() => []);
    fast.forEach(f => { const k = `${f.wallet}|${f.cid}|${f.idx}`, e = ledger[k];
      if (!e || e.junk || mkts.has(f.cid) || f.ts < paper.skillStart || f.seen >= f.start || !skill[f.wallet]) return;
      mkts.add(f.cid);
      paper.skill.push({ k, pk: "Polymarket|" + f.cid + "|" + f.idx, ts: f.ts, seen: f.seen, start: f.start, q: f.q, ask: f.ask, fast: true, usd: f.usd, score: FL.normL(e).score, sharp: !!e.sharp, title: f.title, outcome: f.outcome,
        league: e.league || "Other", slug: f.slug, filters: [f.wallet], top: whale(f.wallet), tok: f.tok, result: null, settledAt: null, u: null, ...(f.us ? { us: { px: f.us } } : {}) }); });
    Object.values(ledger).filter(e => !e.result && e.venue === "Polymarket" && e.ts >= paper.skillStart && e.usd >= 1000 && e.source !== "backfill" && !e.junk
        && e.start && e.ts < e.start && nowS < e.start && FL.isSkilled(skill[e.wallet])).sort((a, b) => a.ts - b.ts).forEach(e => {
      const q = e.a0 && e.a0.q ? e.a0.q : e.q; if (mkts.has(e.conditionId) || q < 0.03 || q > 0.97) return;
      mkts.add(e.conditionId);
      paper.skill.push({ k: e.key, pk: FL.pickKey(e), ts: e.ts, seen: nowS, start: e.start, q, usd: Math.round(e.usd), score: FL.normL(e).score, sharp: !!e.sharp, title: e.title || "",
        outcome: (names[e.conditionId] || [])[e.idx] || null, league: e.league || "Other", slug: e.slug || null, filters: [e.wallet], top: whale(e.wallet), result: null, settledAt: null, u: null });
    });
  }
  const logged = [...paper.bets, ...paper.skill];
  // settle from the ledger (keeps settling after a stop)
  logged.forEach(b => { if (!b.outcome){ const cid = b.pk.split("|")[1], i = +b.pk.split("|")[2]; const n = typeof names !== "undefined" && names[cid]; if (n && n[i]) b.outcome = n[i]; } });
  logged.forEach(b => { if (b.result) return; const e = ledger[b.k]; if (e && e.result){ b.result = e.result; b.settledAt = e.settledAt || nowS;
    b.u = r2(FL.netUnits({ q: b.q, result: e.result, venue: "Polymarket" }) * 1000) / 1000; } });
  // Closing line value: the outcome's last Polymarket price before its game started (CLOB price history), versus the
  // price we took (whale's alert price + half a cent). Open bets also get the current price each run.
  const CLOB = "https://clob.polymarket.com";
  const tokOf = async b => {
    if (b.tok) return b.tok;
    const [, cid, si] = b.pk.split("|"), i = +si;
    const m = clobMarkets.get(cid) || await getJSON(`${CLOB}/markets/${cid}`, 2).catch(() => null);
    const toks = (m && m.tokens) || [], t = (b.outcome && toks.find(x => x.outcome === b.outcome)) || toks[i];
    if (t && t.token_id){ b.tok = t.token_id; if (!b.outcome && t.outcome) b.outcome = t.outcome; }
    return b.tok || null;
  };
  const taken = b => b.ask || Math.min(0.99, b.q + FL.SLIP);
  const setClv = b => { if (b.close == null) return; const e = taken(b); b.clv = r2((b.close - e) * 100 * 100) / 100; b.clvPct = r2((b.close - e) / e * 100); };
  if (typeof elapsed !== "function" || elapsed() < 600) {
    if (paper.clvV !== 3){ logged.forEach(b => { b.close = null; b.clv = null; b.clvPct = null; b.closeTries = 0; }); paper.clvV = 3; }
    const needClose = logged.filter(b => b.close == null && nowS >= b.start + 120 && (b.closeTries || 0) < 12);
    await pool(needClose, 4, async b => {
      try {
        const tok = await tokOf(b); if (!tok) { b.closeTries = (b.closeTries || 0) + 1; return; }
        // Data API v2 price history (CLOB's was retired): 1-minute points kept 7 days, 5-minute 60 days
        const hist = async (from, bucket) => { const r = await getJSON(`https://data-api.polymarket.com/v2/prices-history?token_id=${tok}&start=${from}&end=${b.start + 60}&bucket_seconds=${bucket}`, 2);
          // strictly before the start: Polymarket clears the book at kickoff and the start minute can print a junk price
          return ((r && r.data) || []).filter(x => x.timestamp < b.start && x.price > 0 && x.price < 1).sort((a, c) => a.timestamp - c.timestamp); };
        let pts = await hist(b.start - 1800, 60);
        if (!pts.length) pts = await hist(b.start - 12 * 3600, 300);
        // median of the last three prices before the start, so one stray print can't set the close
        if (pts.length){ const tail = pts.slice(-3).map(x => +x.price).sort((a, c) => a - c); b.close = +tail[Math.floor(tail.length / 2)].toFixed(4); b.closeAt = pts[pts.length - 1].timestamp; setClv(b); }
        else b.closeTries = (b.closeTries || 0) + 1;
      } catch { b.closeTries = (b.closeTries || 0) + 1; }
    });
    const needNow = logged.filter(b => !b.result && nowS < b.start);
    await pool(needNow, 4, async b => {
      try { const tok = await tokOf(b); if (!tok) return;
        const m = await getJSON(`${CLOB}/midpoint?token_id=${tok}`, 2); const v = m && +m.mid;
        if (v > 0 && v < 1){ b.now = +v.toFixed(4); b.nowAt = nowS; if (b.seenPx == null && nowS - b.seen < 900) b.seenPx = b.now; } } catch {}
    });
  }
  logged.forEach(setClv);
  // Polymarket US: what this same bet cost there when it was logged (only within 30 minutes, so it's a price you could have had)
  if (elapsed() < 660) {
    const need = logged.filter(b => !b.us && !b.result && nowS < b.start && nowS - b.seen < 1800 && usLinks[b.slug]), evs = new Map(), miss = [];
    await pool([...new Set(need.map(b => usLinks[b.slug]))], 3, async s => { try { const j = await getJSON(`https://gateway.polymarket.us/v1/events/slug/${s}`, 2); evs.set(s, ((j && j.event) || j || {}).markets || []); } catch {} });
    await pool(need, 4, async b => { try {
      const m = usMarket(evs.get(usLinks[b.slug]), b.title, b.outcome); if (!m){ miss.push(`${b.title} / ${b.outcome}`); return; }
      const px = usPrice(await getJSON(`https://gateway.polymarket.us/v1/markets/${m.slug}/bbo`, 2), m.long);
      if (px) b.us = { slug: m.slug, px, at: now() }; else miss.push(`${m.slug} no price`);
    } catch (e) { miss.push(`${b.title}: ${e.message}`); } });
    console.log(`Paper on Polymarket US: ${need.filter(b => b.us).length} of ${need.length} new bets priced.`, need.filter(b => b.us).map(b => `${b.title} / ${b.outcome} ${b.q} -> ${b.us.slug} ${b.us.px}`).join("; "), miss.length ? "Missed: " + miss.slice(0, 8).join("; ") : "");
  }
  paper.walletNames = Object.fromEntries([...new Set(paper.skill.map(b => b.filters[0]))].map(w => [w, (feedTrades.find(t => t.wallet === w) || {}).name || (paper.walletNames || {})[w] || w.slice(0, 6) + "…" + w.slice(-4)]));
  paper.names = Object.fromEntries(FL.PRESETS.map(p => [p.id, p.name]));
  paper.updated = meta.updated;
  fs.writeFileSync(`${STORE}/paper.json`, JSON.stringify(paper));
  { const c = paper.bets.filter(b => b.clvPct != null); console.log(`Paper: ${paper.bets.length} bets, ${paper.bets.filter(b => b.result).length} settled, ${c.length} with a closing line, avg CLV ${c.length ? (c.reduce((a, b) => a + b.clvPct, 0) / c.length).toFixed(2) : "—"}%.`); }
  console.log(`Best filters: ${filters.length} records from ${picks.length} settled bets, ${filters.filter(f => f.net > 0).length} positive after fees.`);
} catch (e) { errors.push("best.json: " + e.message); console.log("best.json failed:", e.message); }
const counts = Object.fromEntries(Object.entries(months).map(([m, o]) => [m, Object.keys(o).length]));
fs.writeFileSync(`${STORE}/index.json`, JSON.stringify({ updated: meta.updated, months: Object.keys(months).sort(), parts, lite, counts, pending: Object.keys(pending).length, meta }));
console.log('Kalshi check:', JSON.stringify(kDiag));
console.log(`Polymarket ${pm.length}, Kalshi ${k.length} fills this run. Settled ${Object.values(counts).reduce((a, b) => a + b, 0)}, pending ${Object.keys(pending).length}. Errors: ${errors.length}`);

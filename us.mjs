// Finds the exact Polymarket US line for a paper bet, or null when it isn't certain (wrong lines are worse than none).
// Covers full-game moneylines, spreads and totals. Titles look like "Spread: Hawks (-4.5)", "A vs. B: O/U 218.5", "A vs. B".
const words = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").split(" ").filter(w => w.length >= 2);
const PART = /half|quarter|period|inning|_map|_set_|_set$|first|player|_1h|_2h|_1q|team_total/i;
const kind = m => { const t = `${m.sportsMarketTypeV2 || ""} ${m.marketType || ""}`.toLowerCase(); return /spread/.test(t) ? "spread" : /total/.test(t) ? "total" : /moneyline/.test(t) ? "ml" : null; };
function teamSide(sides, outcome){
  if (sides.length !== 2) return null;
  const want = words(outcome), score = sides.map(s => { const t = s.team || {}, w = new Set(words([t.name, t.safeName, t.alias, s.team ? "" : s.description].join(" "))); return want.filter(x => w.has(x)).length; });
  return score[0] === score[1] ? null : sides[score[0] > score[1] ? 0 : 1];
}
export function usMarket(markets, title, outcome){
  if (!outcome) return null;
  const sp = /^Spread: (.+) \(([+-][\d.]+)\)$/.exec(title), ou = / vs\.? [^:]+: O\/U ([\d.]+)$/.exec(title), ml = !title.includes(":") && / vs\.? /.test(title);
  const want = sp ? "spread" : ou ? "total" : ml ? "ml" : null; if (!want) return null;
  const hits = [];
  for (const m of markets || []){
    if (m.closed || kind(m) !== want || PART.test(m.sportsMarketType || "")) continue;
    const sides = m.marketSides || []; let s = null;
    if (want === "total"){ if (Math.abs(+m.line - +ou[1]) < 1e-6) s = sides.find(x => String(x.description).toLowerCase() === outcome.toLowerCase()); }
    else { s = teamSide(sides, outcome);
      if (s && want === "spread"){ const line = outcome === sp[1] ? +sp[2] : -sp[2]; if (Math.abs(parseFloat(s.description) - line) > 1e-6) s = null; } }
    if (s) hits.push({ slug: m.slug, long: !!s.long, type: m.sportsMarketType });
  }
  return hits.length === 1 ? hits[0] : null;
}
// One book per line: the long side buys at the ask, the other side buys at 1 - bid
export function usPrice(bbo, long){
  const n = x => x == null ? NaN : +(typeof x === "object" ? x.value : x), d = (bbo && bbo.marketData) || {}, p = long ? n(d.bestAsk) : 1 - n(d.bestBid);
  return p > 0.01 && p < 0.99 ? +p.toFixed(4) : null;
}

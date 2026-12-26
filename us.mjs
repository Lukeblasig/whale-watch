// Finds the exact Polymarket US line for a paper bet, or null when it isn't certain (wrong lines are worse than none).
// Covers moneylines, spreads, totals, first halves, and soccer win / draw / both teams to score. Titles look like "Spread: Hawks (-4.5)", "A vs. B: O/U 218.5", "A vs. B".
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
  const half = /\b1H\b|1st Half/i.test(title), t = title.replace(/\b1H\b\s*|1st Half\s*/i, "");
  const sp = /^Spread: (.+) \(([+-][\d.]+)\)$/.exec(t), ou = / vs\.? [^:]+: O\/U ([\d.]+)$/.exec(t), draw = / end in a draw/i.test(t), win = /^Will (.+?) win on /i.exec(t), btts = /: Both Teams to Score$/i.test(t);
  const ml = !half && !draw && !win && !t.includes(":") && / vs\.? /.test(t);
  const want = sp ? "spread" : ou ? "total" : draw || win ? "result" : btts ? "btts" : ml ? "ml" : null; if (!want) return null;
  const hits = [];
  for (const m of markets || []){
    const type = m.sportsMarketType || "", sides = m.marketSides || []; let s = null;
    if (m.closed || (half ? !/first_half/i.test(type) : PART.test(type))) continue;
    const yes = () => sides.find(x => String(x.description).toLowerCase() === outcome.toLowerCase());
    if (want === "result"){ // soccer: one yes/no market each for home, draw and away
      if (half || !/full_time_winner/i.test(type)) continue;
      const team = sides[0] && sides[0].team;
      if (draw){ if (!team) s = yes(); }
      else if (team){ const w = new Set(words([team.name, team.safeName].join(" "))), n = words(win[1]).filter(x => w.has(x)).length; if (n) hits.push({ slug: m.slug, long: !!(yes() || {}).long, type, n, ok: !!yes() }); continue; }
    }
    else if (want === "btts"){ if (/game_btts$/i.test(type)) s = yes(); }
    else if (kind(m) !== want) continue;
    else if (want === "total"){ if (Math.abs(+m.line - +ou[1]) < 1e-6 && !sides.some(x => x.team)) s = yes(); } // a side with a team = that team's own total
    else { s = teamSide(sides, outcome);
      if (s && want === "spread"){ const line = outcome === sp[1] ? +sp[2] : -sp[2]; if (Math.abs(parseFloat(s.description) - line) > 1e-6) s = null; } }
    if (s) hits.push({ slug: m.slug, long: !!s.long, type });
  }
  if (win){ hits.sort((a, b) => b.n - a.n); return hits[0] && hits[0].ok && (!hits[1] || hits[0].n > hits[1].n) ? hits[0] : null; }
  return hits.length === 1 ? hits[0] : null;
}
// One book per line: the long side buys at the ask, the other side buys at 1 - bid
export function usPrice(bbo, long){
  const n = x => x == null ? NaN : +(typeof x === "object" ? x.value : x), d = (bbo && bbo.marketData) || {}, p = long ? n(d.bestAsk) : 1 - n(d.bestBid);
  return p > 0.01 && p < 0.99 ? +p.toFixed(4) : null;
}

// Combo Edge: turns the Polymarket US games Whale Watch already downloads into a small file of combo-ready legs (combos.json).
// It only reads public prices. combos.html does the maths, using the measured correlations in combo-model.json.
const KIND = {
  football_player_passing_yards: "pass_yds", football_player_passing_attempts: "pass_att", football_player_passing_completions: "comp", football_player_passing_touchdowns: "pass_td", football_player_interceptions_thrown: "int",
  football_player_rushing_yards: "rush_yds", football_player_rushing_attempts: "rush_att", football_player_receiving_yards: "rec_yds", football_player_receptions: "rec", football_player_touchdowns: "td",
  basketball_player_points: "points", basketball_player_rebounds: "rebounds", basketball_player_assists: "assists", basketball_player_threes: "tpm", basketball_player_points_rebounds_assists: "pra",
  hockey_player_goals: "goals", hockey_player_assists: "assists", hockey_player_points: "points",
};
const LEAGUES = new Set(["nfl", "nba", "nhl"]);
const PART = /half|quarter|period|first|second|third|fourth|_1h|_2h|_1q|regulation|60_min/i;
const num = x => x == null || x === "" ? NaN : +(typeof x === "object" ? x.value : x);
const r3 = x => Math.round(x * 1000) / 1000;

export function legsOf(e) {
  const lg = String(e.slug || "").split("-")[0], teams = e.teams || [], idx = id => teams.findIndex(t => String(t.id) === String(id)), by = new Map(), out = [];
  for (const m of e.markets || []) {
    if (m.closed || m.hidden || m.active === false || m.comboEnabled === false) continue;
    const bid = num(m.bestBidQuote ?? m.bestBid), ask = num(m.bestAskQuote ?? m.bestAsk);
    if (!(bid > 0.02 && ask < 0.98 && ask > bid && ask - bid <= 0.08)) continue; // an empty or wide book isn't a real price
    const type = m.sportsMarketType || "", kind = KIND[type], md = m.metadata || {}, mid = (bid + ask) / 2;
    if (kind) {
      const t = idx(md.teamId); if (t < 0 || !md.playerName) continue;
      const k = md.playerName + "|" + kind; (by.get(k) || by.set(k, []).get(k)).push([kind, md.playerName, t, +m.line, r3(bid), r3(ask), Math.abs(mid - 0.5)]);
      continue;
    }
    if (PART.test(type) || /player/.test(type)) continue;
    const all = `${type} ${m.sportsMarketTypeV2 || ""} ${m.marketType || ""}`.toLowerCase(), long = (m.marketSides || []).find(s => s.long) || {}, t = idx(long.teamId ?? (long.team || {}).id);
    if (/moneyline/.test(all)) { if (t >= 0) out.push(["win", "", t, 0, r3(bid), r3(ask)], ["win", "", 1 - t, 0, r3(1 - ask), r3(1 - bid)]); }
    else if (/spread/.test(all)) { if (t >= 0) (by.get("margin") || by.set("margin", []).get("margin")).push(["margin", "", t, parseFloat(long.description), r3(bid), r3(ask), Math.abs(mid - 0.5)]); }
    else if (/total/.test(all) && +m.line > 0 && /^(over|yes)$/i.test(long.description || "")) {
      const tt = md.teamId != null ? idx(md.teamId) : t, k = tt >= 0 ? "tt" + tt : "over";
      if (tt >= 0 && (!/team/.test(all) || +m.line < { nfl: 9, nba: 70, nhl: 0 }[lg])) continue; // "team total" also covers touchdowns, sacks and so on; only points count here
      (by.get(k) || by.set(k, []).get(k)).push([tt >= 0 ? "team_total" : "over", "", tt, +m.line, r3(bid), r3(ask), Math.abs(mid - 0.5)]);
    }
  }
  // each stat keeps the lines closest to a coin flip
  for (const [k, l] of by) out.push(...l.sort((a, b) => a[6] - b[6]).slice(0, k.includes("|") ? 2 : 1).filter(x => x[6] <= 0.32).map(x => x.slice(0, 6)));
  return out;
}

export async function buildCombos(events, getJSON, nowS = Date.now() / 1000) {
  const games = events.map(e => ({ e, lg: String(e.slug || "").split("-")[0], t: Date.parse(e.startTime || e.startDate) / 1000 }))
    .filter(g => LEAGUES.has(g.lg) && (g.e.teams || []).length === 2 && !g.e.ended && !g.e.live && g.t > nowS && g.t < nowS + (g.lg === "nfl" ? 6 : 2) * 86400).sort((a, b) => a.t - b.t);
  // if the games list came without player props, ask for that game on its own (soonest first, with football moved up)
  const thin = games.filter(g => !(g.e.markets || []).some(m => KIND[m.sportsMarketType])).map((g, i) => ({ g, i: i - (g.lg === "nfl" ? 12 : 0) })).sort((a, b) => a.i - b.i).map(x => x.g).slice(0, 28);
  let i = 0; await Promise.all([0, 1, 2, 3].map(async () => { while (i < thin.length) { const g = thin[i++]; try { const j = await getJSON(`https://gateway.polymarket.us/v1/events/slug/${g.e.slug}`, 2), e = (j && j.event) || j; if (e && e.markets) g.e = { ...e, teams: (e.teams || []).length === 2 ? e.teams : g.e.teams }; } catch {} } }));
  return { updated: Math.floor(nowS), games: games.map(g => ({ s: g.e.slug, l: g.lg, t: g.t, a: g.e.teams.map(t => (t.displayAbbreviation || t.abbreviation || t.name || "").toUpperCase()), legs: legsOf(g.e) })).filter(g => g.legs.some(l => l[1])) };
}

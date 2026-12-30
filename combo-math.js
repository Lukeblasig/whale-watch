// The maths behind Combo Edge. Works in the page and in Node tests.
(function (root) {
  const GX = [-0.9815606342467192, -0.9041172563704749, -0.7699026741943047, -0.5873179542866175, -0.3678314989981802, -0.1252334085114689, 0.1252334085114689, 0.3678314989981802, 0.5873179542866175, 0.7699026741943047, 0.9041172563704749, 0.9815606342467192];
  const GW = [0.0471753363865118, 0.1069393259953184, 0.1600783285433462, 0.2031674267230659, 0.2334925365383548, 0.2491470458134028, 0.2491470458134028, 0.2334925365383548, 0.2031674267230659, 0.1600783285433462, 0.1069393259953184, 0.0471753363865118];
  // inverse of the normal curve (Acklam)
  function qnorm(p) {
    const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239], b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572],
      c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783], d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
    if (p < 0.02425) { const q = Math.sqrt(-2 * Math.log(p)); return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
    if (p > 1 - 0.02425) return -qnorm(1 - p);
    const q = p - 0.5, r = q * q; return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  }
  // chance both legs win, given each leg's own chance and their correlation
  function both(p1, p2, r) {
    const a = qnorm(p1), b = qnorm(p2); let s = 0;
    for (let i = 0; i < 12; i++) { const t = (GX[i] + 1) / 2 * r, o = 1 - t * t; s += GW[i] / 2 * r * Math.exp(-(a * a - 2 * t * a * b + b * b) / (2 * o)) / (2 * Math.PI * Math.sqrt(o)); }
    return Math.min(p1, p2, Math.max(0, p1 * p2 + s));
  }
  // fixed random draws, so the same combo always shows the same number
  const DRAWS = 16384, Z = new Float32Array(DRAWS * 4); { let s = 12345; const u = () => (s = (s * 1664525 + 1013904223) >>> 0, (s + 0.5) / 4294967296); for (let i = 0; i < DRAWS * 2; i++) { const q = Math.sqrt(-2 * Math.log(u())), t = 2 * Math.PI * u(); Z[2 * i] = q * Math.cos(t); Z[2 * i + 1] = q * Math.sin(t); } }
  function all(ps, R, draws = DRAWS) {
    const n = ps.length; if (n === 2) return both(ps[0], ps[1], R[0][1]);
    let L = null; for (let shrink = 1; shrink > 0.3 && !L; shrink -= 0.05) { // pairs measured one at a time may not fit together exactly
      const M = ps.map((_, i) => ps.map((_, j) => i === j ? 1 : R[i][j] * shrink)), l = ps.map(() => new Float64Array(n)); let ok = true;
      for (let i = 0; i < n && ok; i++) for (let j = 0; j <= i; j++) { let s = M[i][j]; for (let k = 0; k < j; k++) s -= l[i][k] * l[j][k]; if (i === j) { if (s <= 1e-6) { ok = false; break; } l[i][i] = Math.sqrt(s); } else l[i][j] = s / l[j][j]; }
      if (ok) L = l;
    }
    if (!L) return ps.reduce((a, b) => a * b, 1);
    const q = ps.map(qnorm); let hit = 0;
    for (let d = 0; d < draws; d++) { let ok = 1; for (let i = 0; i < n && ok; i++) { let x = 0; for (let k = 0; k <= i; k++) x += L[i][k] * Z[d * 4 + k]; if (x >= q[i]) ok = 0; } hit += ok; }
    return hit / draws;
  }
  // fee per $1-payout share when buying a combo at price q
  const FEES = {
    app: q => q * (0.11 * (1 - q) + 0.06 * (1 - q) ** 4) + 0.6 * q ** 8 * q * (1 - q),
    api: (q, now = Date.now()) => (q * (0.0695 * (1 - q) + 0.06 * (1 - q) ** 4) + 0.6 * q ** 8 * q * (1 - q)) * (now < Date.parse("2027-01-01T05:00:00Z") ? 0.3 : 1), // 70% back through Dec 31, 2026
    kalshi: q => 0.07 * q * (1 - q),
    none: () => 0,
  };
  const ev = (chance, payout, fee) => { const q = 1 / payout; return chance / (q + FEES[fee](q)) - 1; };
  function takeAt(chance, fee) { let lo = 0.001, hi = 0.999; for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; m + FEES[fee](m) < chance ? lo = m : hi = m; } return 1 / lo; }

  // ---- which legs go together ----
  function classify(g) { // football: a passer is a QB, a player with a real rushing line is an RB, everyone else is a receiver
    const P = {}; g.legs.forEach(l => { if (l[1]) (P[l[1] + l[2]] = P[l[1] + l[2]] || {})[l[0]] = l[3]; });
    const cls = {}; for (const k in P) cls[k] = g.l !== "nfl" ? (g.l === "nba" ? "P" : "S") : P[k].pass_yds || P[k].pass_att || P[k].comp || P[k].pass_td || P[k].int ? "QB" : (P[k].rush_yds || 0) >= 15 || P[k].rush_att ? "RB" : "REC";
    if (g.l === "nfl") for (const t of [0, 1]) { const top = Object.keys(P).filter(k => cls[k] === "REC" && k.endsWith(t) && P[k].rec_yds).sort((a, b) => P[b].rec_yds - P[a].rec_yds)[0]; if (top) cls.top = Object.assign(cls.top || {}, { [top]: 1 }); }
    return cls;
  }
  const NEST = { nhl: [["goals", "points"], ["assists", "points"]], nba: [["points", "pra"], ["rebounds", "pra"], ["assists", "pra"]] };
  function relation(model, g, cls, x, y) { // -> { r: correlation if both are YES, key } or null
    const M = model[g.l], G = l => !l[1], px = x[1] + x[2], py = y[1] + y[2];
    if (G(x) && G(y)) return null;
    if (!G(x) && px === py) { if (x[0] === y[0]) return null; if ((NEST[g.l] || []).some(([part, sum]) => (x[0] === part && y[0] === sum && y[3] <= x[3]) || (y[0] === part && x[0] === sum && x[3] <= y[3]))) return null; } // one leg already guarantees the other
    const nm = l => { if (l[1]) return cls[l[1] + l[2]] + "." + (g.l === "nhl" && l[0] === "points" && l[3] >= 2 ? "points2" : l[0]);
      if (l[0] === "margin") return "G." + (g.l === "nfl" ? "cover" : g.l === "nhl" ? "pl15" : "win"); if (l[0] === "team_total" && g.l === "nhl") return "G." + (l[3] >= 3 ? "team_o35" : "team_o25"); return "G." + l[0]; };
    const rel = !G(x) && px === py ? "s" : x[2] === y[2] || x[0] === "over" || y[0] === "over" ? "t" : "o", a = nm(x), b = nm(y), no1 = k => rel === "t" && (cls.top || {})[px in cls.top ? px : py] && M[k.replace("|REC.", "|REC1.")] ? k.replace("|REC.", "|REC1.") : k, key = M[`${rel}|${a}|${b}`] ? `${rel}|${a}|${b}` : `${rel}|${b}|${a}`, m = M[cls.top ? no1(key) : key];
    // Football game script depends on who is favored: an underdog that keeps it close runs its lead back a lot more, and its opponent throws more.
    if (g.l === "nfl" && G(x) !== G(y)) { const s = G(x) ? x : y, w = G(x) ? y : x, wins = [0, 1].map(t => { const l = g.legs.find(l => l[0] === "win" && l[2] === t); return l ? (l[4] + l[5]) / 2 : 0.5; });
      if ((s[0] === "margin" || s[0] === "win") && (w[0] === "rush_att" || w[0] === "pass_att") && Math.min(...wins) < 0.45) { const dog = wins[0] < wins[1] ? 0 : 1, flip = s[2] === dog ? 1 : -1, own = w[2] === dog, big = wins[dog] < 0.3;
        const lead = w[0] === "pass_att" || !g.legs.some(l => l[0] === "rush_att" && l[2] === w[2] && l[1] !== w[1] && l[3] > w[3]);
        const v = w[0] === "rush_att" ? (own ? [0.53, 0.1] : [-0.24, 0.1]) : own ? (big ? [0, 0] : [-0.12, 0.09]) : [0.34, 0.11];
        if (lead) { const r = Math.max(0, Math.abs(v[0]) - v[1]) * Math.sign(v[0]) * flip; return r ? { r, key: key } : null; } } }
    return m ? { r: Math.sign(m[0]) * Math.max(0, Math.abs(m[0]) - m[1]), key } : null; // one standard error off, to stay on the safe side
  }

  // Best combos of n legs in one game. side = 1 (YES) or 0 (NO).
  function find(model, g, n, { lo = 0.3, hi = 0.75, keep = 5, yes = false } = {}) {
    const cls = classify(g), S = [];
    g.legs.forEach((l, i) => { const mid = (l[4] + l[5]) / 2; for (const side of l[0] === "win" || (yes && l[1]) ? [1] : [1, 0]) { const p = side ? mid : 1 - mid; if (p >= lo && p <= hi) S.push({ i, l, side, p, ask: side ? l[5] : 1 - l[4] }); } });
    const C = new Map(), rho = (x, y) => { const a = Math.min(x.i, y.i), b = Math.max(x.i, y.i), k = a * 1000 + b; if (!C.has(k)) C.set(k, x.i === y.i ? null : relation(model, g, cls, g.legs[a], g.legs[b])); const c = C.get(k); return c && { r: x.side === y.side ? c.r : -c.r, key: c.key }; };
    const make = L => { const R = L.map(() => L.map(() => 1)), keys = []; for (let i = 0; i < L.length; i++) for (let j = 0; j < i; j++) { const c = rho(L[i], L[j]); R[i][j] = R[j][i] = c ? c.r : 0; if (c) keys.push(c.key); }
      const ps = L.map(x => x.p), p = all(ps, R, L.length > 2 ? 3000 : undefined), flat = ps.reduce((a, b) => a * b, 1); return { g, legs: L, R, key: keys[0], p, flat, lift: p / flat, open: 1 / L.reduce((a, x) => a * x.ask, 1), room: ev(p, 1 / L.reduce((a, x) => a * x.ask, 1), "app") }; };
    let pool = [];
    for (let i = 0; i < S.length; i++) for (let j = i + 1; j < S.length; j++) { const c = rho(S[i], S[j]); if (c && c.r >= 0.08) pool.push(make([S[i], S[j]])); }
    pool.sort((a, b) => b.room - a.room);
    for (let k = 3; k <= n; k++) { const seen = new Set(), next = [];
      for (const c of pool.slice(0, 60)) for (const x of S) {
        if (c.legs.some(y => y.i === x.i || (x.l[1] && y.l[1] === x.l[1]) || (!x.l[1] && !y.l[1]))) continue;
        if (c.legs.some(y => (rho(x, y) || { r: 0 }).r < 0) || !c.legs.some(y => (rho(x, y) || { r: 0 }).r >= 0.08)) continue;
        const id = [...c.legs, x].map(y => y.i * 2 + y.side).sort((a, b) => a - b).join(); if (seen.has(id)) continue; seen.add(id); next.push(make([...c.legs, x]));
      } pool = next.sort((a, b) => b.room - a.room); }
    const used = {}, out = []; let solo = 0; // spread the list across players instead of repeating one star
    for (const c of pool) { const people = c.legs.filter(x => x.l[1]).map(x => x.l[1]), one = new Set(people).size < people.length; if (one && solo >= 1) continue; /* one same-player combo per game */ const ids = c.legs.map(x => x.l[1] ? x.l[1] : x.l[0] + x.l[2]), set = "set" + [...ids].sort().join(); if (used[set] || ids.some(x => (used[x] || 0) >= (n > 2 ? 3 : 2))) continue; used[set] = 1; ids.forEach(x => used[x] = (used[x] || 0) + 1); if (one) solo++; if (n > 2) c.p = all(c.legs.map(x => x.p), c.R); out.push(c); if (out.length >= keep) break; }
    return out;
  }
  const api = { qnorm, both, all, FEES, ev, takeAt, classify, relation, find };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.CM = api;
})(typeof self !== "undefined" ? self : this);

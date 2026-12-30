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

  // ---- each player's own games (history branch, built nightly by history.py) ----
  const norm = s => String(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[.'\u2019]/g, "").replace(/\b(jr|sr|ii|iii|iv)\b/g, "").replace(/[^a-z]+/g, " ").trim();
  const initial = n => n.replace(/^(\S)\S*/, "$1"); // NHL box scores say "N. MacKinnon"
  function History(lg, d) {
    const key = n => norm(lg === "nhl" ? initial(String(n).trim()) : n), by = {}, X = [...d.stats]; d.players.forEach((n, i) => (by[key(n)] = by[key(n)] || []).push(i));
    if (lg === "nba") X.push("pra"); if (lg === "nhl") X.push("points");
    const log = d.players.map(() => new Map()); // player -> game -> stats
    d.games.forEach((g, gi) => g[7].forEach(p => { const v = p.slice(1); if (lg === "nba") v.push(v[0] + v[1] + v[2]); if (lg === "nhl") v.push(v[0] + v[1]); log[p[0]].set(gi, v); }));
    const res = {}, find = (name, team) => { const c = by[key(name)] || []; if (c.length < 2) return c[0]; const last = i => d.games[Math.max(...log[i].keys())][1]; const t = c.filter(i => last(i) === team); return t.length === 1 ? t[0] : undefined; }; // two players with one name: only use it when the team settles which
    const above = (i, s) => res[i + s] || (res[i + s] = (() => { const k = X.indexOf(s), o = new Map(), q = []; for (const [gi, v] of log[i]) { if (q.length >= 5) o.set(gi, v[k] - q.slice(-10).reduce((a, b) => a + b, 0) / Math.min(10, q.length)); q.push(v[k]); } return o; })()); // each game against his own recent average
    const pearson = P => { const n = P.length, mx = P.reduce((a, p) => a + p[0], 0) / n, my = P.reduce((a, p) => a + p[1], 0) / n; let a = 0, b = 0, c = 0; for (const [x, y] of P) { a += (x - mx) * (y - my); b += (x - mx) ** 2; c += (y - my) ** 2; } return b && c ? Math.max(-0.95, Math.min(0.95, a / Math.sqrt(b * c))) : null; };
    return {
      // moves the league-average correlation toward this player's own, only for the pairs where that predicted later games better
      blend(own, g, x, y, r) {
        const G = l => !l[1], rel = G(x) || G(y) ? "g" : x[1] === y[1] ? "s" : "t"; if (rel === "t" && x[2] !== y[2]) return r;
        const s = l => l[0] === "margin" ? "win" : l[0] === "over" ? "total" : l[0], o = own && own[[rel, ...[s(x), s(y)].sort()].join("|")]; if (!o) return r;
        const pl = [x, y].filter(l => !G(l)), ix = pl.map(l => find(l[1], g.a[l[2]])); if (ix.some(i => i === undefined)) return r;
        const A = above(ix[0], pl[0][0]), P = []; if (rel === "g") { const t = G(x) ? x : y, sign = t[0] === "over" || t[2] === pl[0][2] ? 1 : -1; for (const [gi, v] of A) { const q = d.games[gi]; if (q[5] != null) P.push([sign * (t[0] === "over" ? q[3] + q[4] - q[6] : q[3] - q[4] - q[5]), v]); } }
        else { const B = above(ix[1], pl[1][0]); for (const [gi, v] of A) if (B.has(gi)) P.push([v, B.get(gi)]); }
        if (P.length < 12) return r; const c = pearson(P); if (c == null) return r;
        const flip = rel === "g" && (G(x) ? x : y)[0] !== "over" && x[2] !== y[2] ? -1 : 1, w = o[2] * o[1] / (o[1] + 1 / (P.length - 3));
        return Math.max(-0.95, Math.min(0.95, Math.tanh(Math.atanh(r) + w * (Math.atanh(c) - flip * o[0]))));
      },
      // how often these exact legs all hit in the same game
      hits(g, legs) {
        const pl = legs.filter(s => s.l[1]), ix = pl.map(s => find(s.l[1], g.a[s.l[2]])); if (!pl.length || ix.some(i => i === undefined)) return null; const same = pl.every(s => s.l[2] === pl[0].l[2]); if (!same) return null;
        let n = 0, k = 0; for (const gi of log[ix[0]].keys()) { if (!ix.every(i => log[i].has(gi))) continue; const q = d.games[gi]; n++;
          if (legs.every(s => { const l = s.l, mine = l[2] === pl[0].l[2], f = mine ? q[3] : q[4], a = mine ? q[4] : q[3];
            const yes = l[1] ? log[ix[pl.indexOf(s)]].get(gi)[X.indexOf(l[0])] >= l[3] : l[0] === "win" ? f > a : l[0] === "margin" ? f - a + l[3] > 0 : l[0] === "over" ? f + a > l[3] : f > l[3]; return yes === !!s.side; })) k++; }
        return n >= 8 ? [k, n] : null;
      },
    };
  }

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
    const own = r => g.h ? g.h.blend((model.own || {})[g.l], g, x, y, r) : r;
    return m ? { r: Math.max(0, Math.abs(own(m[0])) - m[1]) * Math.sign(own(m[0])), key } : null; // one standard error off, to stay on the safe side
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
  const api = { History, qnorm, both, all, FEES, ev, takeAt, classify, relation, find };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.CM = api;
})(typeof self !== "undefined" ? self : this);

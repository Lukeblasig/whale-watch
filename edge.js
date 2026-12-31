// Every NFL leg type with its line set to 50/50, played out in 64,000 simulated games (edge.bin: one byte per leg per game, 0-249 = how high it landed).
// Built from 2,734 real games since 2017; the real games sit behind the simulated ones as a check.
(function (root) {
  const T = [["F", "Favorite"], ["D", "Underdog"]], ST = { Qa: "QB pass attempts", Qc: "QB completions", Qy: "QB pass yards", Qt: "QB pass TDs", Qr: "QB rush yards", Ra: "RB carries", Ry: "RB rush yards", Rc: "RB catches", Rr: "RB receiving yards",
    Ba: "No. 2 RB carries", By: "No. 2 RB rush yards", Wc: "No. 1 WR catches", Wy: "No. 1 WR yards", Xc: "No. 2 WR catches", Xy: "No. 2 WR yards", Tc: "TE catches", Ty: "TE yards" };
  const GAME = { sp: ["Favorite covers", "Underdog covers"], t: ["Game total over", "Game total under"], h: ["Favorite covers 1st half", "Underdog covers 1st half"], q: ["Favorite covers 1st quarter", "Underdog covers 1st quarter"] };
  const name = (k, v) => GAME[k] ? GAME[k][v ? 0 : 1] : `${k[0] === "F" ? "Favorite" : "Underdog"} ${ST[k.slice(1)]} ${v ? "over" : "under"}`;
  const G = k => k === "sp" || k === "h" || k === "q", pass = s => /^Q[acyt]$/.test(s), cat = s => /^[WXT]/.test(s) || s === "Rc" || s === "Rr";
  // the pairs everybody knows: one player twice, a QB with his own receivers, one side winning two parts of the game
  function plain(a, b) { if (G(a) && G(b)) return true; if (GAME[a] || GAME[b] || a[0] !== b[0]) return false; const x = a.slice(1), y = b.slice(1); return x[0] === y[0] || pass(x) && cat(y) || pass(y) && cat(x); }
  // which Kalshi payouts a pair is judged by
  function kind(a, b) { const f = k => ({ sp: "game", t: "total", h: "1H", q: "1Q" })[k] || k.slice(1).replace(/^B/, "R").replace(/^[XT]/, "W"); const z = [f(a), f(b)].sort().join("+"); return z + (GAME[a] || GAME[b] ? "" : a[0] === b[0] ? " same" : " opp"); }
  const fam = k => GAME[k] ? k : k[0] + (/^.Q[acy]/.test(k) ? "Q" : /^.Q/.test(k) ? k.slice(1) : /^.[WXT]/.test(k) || /^.R[cr]/.test(k) ? "W" : k[1]);
  const pop = x => { x -= x >>> 1 & 0x55555555; x = (x & 0x33333333) + (x >>> 2 & 0x33333333); return Math.imul(x + (x >>> 4) & 0x0F0F0F0F, 0x01010101) >>> 24; };
  function load(buf, J) {
    const U = new Uint8Array(buf), n = J.n, K = J.keys, W = n >> 5, C = K.length + 2, col = i => U.subarray(i * n, (i + 1) * n), rl = i => U.subarray(C * n + i * J.real, C * n + (i + 1) * J.real), B = [];
    K.forEach((k, i) => { const c = col(i), o = new Uint32Array(W), u = new Uint32Array(W); for (let g = 0; g < n; g++) (c[g] >= 125 ? o : u)[g >> 5] |= 1 << (g & 31); B.push(u, o); });
    let s0 = 0, s1 = W, nn = n; const from = J.parts.map((_, i) => J.parts.slice(0, i).reduce((s, x) => s + x, 0) >> 5);
    const count = A => { let s = 0; for (let w = s0; w < s1; w++) s += pop(A[w]); return s; }, meet = (A, D) => { const o = new Uint32Array(W); for (let w = s0; w < s1; w++) o[w] = A[w] & D[w]; return o; }, both = (A, D) => { let s = 0; for (let w = s0; w < s1; w++) s += pop(A[w] & D[w]); return s; };
    // legs as numbers: key * 2 + side
    const L = B.length; let two; const twos = {}, base = {}; let part = 0;
    // part 0 = any spread, 1 to 3 = small, middle, big; a leg is not exactly 50/50 inside a bucket, so links are measured against its own rate there
    function use(p) { part = p; s0 = p ? from[p - 1] : 0; s1 = p ? s0 + (J.parts[p - 1] >> 5) : W; nn = (s1 - s0) * 32; base[p] = base[p] || B.map(x => count(x) / nn); if (!twos[p]) { const T = Array.from({ length: L }, () => new Float32Array(L)); for (let a = 0; a < L; a++) for (let b = a + 1; b < L; b++) T[a][b] = T[b][a] = both(B[a], B[b]) / nn / base[p][a] / base[p][b]; twos[p] = T; } two = twos[p]; }
    use(0);
    const pl = K.map(a => K.map(b => plain(a, b))), res = K.map(a => K.map(b => J.types[kind(a, b)] || null));
    function make(ls, up) { let s = 0, m = 0, r = 0, p = false; for (let i = 0; i < ls.length; i++) for (let j = i + 1; j < ls.length; j++) { const a = ls[i] >> 1, b = ls[j] >> 1; m++; p = p || pl[a][b]; const q = res[a][b]; if (q) { s++; r += q[2]; } }
      // Kalshi's usual cut: slips of this very shape first, then (two legs only) the line through every payout collected, shifted by how that pair type runs
      const F = ls.map(l => fam(K[l >> 1]).replace(/^([FD])/, "$1.").replace(".B", ".R") + (l & 1 ? "+" : "-")).sort().join(), v = (J.live || []).find(x => [...x.legs].sort().join() === F), q = ls.length === 2 && s ? 1 - 1 / (1.14 * up ** 1.05 * Math.exp(r)) : null;
      const should = 1 - 1 / up, cut = v ? v.cut : q; return { ls, up, plain: p, should, cut, seen: v ? v.n : 0, score: cut === null ? up : up * (cut < should ? 10 : 0.01 * (1 - cut)), fam: ls.map(l => fam(K[l >> 1]) + (l & 1)).sort().join() }; }
    // a leg has to earn its place: the combo must be linked clearly more than the same combo without it
    const memo = {};
    function list(size, p = 0) {
      use(p); const id0 = size + "-" + p, z = base[p]; if (memo[id0]) return memo[id0]; const out = [];
      if (size === 2) { for (let a = 0; a < L; a++) for (let b = a + 1; b < L; b++) if (a >> 1 !== b >> 1 && two[a][b] > 1.05) out.push(make([a, b], two[a][b])); }
      else if (size === 3) { for (let a = 0; a < L; a++) for (let b = a + 1; b < L; b++) { if (a >> 1 === b >> 1) continue; let M = null; for (let c = b + 1; c < L; c++) { if (c >> 1 === b >> 1) continue; const x = two[a][b], y = two[a][c], v = two[b][c], top = Math.max(x, y, v); if (x + y + v - 2 < 1.12 || x + y + v - 2 < top) continue; M = M || meet(B[a], B[b]); const up = both(M, B[c]) / nn / z[a] / z[b] / z[c]; if (up > 1.12 && up > top * 1.04) out.push(make([a, b, c], up)); } } }
      else { const seen = new Set(), S = list(3, p), hid = S.filter(x => !x.plain).slice(0, 900), start = [...hid, ...S.filter(x => x.plain).slice(0, 300)]; for (const x of start) { let M = meet(meet(B[x.ls[0]], B[x.ls[1]]), B[x.ls[2]]); for (let d = 0; d < L; d++) { if (x.ls.some(l => l >> 1 === d >> 1)) continue; const ls = [...x.ls, d].sort((p, q) => p - q), id = ls.join(); if (seen.has(id)) continue; seen.add(id); const up = both(M, B[d]) / nn / ls.reduce((s, l) => s * z[l], 1); if (up > x.up * 1.05 && up > 1.3) out.push(make(ls, up)); } } }
      return memo[id0] = out.sort((x, y) => y.score - x.score);
    }
    // what kind of game a combo needs: how often the favorite covers and the total goes over when it hits
    function script(x) { let M = B[x.ls[0]]; for (const l of x.ls.slice(1)) M = meet(M, B[l]); const c = count(M), f = both(M, B[1]) / c - 0.5, o = both(M, B[3]) / c - 0.5; return Math.max(Math.abs(f), Math.abs(o)) < 0.06 ? "" : Math.abs(f) >= Math.abs(o) ? f > 0 ? "fav" : "dog" : o > 0 ? "high" : "low"; }
    const test = (l, g, c, real) => { const v = c[l.i][g]; if (l.lo !== undefined) return v - 100 >= l.lo && v - 100 <= l.hi; if (v === 255) return -1; const p = real ? 0.5 : l.p; return l.v ? v >= 250 * (1 - p) : v < 250 * p; };
    // legs: {i, v, p} or {i, lo, hi, p}; chance that all hit, with each leg at its own percent
    function price(legs, sp) { const c = K.map((_, i) => col(i)); c.push(col(K.length)); const S = col(K.length + 1), wt = Array.from({ length: 128 }, (_, i) => sp ? Math.exp(-(((i / 4 - sp) / 2.2) ** 2) / 2) : 1), one = legs.map(() => 0); let all = 0, N = 0; for (let g = 0; g < n; g++) { const w = wt[S[g]]; if (w < 0.01) continue; N += w; let ok = 1; for (let i = 0; i < legs.length; i++) { if (test(legs[i], g, c)) one[i] += w; else ok = 0; } if (ok) all += w; } const up = all / N / one.reduce((s, x) => s * x / N, 1); return { up, p: up * legs.reduce((s, l) => s * l.p, 1) }; }
    // the same legs in the real games, each at its middle line
    function real(legs) { const c = K.map((_, i) => rl(i)); c.push(rl(K.length)); const one = legs.map(() => 0); let N = 0, hit = 0; for (let g = 0; g < J.real; g++) { const t = legs.map(l => test(l, g, c, 1)); if (t.includes(-1)) continue; N++; let ok = 1; t.forEach((x, i) => { if (x) one[i]++; else ok = 0; }); hit += ok; } return { n: N, hit, base: one.reduce((s, x) => s * x / N, 1) * N }; }
    return { K, list, script, price, real, name, plain };
  }
  const api = { load, name, plain, kind, ST, GAME }; if (typeof module !== "undefined") module.exports = api; else root.EDGE = api;
})(typeof window !== "undefined" ? window : globalThis);

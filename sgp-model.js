// Plays out an NFL game many times: score first, then what that score does to every player's volume, then how the plays he shares with others move.
// Fitted by game from 2017 on (model-data.json). Lines are set so each single leg matches the price it is sold at; only the links come from the model.
(function (root) {
  const K = [-14, -7, 0, 7, 14, 21], P = 14; // game legs 0-13, then 14 player stats, same order as CP.LEGS
  function rng(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  function sim(M, sp, N = 40000) {
    const r = rng(7), cum = []; let s = 0; for (const w of M.w) cum.push(s += w);
    const pick = () => { const x = r() * s; let a = 0, b = cum.length - 1; while (a < b) { const m = a + b >> 1; cum[m] < x ? a = m + 1 : b = m; } return a; }, g = () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(6.2831853 * r());
    const m = new Float32Array(N), t = new Float32Array(N), q = new Float32Array(N), h = new Float32Array(N), z = Array.from({ length: P }, () => new Float32Array(N)), n = M.R.length;
    for (let i = 0; i < N; i++) {
      const k = pick(), j = pick(); let v = Math.round(sp + M.e[k][0] + 1.5 * g()); if (!v) v = r() < 0.65 ? 1 : -1; const tt = M.e[k][1] + 1.5 * g(); m[i] = v; t[i] = tt;
      const c = Math.max(-28, Math.min(35, v)), X = [1, c, ...K.map(a => Math.max(c - a, 0)), tt / 10, sp / 10];
      for (let a = 0; a < P; a++) { let y = M.R[j][a]; for (let b = 0; b < X.length; b++) y += X[b] * M.B[b][a]; z[a][i] = y + 0.3 * g(); }
      const f = (b, e) => Math.round(b[0] + b[1] * v + b[2] * sp + e + g()); q[i] = f(M.hb[0], M.hr[k][0]); h[i] = f(M.hb[1], M.hr[k][1]);
    }
    return { sp, N, m, t, q, h, z, w: new Float32Array(N).fill(1 / N) };
  }
  // what a game leg looks like on the scoreboard (first-half and quarter lines follow the spread, as in the combos tab)
  function hits(S, i, side, line) {
    const { m, t, q, h, sp, N } = S, o = new Uint8Array(N), H = line || Math.floor(sp * 0.58) + 0.5, Q = line || Math.floor(sp * 0.3) + 0.5, L = line || sp;
    const f = [k => m[k] > 0, k => m[k] > L, k => m[k] >= 1 && m[k] <= 6, k => m[k] >= 7 && m[k] <= 14, k => m[k] >= 15, k => m[k] <= -1 && m[k] >= -6, k => m[k] <= -7 && m[k] >= -14, null, k => h[k] > 0, k => h[k] < 0, k => h[k] > H, k => q[k] > 0, k => q[k] < 0, k => q[k] > Q][i];
    for (let k = 0; k < N; k++) o[k] = f(k) == side ? 1 : 0; return o;
  }
  const chance = (S, o) => { let s = 0; for (let k = 0; k < S.N; k++) if (o[k]) s += S.w[k]; return s; };
  // legs: [{b: bit, v: side, p: chance, line}] -> yes/no for every simulated game
  function setup(S, legs) {
    const score = legs.filter(l => l.b < 14 && l.b !== 7); score.forEach(l => l.o = hits(S, l.b, l.v, l.line));
    for (let r = 0; r < 25; r++) for (const l of score) { const c = chance(S, l.o); if (c < 1e-4 || c > 0.9999) continue; const a = l.p / c, b = (1 - l.p) / (1 - c); for (let k = 0; k < S.N; k++) S.w[k] *= l.o[k] ? a : b; }
    const cut = {}; for (const l of legs) if (!l.o) {
      const x = l.b === 7 ? S.t : S.z[l.b - 14], over = l.v ? l.p : 1 - l.p; let lo = -400, hi = 400;
      if (cut[l.b] === undefined) { for (let r = 0; r < 30; r++) { const c = (lo + hi) / 2; let s = 0; for (let k = 0; k < S.N; k++) if (x[k] > c) s += S.w[k]; s > over ? lo = c : hi = c; } cut[l.b] = lo; }
      const c = cut[l.b]; l.o = new Uint8Array(S.N); for (let k = 0; k < S.N; k++) l.o[k] = (x[k] > c) == l.v ? 1 : 0;
    } return legs;
  }
  function joint(S, ls) { let s = 0; const n = ls.length, o = ls.map(l => l.o); for (let k = 0; k < S.N; k++) { let a = 1; for (let i = 0; i < n; i++) a &= o[i][k]; if (a) s += S.w[k]; } const f = ls.reduce((a, l) => a * l.p, 1); return f + 0.93 * (s - f); } // this season's test ran a touch hot on the strongest links
  const api = { sim, setup, joint }; if (typeof module !== "undefined") module.exports = api; else root.SGP = api;
})(typeof window !== "undefined" ? window : globalThis);

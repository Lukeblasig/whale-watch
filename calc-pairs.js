// Prices any two legs of an NFL game from every game since 2017 (calc-data.json). Works in the page and in Node tests.
(function (root) {
  const half = s => Math.floor(s * 0.58) + 0.5, qtr = s => Math.floor(s * 0.3) + 0.5;
  // bit in the data, side, group (two legs of one group can't be paired), name
  const LEGS = [
    [0, 1, "g", () => "Favorite wins"], [0, 0, "g", () => "Underdog wins"], [1, 1, "g", s => `Favorite -${s}`], [1, 0, "g", s => `Underdog +${s}`],
    [2, 1, "g", () => "Favorite by 1 to 6"], [3, 1, "g", () => "Favorite by 7 to 14"], [4, 1, "g", () => "Favorite by 15+"], [5, 1, "g", () => "Underdog by 1 to 6"], [6, 1, "g", () => "Underdog by 7 to 14"],
    [7, 1, "t", () => "Game total over"], [7, 0, "t", () => "Game total under"],
    [8, 1, "h", () => "1st half: favorite leads"], [9, 1, "h", () => "1st half: underdog leads"], [10, 1, "h", s => `1st half: favorite -${half(s)}`], [10, 0, "h", s => `1st half: underdog +${half(s)}`],
    [11, 1, "q", () => "1st quarter: favorite leads"], [12, 1, "q", () => "1st quarter: underdog leads"], [13, 1, "q", s => `1st quarter: favorite -${qtr(s)}`], [13, 0, "q", s => `1st quarter: underdog +${qtr(s)}`]];
  const STATS = ["QB pass attempts", "QB completions", "QB pass yards", "RB rush attempts", "RB rush yards", "WR receptions", "WR receiving yards"];
  for (const [t, T] of ["Favorite", "Underdog"].entries()) STATS.forEach((n, i) => { for (const v of [1, 0]) LEGS.push([14 + t * 7 + i, v, "p" + (t * 7 + i), () => `${T} ${n} ${v ? "over" : "under"}`]); });
  const is = (row, l) => { const c = row[2][l[0]]; return c === "-" ? -1 : +(c == l[1]); };
  // how often one leg hits near this spread (props: the line is meant to be a coin flip)
  function base(D, l, s) { if (l[2][0] === "p") return 0.5; let a = 0.5, n = 1; for (const r of D) { const v = is(r, l); if (v < 0) continue; const w = Math.exp(-(((r[1] - s) / 1.5) ** 2) / 2); a += w * v; n += w; } return a / n; }
  // the link between two legs: this spread's games, steadied by all games, small samples pulled toward "not related"
  function link(D, x, y, s) {
    const A = [0.5, 0.5, 0.5, 0.5], L = [0, 0, 0, 0]; let w2 = 0, w1 = 0, hit = 0, n = 0;
    const game = x[2][0] !== "p" && y[2][0] !== "p", sd = game ? 2 : 3; // score legs shift more with the spread, so lean on closer spreads
    for (const r of D) { const i = is(r, x), j = is(r, y); if (i < 0 || j < 0) continue; const k = i * 2 + j, w = Math.exp(-(((r[1] - s) / sd) ** 2) / 2); A[k]++; L[k] += w; w1 += w; w2 += w * w; if (Math.abs(r[1] - s) <= 3.5) { n++; hit += i && j; } }
    const lo = t => Math.log(t[3] * t[0] / (t[1] * t[2])), va = t => t.reduce((a, b) => a + 1 / b, 0), e = w1 / (w2 || 1), M = L.map(v => v * e + 0.5);
    const g = lo(A) * 0.25 / (0.25 + va(A)), p = 1 / (game ? 0.36 : 0.04), q = 1 / va(M); return { or: Math.exp((g * p + lo(M) * q) / (p + q)), hit, n };
  }
  // chance both hit, given each leg's chance and the odds ratio
  function both(a, b, k) { if (Math.abs(k - 1) < 1e-6) return a * b; const s = 1 + (a + b) * (k - 1); return (s - Math.sqrt(s * s - 4 * k * (k - 1) * a * b)) / (2 * (k - 1)); }
  const ok = (x, y) => x !== y && x[2] !== y[2];
  function price(D, x, y, s, a, b) { const l = link(D, x, y, s), p1 = a || base(D, x, s), p2 = b || base(D, y, s), p = both(p1, p2, l.or); return { p, fair: 1 / p, take: 1.05 / p, lift: p / (p1 * p2), p1, p2, hit: l.hit, n: l.n }; }
  const api = { LEGS, base, link, both, ok, price }; if (typeof module !== "undefined") module.exports = api; else root.CP = api;
})(typeof window !== "undefined" ? window : globalThis);

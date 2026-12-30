# Builds the game logs Combo Edge uses for each player's own history. One small file per league.
# usage: history.py <out dir> [nfl nba nhl]   (reads the old nhl.json in <out dir> and only adds new NHL games)
import csv, io, json, subprocess, sys, datetime, os
from collections import defaultdict, deque
OUT = sys.argv[1]; WANT = sys.argv[2:] or ["nfl", "nba", "nhl"]; TODAY = datetime.date.today()
def get(url):
    r = subprocess.run(["curl", "-sfL", "--retry", "3", "-m", "180", url], capture_output=True); return r.stdout.decode("utf-8") if r.returncode == 0 else None
def rows(url): t = get(url); return list(csv.DictReader(io.StringIO(t))) if t else []
num = lambda x: float(x) if x not in (None, "", "NA") else 0.0
mean = lambda l: sum(l) / len(l)
def save(lg, stats, players, games):
    # game = [date, team, opponent, points for, points against, expected margin, expected total, [[player, stat, stat..], ..]]
    json.dump({"updated": str(TODAY), "stats": stats, "players": players, "games": games}, open(f"{OUT}/{lg}.json", "w"), separators=(",", ":"), ensure_ascii=False); print(lg, len(games), "team games,", len(players), "players")
def expect(gs, hfa, n):
    H = defaultdict(lambda: deque(maxlen=n)); out = {}
    for gid, h, a, hs, as_ in gs:
        if len(H[h]) >= 5 and len(H[a]) >= 5: out[gid] = (round((mean([x[0] for x in H[h]]) - mean([x[0] for x in H[a]])) * .75 + hfa, 1), round((mean([x[1] for x in H[h]]) + mean([x[1] for x in H[a]])) / 2, 1))
        H[h].append((hs - as_, hs + as_)); H[a].append((as_ - hs, hs + as_))
    return out
def pack(lg, stats, T, active):
    ids, names, games = {}, [], []
    for g in T:
        pl = []
        for pid, nm, *st in g[7]:
            if pid not in active: continue
            if pid not in ids: ids[pid] = len(names); names.append(nm)
            pl.append([ids[pid]] + [int(x) for x in st])
        if pl: games.append(g[:7] + [pl])
    save(lg, stats, names, games)
def season(): return TODAY.year if TODAY.month >= 8 else TODAY.year - 1
def nfl():
    R = "https://github.com/nflverse/nflverse-data/releases/download"; S = season()
    G = [g for g in rows(f"{R}/schedules/games.csv") if int(g["season"]) >= S - 2 and g["result"] not in ("", "NA") and g["spread_line"] not in ("", "NA")]
    P = defaultdict(list)
    for y in range(S - 2, S + 1):
        for r in rows(f"{R}/stats_player/stats_player_week_{y}.csv"): P[(y, int(r["week"]), r["team"])].append(r)
    C = ["passing_yards", "attempts", "completions", "passing_tds", "passing_interceptions", "rushing_yards", "carries", "receiving_yards", "receptions"]; T, act = [], defaultdict(int)
    for g in sorted(G, key=lambda g: g["gameday"]):
        s, hs, as_, sp, tl = int(g["season"]), int(num(g["home_score"])), int(num(g["away_score"])), num(g["spread_line"]), num(g["total_line"])
        for t, o, a, b, m in ((g["home_team"], g["away_team"], hs, as_, sp), (g["away_team"], g["home_team"], as_, hs, -sp)):
            pl = []
            for r in P[(s, int(g["week"]), t)]:
                if r["position"] in ("QB", "RB", "FB", "WR", "TE") and num(r["attempts"]) + num(r["carries"]) + num(r["targets"]) > 0:
                    pl.append([r["player_id"], r["player_display_name"]] + [num(r[c]) for c in C] + [num(r["rushing_tds"]) + num(r["receiving_tds"])])
                    if s == S: act[r["player_id"]] += 1
            T.append([g["gameday"], t, o, a, b, m, tl, pl])
    if len(T) > 200: pack("nfl", ["pass_yds", "pass_att", "comp", "pass_td", "int", "rush_yds", "rush_att", "rec_yds", "rec", "td"], T, {p for p, n in act.items() if n >= 3})
def nba():
    S = season() + 1; G = defaultdict(list)
    for y in (S - 1, S):
        for r in rows(f"https://github.com/sportsdataverse/sportsdataverse-data/releases/download/espn_nba_player_boxscores/player_box_{y}.csv"):
            if r["season_type"] in ("2", "3") and num(r["minutes"]) > 0: G[(r["game_date"], r["game_id"], y)].append(r)
    gs, T, mins = [], [], defaultdict(list)
    for k in sorted(G):
        h = next((r for r in G[k] if r["home_away"] == "home"), None); a = next((r for r in G[k] if r["home_away"] == "away"), None)
        if h and a: gs.append((k, h["team_abbreviation"], a["team_abbreviation"], int(num(h["team_score"])), int(num(a["team_score"]))))
    E = expect(gs, 2, 15)
    for k, h, a, hs, as_ in gs:
        m, tl = E.get(k, (None, None))
        for t, o, x, y, s in ((h, a, hs, as_, 1), (a, h, as_, hs, -1)):
            pl = [[r["athlete_id"], r["athlete_display_name"]] + [num(r[c]) for c in ("points", "rebounds", "assists", "three_point_field_goals_made")] for r in G[k] if r["team_abbreviation"] == t and num(r["minutes"]) >= 10]
            if k[2] == S:
                for r in G[k]:
                    if r["team_abbreviation"] == t: mins[r["athlete_id"]].append(num(r["minutes"]))
            T.append([k[0], t, o, x, y, None if m is None else m * s, tl, pl])
    if len(T) > 500: pack("nba", ["points", "rebounds", "assists", "tpm"], T, {p for p, l in mins.items() if len(l) >= 5 and mean(l) >= 17})
def nhl():
    raw = f"{OUT}/nhl-raw.json"; D = json.load(open(raw)) if os.path.exists(raw) else {}; S = season()
    d = datetime.date.fromisoformat(max((v[0] for v in D.values()), default=f"{S-1}-10-01")) - datetime.timedelta(days=2)
    while d <= TODAY: # the schedule comes a week at a time
        t = get(f"https://api-web.nhle.com/v1/schedule/{d}")
        for day in (json.loads(t)["gameWeek"] if t else []):
            for g in day["games"]:
                if g["gameType"] in (2, 3) and g["gameState"] in ("OFF", "FINAL") and str(g["id"]) not in D:
                    b = get(f"https://api-web.nhle.com/v1/gamecenter/{g['id']}/boxscore")
                    if b: add(D, json.loads(b))
        d += datetime.timedelta(days=7)
    D = {k: v for k, v in D.items() if int(k[:4]) >= S - 1}; json.dump(D, open(raw, "w"), separators=(",", ":"), ensure_ascii=False)
    gs = sorted((v[0], k, v[1], v[2], v[3], v[4]) for k, v in D.items()); E = expect([(g[1],) + g[2:] for g in gs], .2, 20); T, n = [], defaultdict(int)
    for date, k, h, a, hs, as_ in gs:
        m, tl = E.get(k, (None, None))
        for i, (t, o, x, y, s) in enumerate(((h, a, hs, as_, 1), (a, h, as_, hs, -1))):
            T.append([date, t, o, x, y, None if m is None else m * s, tl, D[k][5 + i]])
            if int(k[:4]) == S:
                for p in D[k][5 + i]: n[p[0]] += 1
    if len(T) > 500: pack("nhl", ["goals", "assists"], T, {p for p, c in n.items() if c >= 8})
def add(D, b):
    if b.get("gameState") not in ("OFF", "FINAL") or "playerByGameStats" not in b: return
    side = lambda s: [[p["playerId"], p["name"]["default"], p["goals"], p["assists"]] for k in ("forwards", "defense") for p in b["playerByGameStats"][s][k]]
    D[str(b["id"])] = [b["gameDate"], b["homeTeam"]["abbrev"], b["awayTeam"]["abbrev"], b["homeTeam"]["score"], b["awayTeam"]["score"], side("homeTeam"), side("awayTeam")]
if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    for lg in WANT:
        try: {"nfl": nfl, "nba": nba, "nhl": nhl}[lg]()
        except Exception as e: print(lg, "kept the old file:", repr(e))

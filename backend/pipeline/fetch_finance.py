"""Trade Lab inputs: contracts, payrolls, All-Star history, ticket markets and the player value model.

Writes data/finance/trade.json for the Trade Lab page (#/trade). Sources:
  * Basketball-Reference team payroll pages (one request per team, 3.6 s apart, cached for 20 h):
    every contract on each roster, the 2026-27 salary cap and each team's payroll total.
  * backend/pipeline/reference/allstar_selections.csv: every All-Star selection 1990-2026
    (Basketball-Reference, collected for the BAN-0300 "Do All-Star Trades Move NBA Ticket Prices?" study).
  * backend/pipeline/reference/ticket_markets.csv: per-team aggregates of the same study's 2026-27 TixInfo
    resale snapshot (median all-in floor price 9-15 Oct 2026, arena capacity, 2025-26 fill rate, road draw).
  * data/players/seasons + data/players/index.json (this snapshot): the PIE-to-wins calibration.

If Basketball-Reference cannot be reached the previous trade.json is kept, so a refresh never fails on it.
"""
from __future__ import annotations
import csv, html, json, re, sys, time, unicodedata
import requests
from collections import defaultdict
from pathlib import Path
import numpy as np
from common import DATA, ROOT, CURRENT_SEASON, now_iso, write_json, load_meta

HERE = Path(__file__).resolve().parent
REF = HERE / "reference"
CACHE = HERE / ".cache" / "bbref"
BBREF = "https://www.basketball-reference.com/contracts/{abbr}.html"
BBREF_ABBR = {"BKN": "BRK", "CHA": "CHO", "PHX": "PHO"}          # NBA Stats -> Basketball-Reference
GAP = 3.6                                                      # seconds between requests (site limit is 20/min)
SEASON_YEAR = int(CURRENT_SEASON[:4]) + 1                      # 2027 = the All-Star game of this season
QUALIFY_YEARS = {SEASON_YEAR - 1, SEASON_YEAR - 2, SEASON_YEAR - 3}   # "current All-Star" = one of the last three selections

# 2025-26 published CBA figures; 2026-27 thresholds are scaled by the cap (the CBA indexes them to it).
CAP_2526 = 154_647_000
RATIO = {"tax": 187_895_000 / CAP_2526, "apron1": 195_945_000 / CAP_2526, "apron2": 207_824_000 / CAP_2526}
TAX_STEP_2526 = 5_685_000
TAX_RATES = [1.5, 1.75, 2.5, 3.25]          # per $ over the tax line, per step; +0.50 for every further step
REPEATER_RATES = [2.5, 2.75, 3.5, 4.25]
# Salary matching (2023 CBA, 2023-24 figures, indexed to the cap like the other thresholds)
CAP_2324 = 136_021_000
MATCH_2324 = {"small_max": 7_500_000, "mid_add": 7_500_000, "mid_max": 29_000_000, "cushion": 250_000}


ALIAS = {"ron holland": "ronald holland"}   # Basketball-Reference name -> NBA Stats name, where they differ


def norm(name: str) -> str:
    s = unicodedata.normalize("NFKD", html.unescape(name)).encode("ascii", "ignore").decode().lower()
    s = s.replace(".", "")
    s = re.sub(r"['’,-]", " ", s)
    s = re.sub(r"\b(jr|sr|ii|iii|iv|v)\b", " ", s)
    s = " ".join(s.split())
    return ALIAS.get(s, s)


def fetch(abbr: str) -> str:
    CACHE.mkdir(parents=True, exist_ok=True)
    p = CACHE / f"{abbr}.html"
    if p.exists() and time.time() - p.stat().st_mtime < 20 * 3600:
        return p.read_text(encoding="utf-8")
    for attempt in range(3):
        try:
            r = requests.get(BBREF.format(abbr=abbr), headers={"User-Agent": "CourtVisionAI-pipeline/1.0 (non-commercial research)"}, timeout=40)
            r.raise_for_status()
            txt = r.content.decode("utf-8", "replace")
            if 'id="contracts"' not in txt:
                raise RuntimeError("page has no payroll table")
            p.write_text(txt, encoding="utf-8")
            time.sleep(GAP)
            return txt
        except Exception as e:                                    # noqa: BLE001
            print(f"   retry {attempt+1}/3 {abbr}: {e}")
            time.sleep(GAP * (attempt + 2))
    raise RuntimeError(f"could not fetch payroll page for {abbr}")


def money(s: str | None):
    return int(s) if s and s.isdigit() else None


def parse_payroll(page: str):
    m = re.search(r'id="contracts".*?</table>', page, re.S)
    if not m:
        raise RuntimeError("payroll table not found")
    table = m.group(0)
    head = re.findall(r'<th[^>]*data-stat="(y\d)"[^>]*>([^<]+)</th>', table)
    seasons = {k: v.strip() for k, v in head}
    players, totals = [], {}
    for row in re.findall(r"<tr[^>]*>(.*?)</tr>", table, re.S):
        cells = {stat: (stat, pre + post, body) for pre, stat, post, body in re.findall(r'<t[dh]([^>]*?)data-stat="([^"]+)"([^>]*)>(.*?)</t[dh]>', row, re.S)}
        if "player" not in cells:
            continue
        name = re.sub(r"<[^>]+>", "", cells["player"][2]).strip()
        bid = re.search(r'(?:data-append-csv|csk)="([a-z][^"]+)"', cells["player"][1])
        sal, opt = {}, {}
        for k, season in seasons.items():
            if k in cells:
                attrs = cells[k][1]
                v = money((re.search(r'csk="(\d+)"', attrs) or [None, None])[1])
                if v is None:
                    raw = re.sub(r"[^\d]", "", re.sub(r"<[^>]+>", "", cells[k][2]))
                    v = int(raw) if raw else None
                if v:
                    sal[season] = v
                    o = re.search(r"salary-(pl|tm|et)", attrs)
                    if o:
                        opt[season] = {"pl": "player", "tm": "team", "et": "early-termination"}[o.group(1)]
        gtd = money((re.search(r'csk="(\d+)"', cells["remain_gtd"][1]) or [None, None])[1]) if "remain_gtd" in cells else None
        if name == "Team Totals" or not bid:
            if name == "Team Totals":
                totals = sal
            continue
        players.append({"bbref": bid.group(1), "name": name, "salary": sal, "options": opt, "guaranteed": gtd})
    cap = re.search(r"Salary Cap:</strong>\s*\$([\d,]+)", page) or re.search(r"Salary Cap:\D*\$([\d,]+)", page)
    return players, totals, int(cap.group(1).replace(",", "")) if cap else None


def allstar_history():
    by = defaultdict(lambda: {"sel": 0, "starts": 0, "years": []})
    with open(REF / "allstar_selections.csv", newline="") as f:
        for r in csv.DictReader(f):
            a = by[r["player_id"]]
            y = int(r["year"])
            if y in a["years"]:
                continue
            a["years"].append(y); a["sel"] += 1; a["starts"] += r["starter"] == "True"
    return by


def markets(meta_by_abbr):
    out = {}
    inv = {v: k for k, v in BBREF_ABBR.items()}
    with open(REF / "ticket_markets.csv", newline="") as f:
        for r in csv.DictReader(f):
            t = meta_by_abbr[inv.get(r["team"], r["team"])]
            out[t["id"]] = {"floor": float(r["baseline_floor"]), "capacity": int(float(r["capacity"])), "fill": float(r["prev_fill_rate"]),
                            "metro_m": float(r["metro_pop_m"]), "road_draw_pct": float(r["road_draw_median_pct"]),
                            "home_games_priced": int(r["home_games_priced"])}
    return out


def table(path):
    d = json.loads(Path(path).read_text())["table"]
    return [dict(zip(d["cols"], r)) for r in d["rows"]]


def calibrate():
    """Fit team W% on last season's player PIE weighted by this season's minutes (a predictive slope:
    it already includes regression to the mean and the change of team context a trade brings)."""
    seasons = sorted(p.stem for p in (DATA / "players" / "seasons").glob("20??-??.json"))[-5:]
    hist = json.loads((DATA / "history" / "team_seasons.json").read_text())["seasons"]
    xs, ys, rot = [], [], []
    for prev, cur in zip(seasons, seasons[1:]):
        pp = {r["id"]: r["PIE"] for r in table(DATA / "players" / "seasons" / f"{prev}.json") if r["PIE"] is not None and r["GP"] * r["MIN"] >= 200}
        agg, mins = defaultdict(float), defaultdict(float)
        for r in table(DATA / "players" / "seasons" / f"{cur}.json"):
            w = r["GP"] * r["MIN"]; agg[r["teamId"]] += pp.get(r["id"], 0.075) * w; mins[r["teamId"]] += w
        t = hist.get(cur)
        if not t:
            continue
        for row in t["rows"]:
            d = dict(zip(t["cols"], row))
            if mins[d["TEAM_ID"]]:
                xs.append(agg[d["TEAM_ID"]] / mins[d["TEAM_ID"]]); ys.append(d["W_PCT"])
    b, a = np.polyfit(xs, ys, 1)
    r = float(np.corrcoef(xs, ys)[0, 1])
    last = table(DATA / "players" / "seasons" / f"{seasons[-1]}.json")
    rot = [x["PIE"] for x in last if x["PIE"] is not None and x["MIN"] >= 12 and x["GP"] >= 20]
    return {"slope": round(float(b), 3), "intercept": round(float(a), 4), "r": round(r, 3), "n_team_seasons": len(xs),
            "seasons": f"{seasons[1]} to {seasons[-1]}", "replacement_pie": round(float(np.percentile(rot, 20)), 4),
            "replacement_basis": f"20th percentile PIE of {len(rot)} rotation players (12+ MPG, 20+ GP) in {seasons[-1]}",
            "prev_season": seasons[-1]}


def main():
    meta = load_meta()
    by_abbr = {t["abbr"]: t for t in meta}
    out_path = DATA / "finance" / "trade.json"
    try:
        pages = {t["abbr"]: fetch(BBREF_ABBR.get(t["abbr"], t["abbr"])) for t in meta}
    except Exception as e:                                        # noqa: BLE001
        if out_path.exists():
            print(f"   ! Basketball-Reference unavailable ({e}); keeping the previous trade.json"); return
        raise

    cal = calibrate()
    stars = allstar_history()
    idx = table(DATA / "players" / "index.json")
    prev = {r["id"]: r for r in table(DATA / "players" / "seasons" / f"{cal['prev_season']}.json")}
    rosters = json.loads((DATA / "teams" / "rosters.json").read_text())["rosters"]
    st = table(DATA / "teams" / "standings.json")
    team_gp = {r["TeamID"]: (r["WINS"] or 0) + (r["LOSSES"] or 0) for r in st}
    stat_by = {r["id"]: r for r in idx}
    names = defaultdict(list)                                     # normalised name -> [(nba id, team id)]
    for tid, plist in rosters.items():
        for p in plist:
            names[norm(p["name"])].append((p["id"], int(tid)))
    for r in idx:
        if (r["id"], r["teamId"]) not in names[norm(r["name"])]:
            names[norm(r["name"])].append((r["id"], r["teamId"]))

    cap_seen, players, payroll, unmatched = None, [], {}, []
    tid_abbr = {t["id"]: t["abbr"] for t in meta}
    season_key = CURRENT_SEASON
    for t in meta:
        plist, totals, cap = parse_payroll(pages[t["abbr"]])
        cap_seen = cap_seen or cap
        payroll[t["id"]] = {"total": totals.get(season_key), "next": totals.get(f"{SEASON_YEAR}-{str(SEASON_YEAR + 1)[2:]}")}
        for c in plist:
            if season_key not in c["salary"]:
                continue                                          # waived / future-only rows
            cands = names.get(norm(c["name"]), [])
            # a contract belongs to a playable roster spot only when the NBA lists the player on that team;
            # the same name on another team's payroll is dead money (waived and stretched, or a buyout)
            pick = next((i for i, tid in cands if tid == t["id"]), None)
            if pick is None:
                unmatched.append(f'{c["name"]} ({t["abbr"]})')
            a = stars.get(c["bbref"])
            players.append({"id": pick, "dead": pick is None, "bbref": c["bbref"], "name": c["name"], "teamId": t["id"], "salary": c["salary"], "options": c["options"],
                            "guaranteed": c["guaranteed"],
                            "allstar": {"sel": a["sel"], "starts": a["starts"], "last": max(a["years"]), "current": bool(set(a["years"]) & QUALIFY_YEARS)} if a else None})

    # second pass: Basketball-Reference refreshes payrolls monthly, so a player traded since then is still listed
    # under his old team. If the NBA has him on exactly one other team and no contract there is matched to him,
    # the contract moved with him: re-home it and shift the salary between the two payroll totals.
    taken = {p["id"] for p in players if p["id"]}
    moved, still_dead = [], []
    for c in players:
        if c["id"] is not None:
            continue
        cands = names.get(norm(c["name"]), [])
        if len({i for i, _ in cands}) == 1 and cands[0][0] not in taken and cands[0][1] in payroll:
            pid, new_tid = cands[0]
            amt, amt_next = c["salary"].get(season_key, 0), c["salary"].get(f"{SEASON_YEAR}-{str(SEASON_YEAR + 1)[2:]}", 0)
            for tid, sign in ((c["teamId"], -1), (new_tid, 1)):
                if payroll[tid]["total"] is not None: payroll[tid]["total"] += sign * amt
                if payroll[tid]["next"] is not None: payroll[tid]["next"] += sign * amt_next
            moved.append(f'{c["name"]} ({tid_abbr[c["teamId"]]} -> {tid_abbr[new_tid]})')
            c.update(id=pid, dead=False, teamId=new_tid, listed_under=c["teamId"]); taken.add(pid)
        else:
            still_dead.append(f'{c["name"]} ({tid_abbr[c["teamId"]]})')
    unmatched = still_dead

    cap = cap_seen or 164_961_000
    scale = cap / CAP_2526
    rules = {"cap": cap, "tax": round(cap * RATIO["tax"]), "apron1": round(cap * RATIO["apron1"]), "apron2": round(cap * RATIO["apron2"]),
             "tax_step": round(TAX_STEP_2526 * scale), "tax_rates": TAX_RATES, "repeater_rates": REPEATER_RATES, "tax_rate_increment": 0.5,
             "match": {k: round(v * cap / CAP_2324) for k, v in MATCH_2324.items()},
             "note": "Cap from Basketball-Reference. Tax line, aprons, tax brackets and trade-matching thresholds are the 2025-26 / 2023-24 "
                     "published figures scaled by the cap, as the CBA indexes them; treat them as close estimates, not league-issued numbers."}

    # player value: blend this season's PIE with last season's (half weight) so a hot or cold month does not dominate
    R, slope = cal["replacement_pie"], cal["slope"]
    for p in players:
        cur, old = stat_by.get(p["id"]), prev.get(p["id"])
        w_cur = (cur["GP"] * cur["MIN"]) if cur and cur["PIE"] is not None else 0
        w_old = 0.5 * (old["GP"] * old["MIN"]) if old and old["PIE"] is not None else 0
        pie = ((cur["PIE"] * w_cur if w_cur else 0) + (old["PIE"] * w_old if w_old else 0)) / (w_cur + w_old) if (w_cur + w_old) else None
        mpg = cur["MIN"] if cur and cur["GP"] >= 3 else (old["MIN"] if old else (cur["MIN"] if cur else 0))
        tgp = team_gp.get(cur["teamId"], 0) if cur else 0
        avail = min(1.0, cur["GP"] / tgp) if cur and tgp >= 5 else (min(1.0, old["GP"] / 82) if old else 0.0)
        # shrink tiny samples toward replacement: a player needs ~400 weighted minutes before his PIE is trusted fully
        trust = min(1.0, (w_cur + w_old) / 400) if pie is not None else 0
        pie_adj = R + (pie - R) * trust if pie is not None else R
        p["pie"] = round(pie_adj, 4); p["mpg"] = round(mpg or 0, 1); p["avail"] = round(avail, 3)
        p["war82"] = round(82 * slope * (pie_adj - R) * (p["mpg"] / 240) * avail, 2)
        p["gp"] = cur["GP"] if cur else 0; p["pts"] = cur["PTS"] if cur else None

    sal = [p["salary"][season_key] for p in players]
    min_sal = float(np.percentile(sal, 3))
    pos = [p for p in players if p["war82"] > 0]
    dollars_per_win = sum(max(0, p["salary"][season_key] - min_sal) for p in players) / sum(p["war82"] for p in pos)
    model = {**cal, "dollars_per_win": round(dollars_per_win), "min_salary": round(min_sal),
             "dollars_per_win_basis": "league payroll above the minimum salary divided by total wins over replacement (positive WAR)"}

    study = {
        "title": "Do All-Star Trades Move NBA Ticket Prices? (BAN-0300, Team Lebron, Nov 2026)",
        "visiting_star_price_pct_per_selection": 4.7, "visiting_star_ci": [1.8, 7.6], "replication_2016_pct": 4.4,
        "fan_starter_pct": 20.5, "arrival_attendance_pct": 3.5, "arrival_attendance_note": "mean DiD over 7 in-season arrivals of a first All-Star, 2010-2026; gains only where the arena was under 90% full",
        "departure_attendance_pct": -0.7, "kawhi_trade_home_price_pct": 1.7, "kawhi_trade_ci": [-1.7, 5.2],
        "sources": "TixInfo 2026-27 resale floors (credit: tixinfo.com, free for research/teaching), StubHub 2016 (Alexander 2016), Basketball-Reference attendance and All-Star rosters",
    }
    write_json("finance/trade.json", {
        "fetched_at": now_iso(), "season": CURRENT_SEASON, "rules": rules, "model": model, "study": study,
        "markets": markets(by_abbr), "payroll": payroll, "team_gp": team_gp,
        "players": players, "unmatched": unmatched, "moved": moved,
        "sources": ["Basketball-Reference team payroll pages (contracts, cap)", "BAN-0300 All-Star ticket study (TixInfo, Basketball-Reference)", "NBA Stats snapshot (PIE, minutes, games)"],
    })
    print(f"   moved since the payroll pages were updated: {moved}")
    print(f"   {len(players)} contracts, {len(unmatched)} not on an NBA roster (dead money / waived), $/win {dollars_per_win/1e6:.2f}M, slope {slope}")


if __name__ == "__main__":
    main()

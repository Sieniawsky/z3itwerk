"""Spike: which default Soft goal weights? Throwaway, like rolling_horizon.py.

Plays simulated seasons with the production solve under several weight sets, with Simulated results and simple
Elo moving Ratings between weeks, and prints season-end metrics as JSON lines. Findings: docs/soft-goal-weights.md.

    uv run --directory services/solver python spikes/weights_season.py WEEKS WINDOW LIMIT SEEDS [CONFIG]
    e.g. spikes/weights_season.py 10 150 5 0:3
"""
import json, random, statistics, sys
from collections import Counter
from solver.solve import solve

FIELDS = ["Field 1", "Field 2", "Field 3"]
TIMESLOTS = ["19:00", "20:00", "21:00", "22:00", "23:00"]
GOALS = ["lateBalance", "timeslotBalance", "ratingDifference", "rematches", "consecutiveLateOrEarly", "fieldBalance"]
CONFIGS = {
    "all 5 (current)": dict.fromkeys(GOALS, 5),
    "graded 10..1": dict(zip(GOALS, [10, 8, 6, 4, 2, 1])),
    "rating 8": {**dict.fromkeys(GOALS, 5), "ratingDifference": 8},
    "timeslot 3": {**dict.fromkeys(GOALS, 5), "timeslotBalance": 3},
    "rematches 8": {**dict.fromkeys(GOALS, 5), "rematches": 8},
}

def season(weights, seed, weeks, window, limit, k=32.0):
    rng = random.Random(seed)
    ratings = [1300 + 400 * i / 29 for i in range(30)]
    rng.shuffle(ratings)
    names = [f"Team {i + 1}" for i in range(30)]
    history, gaps = [], []
    for week in range(1, weeks + 1):
        problem = {
            "schemaVersion": "3", "teams": [{"name": n, "rating": round(r)} for n, r in zip(names, ratings)],
            "fields": FIELDS, "timeslots": TIMESLOTS, "history": history, "targetWeek": week,
            "regularSeasonWeeks": weeks, "ratingWindow": window, "constraints": [], "weights": {**weights, "manualConstraints": 5},
            "settings": {"timeLimitSeconds": limit, "seed": 1, "singleThread": False},
        }
        result = solve(problem)
        if "rules" in result:
            return {"dead_end": week}
        for g in result["games"]:
            a, b = (names.index(t) for t in g["teams"])
            gaps.append(abs(round(ratings[a]) - round(ratings[b])))
            expected = 1 / (1 + 10 ** ((ratings[b] - ratings[a]) / 400))
            delta = k * ((rng.random() < expected) - expected)
            ratings[a] += delta; ratings[b] -= delta
        history += [{"week": week, **g} for g in result["games"]]
    def spread(pred):
        c = Counter({n: 0 for n in names}); c.update(t for g in history if pred(g) for t in g["teams"])
        return max(c.values()) - min(c.values())
    met, rematches, recent = {}, 0, 0
    for g in history:
        pair = frozenset(g["teams"])
        if pair in met:
            rematches += 1; recent += g["week"] - met[pair] <= 2
        met[pair] = g["week"]
    slot = {(t, g["week"]): g["timeslot"] for g in history for t in g["teams"]}
    late, early = TIMESLOTS[-2:], TIMESLOTS[:1]
    repeats = sum(1 for (t, w), s in slot.items() if (t, w - 1) in slot and ((s in late and slot[t, w - 1] in late) or (s in early and slot[t, w - 1] in early)))
    return {
        "dead_end": None,
        "late spread": spread(lambda g: g["timeslot"] in late),
        "7/8/9 spread": sum(spread(lambda g, t=t: g["timeslot"] == t) for t in TIMESLOTS[:-2]),
        "mean gap": round(statistics.mean(gaps), 1), "max gap": max(gaps),
        "rematches": rematches, "within 2 wks": recent, "late/early repeats": repeats,
        "field spread": sum(spread(lambda g, f=f: g["field"] == f) for f in FIELDS),
    }

if __name__ == "__main__":
    weeks, window, limit = int(sys.argv[1]), int(sys.argv[2]), float(sys.argv[3])
    seeds = range(*map(int, sys.argv[4].split(":")))
    for name, weights in CONFIGS.items():
        if len(sys.argv) > 5 and name != sys.argv[5]:
            continue
        for seed in seeds:
            print(json.dumps({"config": name, "seed": seed, **season(weights, seed, weeks, window, limit)}), flush=True)

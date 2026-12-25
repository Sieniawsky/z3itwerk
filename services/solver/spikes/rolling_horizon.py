"""Spike #4: is the Rolling horizon (ADR-0004) fast enough for 30 Teams?

Throwaway prototype, not the engine. It plays whole simulated seasons, one
Target week at a time, with three ways of protecting later weeks of the
11pm cycle:

  full    - model the Target week plus the rest of the cycle, keep week 1
  narrow  - model the Target week only, plus "the teams still owed an 11pm
            (and a 10pm) Game can still be paired within the Rating window"
  greedy  - model the Target week only (baseline, shows dead ends are real)
  robust  - collect several near-best Target weeks from the full model, then
            keep the one whose rest of the cycle most often stays schedulable
            after simulated results and Rating drift

Ratings move between weeks with simple Elo on random results, so the
horizon plans with ratings that turn out to be wrong, as in production.
Every kept week is checked against the Hard rules before it is played.
Results and the commands that produced them: docs/spikes/rolling-horizon.md.

    uv run --directory services/solver python spikes/rolling_horizon.py --help
"""

import argparse
import copy
import json
import random
import statistics
import time
from dataclasses import dataclass, field

from ortools.sat.python import cp_model

TEAMS, FIELDS, TIMESLOTS = 30, 3, 5  # timeslots 0..4 = 7pm..11pm
TEN, ELEVEN, SEVEN = 3, 4, 0
PER_TIMESLOT = 2 * FIELDS  # Teams playing at one Timeslot in one Week
CYCLE = TEAMS // PER_TIMESLOT  # 5 Weeks per 11pm cycle


@dataclass
class Season:
    length: int
    ratings: list[float]
    week: int = 0
    late: dict[int, list[int]] = field(
        default_factory=lambda: {TEN: [0] * TEAMS, ELEVEN: [0] * TEAMS}
    )
    last_met: dict[tuple[int, int], int] = field(default_factory=dict)
    last_timeslot: list[int | None] = field(default_factory=lambda: [None] * TEAMS)


def bounds(slots_so_far: int) -> tuple[int, int]:
    """Counts allowed by 11pm balance after this many tier slots: floor or ceil of the mean."""
    return slots_so_far // TEAMS, -(-slots_so_far // TEAMS)


def cycle_end(season: Season) -> int:
    return min(CYCLE * (season.week // CYCLE) + CYCLE - 1, season.length - 1)


class FirstSolution(cp_model.CpSolverSolutionCallback):
    def __init__(self) -> None:
        super().__init__()
        self.start = time.perf_counter()
        self.first: float | None = None
        self.last = 0.0

    def on_solution_callback(self) -> None:
        now = time.perf_counter() - self.start
        self.first = now if self.first is None else self.first
        self.last = now


def solve_week(season, mode, window, limit, workers, seed, margin, tiers, feasible_only=False, exclude=(), cap=None):
    w = season.week
    r = [round(x) for x in season.ratings]
    horizon = cycle_end(season) - w + 1 if mode == "full" else 1
    pairs = [(i, j) for i in range(TEAMS) for j in range(i + 1, TEAMS) if abs(r[i] - r[j]) <= window]
    m = cp_model.CpModel()
    # Planned (not kept) pairings must sit `margin` inside the window, so Rating drift can't break them.
    planned = [p for p in pairs if abs(r[p[0]] - r[p[1]]) <= window - margin]
    x = {
        (p, h, t): m.new_bool_var("")
        for h in range(horizon)
        for p in (pairs if h == 0 else planned)
        for t in range(TIMESLOTS)
    }

    def week_pairs(h):
        return pairs if h == 0 else planned

    def at(i, h, t):
        return sum(x[p, h, t] for p in week_pairs(h) if i in p)

    for h in range(horizon):
        for t in range(TIMESLOTS):
            m.add(sum(x[p, h, t] for p in week_pairs(h)) == FIELDS)
        for i in range(TEAMS):
            m.add(sum(at(i, h, t) for t in range(TIMESLOTS)) == 1)

    # 11pm balance (hard), optionally the same cycle for the 10pm tier, at every prefix of the horizon.
    for tier in tiers:
        for k in range(horizon):
            lo, hi = bounds(PER_TIMESLOT * (w + k + 1))
            for i in range(TEAMS):
                count = season.late[tier][i] + sum(at(i, h, tier) for h in range(k + 1))
                m.add_linear_constraint(count, lo, hi)

    if mode == "narrow" and CYCLE * (w // CYCLE) + CYCLE - 1 < season.length:
        lo, hi = bounds(PER_TIMESLOT * (w + 1))
        if lo < hi:  # cycle still open after the Target week
            for tier in tiers:
                match = {p: m.new_bool_var("") for p in planned}
                for i in range(TEAMS):
                    owed = hi - (season.late[tier][i] + at(i, 0, tier))
                    m.add(sum(match[p] for p in planned if i in p) == owed)

    cost = []
    for (p, h, t), var in x.items():
        i, j = p
        c = abs(r[i] - r[j])
        if p in season.last_met:
            c += round(200 / (w + h - season.last_met[p]))  # decaying Rematch penalty
        if h == 0:
            for team in p:
                prev = season.last_timeslot[team]
                if prev is not None and ((prev >= TEN and t >= TEN) or (prev == SEVEN == t)):
                    c += 50
        cost.append(c * var)

    # Top Soft goal: balance combined 10pm+11pm counts, at every week of the horizon.
    for k in range(horizon):
        most, least = m.new_int_var(0, TEAMS, ""), m.new_int_var(0, TEAMS, "")
        for i in range(TEAMS):
            late = season.late[TEN][i] + season.late[ELEVEN][i]
            late += sum(at(i, h, TEN) + at(i, h, ELEVEN) for h in range(k + 1))
            m.add(late <= most)
            m.add(late >= least)
        cost.append(1000 * (most - least))
    for elevens in exclude:  # change who plays at 11pm, which changes who is still owed one
        m.add(sum(at(i, 0, ELEVEN) for i in elevens) <= PER_TIMESLOT - 2)
    if cap is not None:
        m.add(sum(cost) <= cap)
    if not feasible_only:
        m.minimize(sum(cost))

    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = limit
    solver.parameters.num_workers = workers
    solver.parameters.random_seed = seed
    cb = FirstSolution()
    status = solver.solve(m, cb)
    stats = {
        "week": w + 1,
        "horizon": horizon,
        "status": solver.status_name(status),
        "wall": round(solver.wall_time, 2),
        "first": None if cb.first is None else round(cb.first, 2),
        "last_improvement": round(cb.last, 2),
        "gap": None,
    }
    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        return None, stats
    if not feasible_only:
        obj, bound = solver.objective_value, solver.best_objective_bound
        stats["gap"] = round((obj - bound) / max(obj, 1), 4)
        stats["objective"] = obj
    games = [(p, t) for (p, h, t), var in x.items() if h == 0 and solver.value(var)]
    return games, stats


def solve_robust(season, window, limit, workers, seed, margin, tiers, k, candidates, scenarios):
    """Pick, among near-best Target weeks, the one most likely to leave the cycle schedulable."""
    start = time.perf_counter()
    games, stats = solve_week(season, "full", window, limit / 3, workers, seed, margin, tiers)
    if games is None or season.week == cycle_end(season):
        return games, stats  # nothing left in this cycle to protect
    pool = [games]
    cap = round(stats["objective"] * 1.10) + 1000  # allows one point of extra late-slot spread
    while len(pool) < candidates:
        elevens = [{team for p, t in cand if t == ELEVEN for team in p} for cand in pool]
        more, _ = solve_week(season, "full", window, 3, workers, seed, margin, tiers, True, elevens, cap)
        if more is None:
            break
        pool.append(more)
    remaining = cycle_end(season) - season.week
    survival = []
    for cand in pool:
        alive = 0
        for s in range(scenarios):  # same scenarios for every candidate
            rng = random.Random(seed * 100_003 + season.week * 1_009 + s)
            future = copy.deepcopy(season)
            check_and_play(future, cand, window, rng, k, tiers)
            # Drift for the planned weeks after the next: about one Game's Elo change per week.
            for i in range(TEAMS):
                future.ratings[i] += rng.gauss(0, k / 2 * (remaining - 1) ** 0.5)
            ok, _ = solve_week(future, "full", window, 1, workers, seed, margin, tiers, True)
            alive += ok is not None
        survival.append(alive)
    best = max(range(len(pool)), key=lambda c: (survival[c], -c))  # ties go to the lower objective
    stats.update(wall=round(time.perf_counter() - start, 2), candidates=len(pool), survival=survival, chosen=best)
    return pool[best], stats


def check_and_play(season: Season, games, window: int, rng: random.Random, k: float, tiers) -> None:
    played = sorted(team for p, _ in games for team in p)
    assert played == list(range(TEAMS)), "every Team plays exactly once"
    for t in range(TIMESLOTS):
        assert sum(1 for _, tt in games if tt == t) == FIELDS, "every Slot hosts one Game"
    for (i, j), _ in games:
        assert abs(round(season.ratings[i]) - round(season.ratings[j])) <= window, "Rating window"
    for (i, j), t in games:
        for team in (i, j):
            if t in season.late:
                season.late[t][team] += 1
            season.last_timeslot[team] = t
        season.last_met[i, j] = season.week
        # Simple Elo, 400-point scale, no ties.
        expected = 1 / (1 + 10 ** ((season.ratings[j] - season.ratings[i]) / 400))
        delta = k * ((rng.random() < expected) - expected)
        season.ratings[i] += delta
        season.ratings[j] -= delta
    for tier in tiers:
        assert max(season.late[tier]) - min(season.late[tier]) <= 1, "11pm balance"
    season.week += 1


def play_season(length, mode, window, spread, limit, workers, seed, k=32.0, margin=0, ten_hard=True, candidates=8, scenarios=10):
    tiers = (ELEVEN, TEN) if ten_hard else (ELEVEN,)
    rng = random.Random(seed)
    ratings = [1500 - spread / 2 + spread * k / (TEAMS - 1) for k in range(TEAMS)]
    rng.shuffle(ratings)
    season = Season(length=length, ratings=ratings)
    weeks = []
    while season.week < length:
        if mode == "robust":
            games, stats = solve_robust(season, window, limit, workers, seed, margin, tiers, k, candidates, scenarios)
        else:
            games, stats = solve_week(season, mode, window, limit, workers, seed, margin, tiers)
        weeks.append(stats)
        if games is None:
            # INFEASIBLE is a real dead end; UNKNOWN means the time limit ran out first.
            return {"length": length, "mode": mode, "seed": seed, "dead_end": season.week + 1,
                    "dead_status": stats["status"], "weeks": weeks}
        check_and_play(season, games, window, rng, k, tiers)
    elevens = season.late[ELEVEN]
    assert sorted(set(elevens)) in ([length // CYCLE], [length // CYCLE, length // CYCLE + 1])
    late = [season.late[TEN][i] + season.late[ELEVEN][i] for i in range(TEAMS)]
    return {"length": length, "mode": mode, "seed": seed, "dead_end": None, "late_spread": max(late) - min(late), "weeks": weeks}


def summary(runs) -> str:
    rows = ["| Mode | Season | Seeds | Dead ends | Median wall (s) | Worst wall (s) | Median first (s) | Worst first (s) | Worst gap |",
            "|---|---|---|---|---|---|---|---|---|"]
    keys = sorted({(r["mode"], r["length"]) for r in runs}, key=lambda k: (["full", "robust", "narrow", "greedy"].index(k[0]), k[1]))
    for mode, length in keys:
        group = [r for r in runs if (r["mode"], r["length"]) == (mode, length)]
        weeks = [w for r in group for w in r["weeks"] if w["first"] is not None] or [{"wall": 0, "first": 0, "gap": 0}]
        walls = [w["wall"] for w in weeks]
        firsts = [w["first"] for w in weeks]
        gaps = [w["gap"] for w in weeks if w["gap"] is not None]
        dead = [f"wk {r['dead_end']} {r['dead_status'][:3]}" for r in group if r["dead_end"]]
        rows.append(
            f"| {mode} | {length} | {len(group)} | {', '.join(dead) or 'none'} | "
            f"{statistics.median(walls):.1f} | {max(walls):.1f} | {statistics.median(firsts):.2f} | "
            f"{max(firsts):.2f} | {max(gaps):.1%} |"
        )
    return "\n".join(rows)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--modes", default="full,narrow,greedy")
    ap.add_argument("--lengths", default="10,11,13")
    ap.add_argument("--seeds", default="1,2,3")
    ap.add_argument("--window", type=int, default=100)
    ap.add_argument("--spread", type=int, default=400, help="initial Rating range around 1500")
    ap.add_argument("--limit", type=float, default=60.0)
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--k", type=float, default=32, help="Elo K-factor; 0 freezes Ratings")
    ap.add_argument("--margin", type=int, default=0, help="planned weeks must fit window - margin")
    ap.add_argument("--ten-soft", action="store_true", help="only 11pm balance is hard, as in the PRD")
    ap.add_argument("--candidates", type=int, default=8, help="robust: near-best Target weeks to compare")
    ap.add_argument("--scenarios", type=int, default=10, help="robust: simulated futures per candidate")
    ap.add_argument("--out")
    a = ap.parse_args()
    runs = []
    for mode in a.modes.split(","):
        for length in map(int, a.lengths.split(",")):
            for seed in map(int, a.seeds.split(",")):
                run = play_season(length, mode, a.window, a.spread, a.limit, a.workers, seed, a.k, a.margin, not a.ten_soft, a.candidates, a.scenarios)
                runs.append(run)
                print(json.dumps({k: v for k, v in run.items() if k != "weeks"}), flush=True)
    print(summary(runs))
    if a.out:
        with open(a.out, "w") as f:
            json.dump({"args": vars(a), "runs": runs}, f, indent=1)


if __name__ == "__main__":
    main()

import json
import random
import time
from collections import Counter
from pathlib import Path

import pytest
from pydantic import ValidationError

from solver.models import SolveResult, Weights
from solver.solve import solve, solver_for

FIXTURES = Path(__file__).resolve().parents[3] / "packages" / "schema" / "fixtures"
FIELDS = ["Field 1", "Field 2", "Field 3"]
TIMESLOTS = ["19:00", "20:00", "21:00", "22:00", "23:00"]
# Short limits keep the suite quick: a valid schedule comes within a second or two, and the rest is polishing.
SETTINGS = {"timeLimitSeconds": 5, "seed": 1, "singleThread": False}
WEIGHTS = {goal: 5 for goal in Weights.model_fields}


def fixture() -> dict:
    return json.loads((FIXTURES / "thirty-team-problem.json").read_text())


def league(
    ratings: list[int], window: int, history: list[dict] | None = None, week: int = 1, regular_weeks: int = 10
) -> dict:
    return {
        "schemaVersion": "2",
        "teams": [{"name": f"Team {i + 1}", "rating": r} for i, r in enumerate(ratings)],
        "fields": FIELDS,
        "timeslots": TIMESLOTS,
        "history": history or [],
        "targetWeek": week,
        "regularSeasonWeeks": regular_weeks,
        "ratingWindow": window,
        "weights": WEIGHTS,
        "settings": SETTINGS,
    }


def spread_ratings(seed: int) -> list[int]:
    """30 Ratings spread evenly over 1300–1700 and shuffled, as in the rolling-horizon spike."""
    ratings = [1300 + round(400 * i / 29) for i in range(30)]
    random.Random(seed).shuffle(ratings)
    return ratings


def eleven_pm_counts(problem: dict, games: list[dict]) -> Counter:
    counts = Counter({team["name"]: 0 for team in problem["teams"]})
    counts.update(t for game in games if game["timeslot"] == problem["timeslots"][-1] for t in game["teams"])
    return counts


def assert_hard_rules(problem: dict, result: dict) -> None:
    SolveResult.model_validate(result)
    assert "games" in result, result
    games = result["games"]
    played = [team for game in games for team in game["teams"]]
    assert sorted(played) == sorted(team["name"] for team in problem["teams"]), "every team plays exactly once"
    slots = [(game["field"], game["timeslot"]) for game in games]
    assert sorted(slots) == sorted((f, t) for f in problem["fields"] for t in problem["timeslots"]), (
        "every slot hosts exactly one game"
    )
    rating = {team["name"]: team["rating"] for team in problem["teams"]}
    for game in games:
        a, b = game["teams"]
        assert abs(rating[a] - rating[b]) <= problem["ratingWindow"], "rating window"
    counts = eleven_pm_counts(problem, problem["history"] + games)
    assert max(counts.values()) - min(counts.values()) <= 1, "11pm balance"


def play_season(ratings: list[int], window: int, weeks: int, rolling_horizon: bool = True) -> tuple[list[dict], int | None]:
    """Schedules a season week by week; returns its games and the first week with no valid schedule, if any.

    Without the Rolling horizon every solve is told its Target week ends the Regular season, so it plans that week alone.
    """
    history: list[dict] = []
    for week in range(1, weeks + 1):
        problem = league(ratings, window, history, week, weeks if rolling_horizon else week)
        started = time.monotonic()
        result = solve(problem)
        assert time.monotonic() - started < SETTINGS["timeLimitSeconds"] + 5, "the solve keeps to its time limit"
        if "rules" in result:
            return history, week
        assert_hard_rules(problem, result)
        history += [{"week": week, **game} for game in result["games"]]
    return history, None


def late_spread(problem: dict, games: list[dict]) -> int:
    counts = Counter({team["name"]: 0 for team in problem["teams"]})
    counts.update(t for game in games if game["timeslot"] in problem["timeslots"][-2:] for t in game["teams"])
    return max(counts.values()) - min(counts.values())


@pytest.mark.parametrize("seed", range(8))
def test_every_schedule_keeps_the_hard_rules(seed):
    problem = league(spread_ratings(seed), 100)

    assert_hard_rules(problem, solve(problem))


@pytest.mark.parametrize("seed", range(2))
def test_the_rolling_horizon_keeps_every_week_of_a_widely_spread_season_feasible(seed):
    # 400 points of Ratings with a 60-point window: each team has about 4 neighbours on each side. The weeks that
    # end an 11pm cycle (5, 10 and the single-week final cycle, 11) are where a greedy solve paints itself in.
    ratings, window = spread_ratings(seed), 60

    history, dead_end = play_season(ratings, window, 11)

    assert dead_end is None
    counts = eleven_pm_counts(league(ratings, window), history)
    assert sorted(Counter(counts.values()).items()) == [(2, 24), (3, 6)], "exactly six teams get a third 11pm game"


def test_without_the_rolling_horizon_the_same_seasons_dead_end():
    # The greedy control for the test above. Which near-equal week the solver picks decides whether a greedy season
    # survives, so one seed can be lucky (once on CI); locally all 8 runs across seeds 0-3 dead-ended.
    dead_ends = [play_season(spread_ratings(seed), 60, 11, rolling_horizon=False)[1] for seed in range(4)]

    assert sum(week is not None for week in dead_ends) >= 2, dead_ends


@pytest.mark.parametrize(("regular_weeks", "planned_week_5"), [(4, False), (10, True)])
def test_the_horizon_stops_at_the_end_of_the_regular_season(regular_weeks, planned_week_5):
    # Week 4 of a 5-week 11pm cycle; 12 teams are still owed an 11pm game. Six of them form three close pairs, the
    # other six are far from every owed team. Week 4 can pair the close six at 11pm, but then week 5 cannot pair the
    # rest. Week 5 is a Playoff week when the Regular season has 4 weeks, so the horizon must not plan it.
    far = [1000, 1200, 1400, 1600, 1800, 2000]
    close = [1100, 1105, 1300, 1305, 1500, 1505]
    neighbours = [r + d for r in far for d in (-20, 20, 40)]
    ratings = far + close + neighbours
    had_one = [f"Team {i + 1}" for i in range(12, 30)]
    history = [
        {"week": 1 + i // 6, "field": FIELDS[(i // 2) % 3], "timeslot": "23:00", "teams": had_one[i : i + 2]}
        for i in range(0, 18, 2)
    ]
    problem = league(ratings, 50, history, week=4, regular_weeks=regular_weeks)

    result = solve(problem)

    if planned_week_5:
        assert result == {"schemaVersion": "2", "rules": ["11pm balance", "Rating window of 50"]}
    else:
        assert_hard_rules(problem, result)


def test_the_fixture_problem_schedules_all_fifteen_games():
    problem = fixture()
    problem["settings"] = SETTINGS

    assert_hard_rules(problem, solve(problem))


def test_rejects_a_league_whose_teams_cannot_fill_every_slot():
    payload = fixture()
    payload["teams"] = payload["teams"][:-2]

    with pytest.raises(ValueError, match="28 teams cannot fill 3 fields × 5 timeslots"):
        solve(payload)


def test_reports_a_team_with_no_opponent_within_the_rating_window():
    ratings = spread_ratings(0)
    ratings[ratings.index(1700)] = 2000
    problem = league(ratings, 100)

    result = solve(problem)

    SolveResult.model_validate(result)
    loner = f"Team {ratings.index(2000) + 1}"
    assert result == {"schemaVersion": "2", "rules": [f"{loner} plays exactly once", "Rating window of 100"]}


def test_reports_11pm_balance_when_the_teams_owed_an_11pm_game_cannot_pair_up():
    # Four weeks into a 5-week 11pm cycle, the six teams still owed an 11pm game are 200 apart,
    # though each has an opponent within the window among the other teams.
    owed = [1000, 1200, 1400, 1600, 1800, 2000]
    ratings = owed + [r + d for r in owed for d in (-50, -40, 40, 50)]
    names = [f"Team {i + 1}" for i in range(30)]
    had_one = names[6:]
    history = [
        {"week": 1 + i // 6, "field": FIELDS[(i // 2) % 3], "timeslot": "23:00", "teams": had_one[i : i + 2]}
        for i in range(0, 24, 2)
    ]
    problem = league(ratings, 100, history, week=5)

    result = solve(problem)

    SolveResult.model_validate(result)
    assert result == {"schemaVersion": "2", "rules": ["11pm balance", "Rating window of 100"]}


def test_single_thread_runs_one_worker_with_the_runs_seed_and_time_limit():
    solver = solver_for({"timeLimitSeconds": 90, "seed": 7, "singleThread": True})

    assert solver.parameters.num_workers == 1
    assert solver.parameters.random_seed == 7
    assert solver.parameters.max_time_in_seconds == 90


def test_single_thread_reproduces_the_same_schedule():
    # The last week of an 11pm cycle plans no further, so it solves to optimal well within the time limit.
    problem = league(spread_ratings(3), 100, four_played_weeks(), week=5)
    problem["settings"] = {**SETTINGS, "singleThread": True}

    assert solve(problem) == solve(problem)


def test_solve_rejects_a_payload_that_breaks_the_schema():
    payload = fixture()
    del payload["schemaVersion"]

    with pytest.raises(ValidationError):
        solve(payload)


def test_solve_rejects_unknown_fields():
    payload = fixture()
    payload["weighting"] = {}

    with pytest.raises(ValidationError):
        solve(payload)


def four_played_weeks() -> list[dict]:
    """Weeks 1-4 of a cycle: each week shifts the line-up by six, so six new teams play at 11pm every week."""
    games = []
    for week in range(1, 5):
        order = [(j + 6 * (week - 1)) % 30 for j in range(30)]
        for s in range(15):
            games.append({
                "week": week,
                "field": FIELDS[s % 3],
                "timeslot": TIMESLOTS[s // 3],
                "teams": [f"Team {order[2 * s] + 1}", f"Team {order[2 * s + 1] + 1}"],
            })
    return games


def counts_spread(problem: dict, games: list[dict], key: str, values: list[str]) -> int:
    """Summed over the values, the gap between the teams with the most and the fewest games at that value."""
    total = 0
    for value in values:
        counts = Counter({team["name"]: 0 for team in problem["teams"]})
        counts.update(t for game in games if game[key] == value for t in game["teams"])
        total += max(counts.values()) - min(counts.values())
    return total


def rematch_penalty(problem: dict, games: list[dict]) -> float:
    last = {frozenset(g["teams"]): g["week"] for g in sorted(problem["history"], key=lambda g: g["week"])}
    return sum(1 / (problem["targetWeek"] - last[frozenset(g["teams"])]) for g in games if frozenset(g["teams"]) in last)


def back_to_back(problem: dict, games: list[dict]) -> int:
    previous = {t: g["timeslot"] for g in problem["history"] if g["week"] == problem["targetWeek"] - 1 for t in g["teams"]}
    late, early = TIMESLOTS[-2:], TIMESLOTS[:1]
    return sum(
        (previous[t] in late and g["timeslot"] in late) or (previous[t] in early and g["timeslot"] in early)
        for g in games
        for t in g["teams"]
    )


def rating_gaps(problem: dict, games: list[dict]) -> int:
    rating = {team["name"]: team["rating"] for team in problem["teams"]}
    return sum(abs(rating[a] - rating[b]) for a, b in (g["teams"] for g in games))


METRICS = {
    "lateBalance": lambda p, g: late_spread(p, p["history"] + g),
    "timeslotBalance": lambda p, g: counts_spread(p, p["history"] + g, "timeslot", TIMESLOTS[:-2]),
    "ratingDifference": rating_gaps,
    "rematches": rematch_penalty,
    "consecutiveLateOrEarly": back_to_back,
    "fieldBalance": lambda p, g: counts_spread(p, p["history"] + g, "field", FIELDS),
}


@pytest.mark.parametrize("goal", METRICS)
def test_raising_a_soft_goals_weight_improves_its_metric(goal):
    # The other goals are off, so each goal is measured alone. With nothing else on, the first schedule found may
    # already meet a goal, so two goals get a rival that pulls the other way: Rating difference pulls towards last
    # week's opponents, and late balance pulls last week's 11pm teams into 10pm. Field balance is placed after the
    # main solve, so its history makes the in-order placement it falls back to at weight 0 clearly worse.
    rival = {"rematches": {"ratingDifference": 5}, "consecutiveLateOrEarly": {"lateBalance": 1}}.get(goal, {})
    history = four_played_weeks()
    if goal == "fieldBalance":
        for game in history:  # only Teams 1 and 2, whose game comes first in its timeslot, have played on Field 1
            if game["field"] == "Field 1" and "Team 1" not in game["teams"]:
                game["field"] = "Field 2"

    def scheduled(weight: int) -> tuple[dict, list[dict]]:
        problem = league([1500 + 10 * i for i in range(30)], 100, history, week=5)
        problem["weights"] = {**{other: 0 for other in WEIGHTS}, **rival, goal: weight}
        problem["settings"] = {**SETTINGS, "singleThread": True}
        result = solve(problem)
        assert_hard_rules(problem, result)
        return problem, result["games"]

    ignored, raised = scheduled(0), scheduled(10)

    assert METRICS[goal](*raised) < METRICS[goal](*ignored)


def test_the_result_breaks_the_objective_value_down_by_soft_goal():
    problem = league([1500 + 10 * i for i in range(30)], 100, four_played_weeks(), week=5)
    problem["weights"] = {**WEIGHTS, "rematches": 0}

    objective = solve(problem)["objective"]

    assert objective["value"] == sum(objective["terms"].values())
    assert objective["terms"]["rematches"] == 0
    assert objective["terms"]["ratingDifference"] > 0


def test_history_may_name_a_team_no_longer_in_the_league():
    history = four_played_weeks()
    history[0]["teams"] = ["Team 1", "10742"]  # TUC's id stands in when a team's name is gone

    problem = league([1500 + 10 * i for i in range(30)], 100, history, week=5)

    assert_hard_rules(problem, solve(problem))

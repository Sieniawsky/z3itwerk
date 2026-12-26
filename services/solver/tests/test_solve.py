import json
import random
from collections import Counter
from pathlib import Path

import pytest
from pydantic import ValidationError

from solver.models import SolveResult
from solver.solve import solve, solver_for

FIXTURES = Path(__file__).resolve().parents[3] / "packages" / "schema" / "fixtures"
FIELDS = ["Field 1", "Field 2", "Field 3"]
TIMESLOTS = ["19:00", "20:00", "21:00", "22:00", "23:00"]
SETTINGS = {"timeLimitSeconds": 60, "seed": 1, "singleThread": False}


def fixture() -> dict:
    return json.loads((FIXTURES / "thirty-team-problem.json").read_text())


def league(ratings: list[int], window: int, history: list[dict] | None = None) -> dict:
    return {
        "schemaVersion": "1",
        "teams": [{"name": f"Team {i + 1}", "rating": r} for i, r in enumerate(ratings)],
        "fields": FIELDS,
        "timeslots": TIMESLOTS,
        "history": history or [],
        "ratingWindow": window,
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


def play_season(ratings: list[int], window: int, weeks: int) -> list[dict]:
    history: list[dict] = []
    for week in range(1, weeks + 1):
        problem = league(ratings, window, history)
        result = solve(problem)
        assert_hard_rules(problem, result)
        history += [{"week": week, **game} for game in result["games"]]
    return history


@pytest.mark.parametrize("seed", range(8))
def test_every_schedule_keeps_the_hard_rules(seed):
    problem = league(spread_ratings(seed), 100)

    assert_hard_rules(problem, solve(problem))


@pytest.mark.parametrize("seed", range(2))
def test_an_eleven_week_season_gives_exactly_six_teams_a_third_11pm_game(seed):
    # A window as wide as the spread, so a week-by-week season never dead-ends.
    history = play_season(spread_ratings(seed), 400, 11)

    counts = eleven_pm_counts(league(spread_ratings(seed), 400), history)
    assert sorted(Counter(counts.values()).items()) == [(2, 24), (3, 6)]


def test_the_fixture_problem_schedules_all_fifteen_games():
    problem = fixture()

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
    assert result == {"schemaVersion": "1", "rules": [f"{loner} plays exactly once", "Rating window of 100"]}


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
    problem = league(ratings, 100, history)

    result = solve(problem)

    SolveResult.model_validate(result)
    assert result == {"schemaVersion": "1", "rules": ["11pm balance", "Rating window of 100"]}


def test_single_thread_runs_one_worker_with_the_runs_seed_and_time_limit():
    solver = solver_for({"timeLimitSeconds": 90, "seed": 7, "singleThread": True})

    assert solver.parameters.num_workers == 1
    assert solver.parameters.random_seed == 7
    assert solver.parameters.max_time_in_seconds == 90


def test_single_thread_reproduces_the_same_schedule():
    problem = league(spread_ratings(3), 100)
    problem["settings"] = {**SETTINGS, "singleThread": True}

    assert solve(problem) == solve(problem)


def test_solve_rejects_a_payload_that_breaks_the_schema():
    payload = fixture()
    del payload["schemaVersion"]

    with pytest.raises(ValidationError):
        solve(payload)


def test_solve_rejects_unknown_fields():
    payload = fixture()
    payload["weights"] = {}

    with pytest.raises(ValidationError):
        solve(payload)

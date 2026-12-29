import json
import random
import time
from collections import Counter
from pathlib import Path

import pytest
from pydantic import ValidationError

from solver.models import SolveResult, Weights
from solver.score import score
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
        "schemaVersion": "3",
        "teams": [{"name": f"Team {i + 1}", "rating": r} for i, r in enumerate(ratings)],
        "fields": FIELDS,
        "timeslots": TIMESLOTS,
        "history": history or [],
        "targetWeek": week,
        "regularSeasonWeeks": regular_weeks,
        "ratingWindow": window,
        "constraints": [],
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
        assert result == {"schemaVersion": "3", "rules": ["11pm balance", "Rating window of 50"]}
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
    assert result == {"schemaVersion": "3", "rules": [f"{loner} plays exactly once", "Rating window of 100"]}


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
    assert result == {"schemaVersion": "3", "rules": ["11pm balance", "Rating window of 100"]}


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


def week_five_schedule() -> list[dict]:
    """A valid week 5 after four_played_weeks: the six teams owed an 11pm game (Teams 19-24) play at 11pm."""
    order = [*range(18), *range(24, 30), *range(18, 24)]
    return [
        {"field": FIELDS[s % 3], "timeslot": TIMESLOTS[s // 3], "teams": [f"Team {order[2 * s] + 1}", f"Team {order[2 * s + 1] + 1}"]}
        for s in range(15)
    ]


def scored(problem: dict, games: list[dict]) -> dict:
    return score({"schemaVersion": "3", "problem": problem, "games": games})


def test_the_score_of_a_schedule_does_not_depend_on_the_solver_weights():
    problem = league([1500 + 10 * i for i in range(30)], 100, four_played_weeks(), week=5)
    other = {**problem, "weights": {goal: 10 - weight for goal, weight in WEIGHTS.items()}, "ratingWindow": 300}

    first, second = scored(problem, week_five_schedule()), scored(other, week_five_schedule())

    assert first == second
    assert first["brokenRules"] == []
    assert 0 < first["score"]["value"] <= 100


def test_score_lists_the_hard_rules_a_schedule_breaks():
    problem = league([1500 + 10 * i for i in range(30)], 100, four_played_weeks(), week=5)
    problem["constraints"] = [
        {"type": "lockedMatchup", "teams": ["Team 1", "Team 3"], "hard": True, "restOfSeason": False},
        {"type": "forbiddenMatchup", "teams": ["Team 1", "Team 2"], "hard": False, "restOfSeason": False},
    ]
    games = week_five_schedule()
    # Teams 1 and 24 swap places: Team 1 plays at 11pm a second time, Team 24 not at all, both 220 from their opponent.
    games[0]["teams"], games[-1]["teams"] = ["Team 24", "Team 2"], ["Team 23", "Team 1"]

    result = scored(problem, games)

    assert result["brokenRules"] == ["11pm balance", "Locked matchup: Team 1 vs Team 3", "Rating window of 100"]


def test_score_lists_a_team_that_plays_twice_and_an_empty_slot():
    problem = league([1500 + 10 * i for i in range(30)], 100, four_played_weeks(), week=5)
    games = week_five_schedule()[:-1]
    games[0]["teams"] = ["Team 1", "Team 20"]

    result = scored(problem, games)

    assert result["brokenRules"] == [
        "Team 2 plays exactly once",
        "Team 20 plays exactly once",
        "Team 23 plays exactly once",
        "Team 24 plays exactly once",
        "Every slot hosts exactly one game",
        "Rating window of 100",
    ]


def test_the_explanation_names_the_widest_gap_the_teams_owed_an_11pm_slot_and_each_rematch():
    ratings = [1500 + 10 * i for i in range(30)]
    ratings[23] = 1600  # Team 24, 120 below Team 23, its 11pm opponent: both are owed an 11pm game
    problem = league(ratings, 150, four_played_weeks(), week=5)
    games = week_five_schedule()

    explanation = scored(problem, games)["diagnostics"]["explanation"]

    assert explanation[:2] == [
        "Team 23 and Team 24 are 120 apart, the largest gap this week, because both were owed an 11pm slot.",
        "Team 1 and Team 2 meet again 1 week after their week 4 game.",
    ]


def test_a_solved_schedule_carries_its_score_and_diagnostics_and_breaks_no_hard_rule():
    problem = league([1500 + 10 * i for i in range(30)], 100, four_played_weeks(), week=5)

    result = solve(problem)

    checked = scored(problem, result["games"])
    assert checked["brokenRules"] == []
    assert (result["score"], result["diagnostics"]) == (checked["score"], checked["diagnostics"])


def constraint(kind: str, hard: bool = True, **fields) -> dict:
    return {"type": kind, **fields, "hard": hard, "restOfSeason": False}


# Week 5 after four_played_weeks, where Teams 19-24 must take the 11pm games.
HARD_CONSTRAINTS = {
    "unavailable": constraint("unavailable", team="Team 1", timeslots=["19:00", "20:00", "21:00"]),
    "required": constraint("required", team="Team 2", timeslot="22:00"),
    "forbiddenMatchup": constraint("forbiddenMatchup", teams=["Team 1", "Team 2"]),
    "lockedMatchup": constraint("lockedMatchup", teams=["Team 1", "Team 9"]),
    "rematchBan": constraint("rematchBan", weeks=4),
    "backToBack": constraint("backToBack", teams=["Team 1", "Team 2"]),
}


@pytest.mark.parametrize("kind", HARD_CONSTRAINTS)
def test_every_hard_manual_constraint_holds(kind):
    problem = league([1500 + 10 * i for i in range(30)], 100, four_played_weeks(), week=5)
    problem["constraints"] = [HARD_CONSTRAINTS[kind]]

    result = solve(problem)

    assert_hard_rules(problem, result)
    assert scored(problem, result["games"])["brokenRules"] == []


def test_a_back_to_back_pair_plays_different_opponents_in_consecutive_timeslots():
    problem = league([1500 + 10 * i for i in range(30)], 100, four_played_weeks(), week=5)
    problem["constraints"] = [constraint("backToBack", teams=["Team 1", "Team 30"]), HARD_CONSTRAINTS["forbiddenMatchup"]]
    problem["ratingWindow"] = 300

    games = solve(problem)["games"]

    at = {name: (TIMESLOTS.index(g["timeslot"]), g["teams"]) for g in games for name in g["teams"]}
    assert abs(at["Team 1"][0] - at["Team 30"][0]) == 1
    assert "Team 30" not in at["Team 1"][1]


def test_all_six_hard_manual_constraints_hold_together_over_a_rolling_horizon():
    # Week 1 plans the whole 11pm cycle. Team 2 is required at 10pm this week only: every week would cost its 11pm game.
    problem = league([1500 + 10 * i for i in range(30)], 150)
    rest_of_season = {"unavailable", "forbiddenMatchup", "backToBack", "rematchBan"}
    problem["constraints"] = [{**c, "restOfSeason": kind in rest_of_season} for kind, c in HARD_CONSTRAINTS.items()]

    result = solve(problem)

    assert_hard_rules(problem, result)
    assert scored(problem, result["games"])["brokenRules"] == []


@pytest.mark.parametrize(
    "locked",
    [
        constraint("lockedMatchup", teams=["Team 18", "Team 19"]),  # Team 18 has had its 11pm game; Team 19 is owed one
        constraint("required", team="Team 18", timeslot="23:00"),
    ],
)
def test_a_hard_manual_constraint_that_breaks_11pm_balance_is_in_the_infeasibility_report(locked):
    problem = league([1500 + 10 * i for i in range(30)], 100, four_played_weeks(), week=5)
    problem["constraints"] = [locked]

    rules = solve(problem)["rules"]

    assert "11pm balance" in rules
    assert any(rule.startswith(("Locked matchup: Team 18 vs Team 19", "Team 18 required at 23:00")) for rule in rules)


def test_a_soft_manual_constraint_is_honoured_when_feasible():
    problem = league([1500 + 10 * i for i in range(30)], 100, four_played_weeks(), week=5)
    problem["constraints"] = [{**HARD_CONSTRAINTS["lockedMatchup"], "hard": False}]

    result = solve(problem)

    assert scored({**problem, "constraints": [HARD_CONSTRAINTS["lockedMatchup"]]}, result["games"])["brokenRules"] == []
    assert result["objective"]["terms"]["manualConstraints"] == 0
    assert not any(line.startswith("Soft constraint not met") for line in result["diagnostics"]["explanation"])


def test_a_soft_manual_constraint_that_cannot_hold_is_reported_as_a_penalty():
    problem = league([1500 + 10 * i for i in range(30)], 100, four_played_weeks(), week=5)
    problem["constraints"] = [constraint("required", hard=False, team="Team 18", timeslot="23:00")]

    result = solve(problem)

    assert_hard_rules(problem, result)
    assert result["objective"]["terms"]["manualConstraints"] > 0
    assert "Soft constraint not met: Team 18 required at 23:00." in result["diagnostics"]["explanation"]


def test_rejects_a_manual_constraint_on_a_team_the_league_does_not_have():
    problem = league([1500 + 10 * i for i in range(30)], 100)
    problem["constraints"] = [constraint("forbiddenMatchup", teams=["Team 1", "Team 99"])]

    with pytest.raises(ValueError, match="Team 99"):
        solve(problem)


def test_the_engine_handler_scores_a_score_request_and_solves_a_problem():
    from solver.handler import handler

    problem = league([1500 + 10 * i for i in range(30)], 100, four_played_weeks(), week=5)

    assert handler({"schemaVersion": "3", "problem": problem, "games": week_five_schedule()}, None) == scored(
        problem, week_five_schedule()
    )
    assert "games" in handler(problem, None)


@pytest.mark.parametrize(("weight", "kept"), [(0, False), (5, True)])
def test_the_manual_constraints_weight_decides_whether_a_costly_soft_constraint_holds(weight, kept):
    # Locking Teams 1 and 9 (80 apart) costs rating difference; at weight 0 nothing pays for keeping the lock.
    problem = league([1500 + 10 * i for i in range(30)], 100, four_played_weeks(), week=5)
    problem["constraints"] = [{**HARD_CONSTRAINTS["lockedMatchup"], "hard": False}]
    problem["weights"] = {**{goal: 0 for goal in WEIGHTS}, "ratingDifference": 5, "manualConstraints": weight}
    problem["settings"] = {**SETTINGS, "singleThread": True}

    games = solve(problem)["games"]

    assert any(sorted(g["teams"]) == ["Team 1", "Team 9"] for g in games) == kept


def rotating_history(weeks: int) -> list[dict]:
    """30 teams over `weeks` weeks, six new teams at 11pm each week, so 11pm counts stay within one."""
    slots = [(t, f) for t in TIMESLOTS for f in FIELDS]
    history = []
    for w in range(1, weeks + 1):
        order = [(i + 6 * w) % 30 for i in range(30)]  # the last six are this week's 11pm teams
        for k, (t, f) in enumerate(slots):
            history.append({"week": w, "field": f, "timeslot": t, "teams": [f"Team {order[2 * k] + 1}", f"Team {order[2 * k + 1] + 1}"]})
    return history


def playoff_week(fixed: list[dict], history: list[dict], week: int, regular_weeks: int, pins: list[dict] | None = None, **shape) -> dict:
    teams = sorted({name for game in fixed for name in game["teams"]}, key=lambda n: int(n.split()[-1]))
    return league([1500] * len(teams), 0, history, week, regular_weeks) | {
        "teams": [{"name": n, "rating": 1500 + 10 * i} for i, n in enumerate(teams)],
        "fixedMatchups": fixed,
        "playoffPins": pins or [],
    } | shape


def apply_swaps(games: list[dict], swaps: list[dict]) -> list[dict]:
    games = [dict(game) for game in games]
    for swap in swaps:
        a, b = (next(g for g in games if sorted(g["teams"]) == sorted(s["teams"])) for s in swap["games"])
        a["field"], a["timeslot"], b["field"], b["timeslot"] = b["field"], b["timeslot"], a["field"], a["timeslot"]
    return games


def as_set(games: list[dict]) -> set:
    return {(g["field"], g["timeslot"], frozenset(g["teams"])) for g in games}


def test_a_playoff_run_keeps_tucs_matchups_honours_pins_and_balances_11pm():
    # After nine weeks Teams 25–30 have had one 11pm game and the rest two. The bracket pairs those six among
    # themselves, but TUC has them at 7pm; 1st and 9th place games are pinned away from their TUC slots.
    slots = [(t, f) for t in TIMESLOTS for f in FIELDS]
    fixed = [
        {"field": slots[(k + 3) % 15][1], "timeslot": slots[(k + 3) % 15][0], "teams": [f"Team {2 * k + 1}", f"Team {2 * k + 2}"], "placement": 2 * k + 1}
        for k in range(15)
    ]
    pins = [{"placement": 1, "field": "Field 2", "timeslot": "20:00"}, {"placement": 9, "field": "Field 1", "timeslot": "21:00"}]
    problem = playoff_week(fixed, rotating_history(9), 10, 7, pins)

    result = solve(problem)

    SolveResult.model_validate(result)
    games = result["games"]
    assert {frozenset(g["teams"]) for g in games} == {frozenset(g["teams"]) for g in fixed}, "matchups are fixed"
    assert sorted((g["field"], g["timeslot"]) for g in games) == sorted((f, t) for t, f in slots)
    at = {frozenset(g["teams"]): (g["field"], g["timeslot"]) for g in games}
    assert at[frozenset(["Team 1", "Team 2"])] == ("Field 2", "20:00"), "1st place pin"
    assert at[frozenset(["Team 9", "Team 10"])] == ("Field 1", "21:00"), "9th place pin"
    assert {n for g in games if g["timeslot"] == "23:00" for n in g["teams"]} == {f"Team {i}" for i in range(25, 31)}
    assert as_set(apply_swaps(fixed, result["swaps"])) == as_set(games), "the swaps turn TUC's week into the schedule"
    assert result["scoreChange"] > 0


def tiny_playoff(matchups: list[tuple[str, str]], history_at_11: tuple[str, str]) -> dict:
    """Four teams, one field, 10pm and 11pm; week 1 is the Regular season, week 2 a Playoff week as TUC has it."""
    (a, b), (c, d) = matchups
    late = sorted(set(f"Team {i}" for i in range(1, 5)) - set(history_at_11), key=lambda n: n[-1])
    history = [
        {"week": 1, "field": "Field 1", "timeslot": "22:00", "teams": late},
        {"week": 1, "field": "Field 1", "timeslot": "23:00", "teams": list(history_at_11)},
    ]
    fixed = [
        {"field": "Field 1", "timeslot": "22:00", "teams": [a, b]},
        {"field": "Field 1", "timeslot": "23:00", "teams": [c, d]},
    ]
    return playoff_week(fixed, history, 2, 1, fields=["Field 1"], timeslots=["22:00", "23:00"])


def test_no_swaps_needed_when_tucs_week_already_scores_best():
    # Teams 3 and 4 played at 11pm in week 1, and TUC already has Teams 1 and 2 there.
    problem = tiny_playoff([("Team 3", "Team 4"), ("Team 1", "Team 2")], ("Team 3", "Team 4"))

    result = solve(problem)

    assert as_set(result["games"]) == as_set(problem["fixedMatchups"])
    assert result["swaps"] == []
    assert result["scoreChange"] == 0


def test_one_swap_moves_the_teams_owed_11pm_there():
    problem = tiny_playoff([("Team 1", "Team 2"), ("Team 3", "Team 4")], ("Team 3", "Team 4"))

    result = solve(problem)

    assert {n for g in result["games"] if g["timeslot"] == "23:00" for n in g["teams"]} == {"Team 1", "Team 2"}
    [swap] = result["swaps"]
    assert as_set(swap["games"]) == as_set(problem["fixedMatchups"])
    assert as_set(apply_swaps(problem["fixedMatchups"], result["swaps"])) == as_set(result["games"])


def test_when_fixed_matchups_make_11pm_balance_impossible_the_run_succeeds_and_names_the_teams_out_of_balance():
    # Teams 1 and 2 played at 11pm in week 1, and the bracket pairs each with a team that did not.
    problem = tiny_playoff([("Team 1", "Team 3"), ("Team 2", "Team 4")], ("Team 1", "Team 2"))

    result = solve(problem)

    assert "games" in result
    statement = next(s for s in result["diagnostics"]["explanation"] if s.startswith("Out of 11pm balance"))
    at_11 = next(g["teams"] for g in result["games"] if g["timeslot"] == "23:00")
    owed_twice = next(n for n in at_11 if n in ("Team 1", "Team 2"))
    never = ({"Team 3", "Team 4"} - set(at_11)).pop()
    assert statement == f"Out of 11pm balance: {', '.join(sorted([f'{owed_twice} has 2', f'{never} has 0'], key=lambda s: s.split()[1]))}; every team should have 1."


def test_a_pin_holds_over_11pm_balance():
    problem = tiny_playoff([("Team 3", "Team 4"), ("Team 1", "Team 2")], ("Team 3", "Team 4"))
    problem["fixedMatchups"][0]["placement"] = 1
    problem["playoffPins"] = [{"placement": 1, "field": "Field 1", "timeslot": "23:00"}]

    result = solve(problem)

    assert {"field": "Field 1", "timeslot": "23:00", "teams": ["Team 3", "Team 4"]} in result["games"]


def test_score_lists_broken_fixed_matchups_and_pins_for_a_hand_edit():
    problem = tiny_playoff([("Team 3", "Team 4"), ("Team 1", "Team 2")], ("Team 3", "Team 4"))
    problem["fixedMatchups"][0]["placement"] = 1
    problem["playoffPins"] = [{"placement": 1, "field": "Field 1", "timeslot": "22:00"}]
    games = [
        {"field": "Field 1", "timeslot": "22:00", "teams": ["Team 1", "Team 4"]},
        {"field": "Field 1", "timeslot": "23:00", "teams": ["Team 3", "Team 2"]},
    ]

    assert scored(problem, games)["brokenRules"] == ["Fixed matchups", "Playoff pin: 1st place game on Field 1 at 22:00"]


def test_rejects_fixed_matchups_that_leave_a_team_out():
    problem = tiny_playoff([("Team 3", "Team 4"), ("Team 1", "Team 2")], ("Team 3", "Team 4"))
    problem["fixedMatchups"].pop()

    with pytest.raises(ValueError, match="bracket not populated"):
        solve(problem)

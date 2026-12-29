from solver.handler import handler
from solver.models import SimulateResult

MARGINS = {"intercept": 4.0, "slope": 0.02, "sd": 3.0}


def request(ratings: list[int], seed: int = 7, k: float = 32, margin_model: dict = MARGINS) -> dict:
    teams = [{"name": f"Team {i + 1}", "rating": r} for i, r in enumerate(ratings)]
    games = [
        {"field": "Field 1", "timeslot": "19:00", "teams": [teams[i]["name"], teams[i + 1]["name"]]}
        for i in range(0, len(teams), 2)
    ]
    return {"schemaVersion": "3", "teams": teams, "games": games, "kFactor": k, "marginModel": margin_model, "seed": seed}


def test_same_seed_gives_the_same_results_and_ratings():
    ratings = [1500 + 13 * i for i in range(30)]
    first = handler(request(ratings, seed=7), None)
    SimulateResult.model_validate(first)
    assert handler(request(ratings, seed=7), None) == first
    assert handler(request(ratings, seed=8), None) != first


def test_results_follow_the_games_in_order_with_their_slots():
    payload = request([1500, 1500, 1600, 1400])
    result = handler(payload, None)
    assert [(r["field"], r["timeslot"], r["teams"]) for r in result["results"]] == [
        (g["field"], g["timeslot"], g["teams"]) for g in payload["games"]
    ]
    assert [t["name"] for t in result["teams"]] == ["Team 1", "Team 2", "Team 3", "Team 4"]


def test_a_win_between_equal_teams_moves_half_the_k_factor():
    # No noise and a positive margin: the higher-drawn side always wins by 4.
    result = handler(request([1500, 1500], k=32, margin_model={"intercept": 4.0, "slope": 0.0, "sd": 0.0}), None)
    margin = result["results"][0]["margin"]
    assert abs(margin) == 4
    winner, loser = (0, 1) if margin > 0 else (1, 0)
    assert result["teams"][winner]["rating"] == 1516
    assert result["teams"][loser]["rating"] == 1484


def test_an_upset_on_the_400_point_scale_moves_ten_elevenths_of_k():
    # Team 2 is 400 below Team 1, so its expected score is 1/11; with K = 22 a win earns 22 × 10/11 = 20.
    # Over many seeds the underdog wins about 1 in 11, and every result moves ratings by exactly 2 or 20.
    model = {"intercept": 4.0, "slope": 0.0, "sd": 0.0}
    upsets = 0
    for seed in range(1100):
        result = handler(request([1900, 1500], seed=seed, k=22, margin_model=model), None)
        ratings = [t["rating"] for t in result["teams"]]
        if result["results"][0]["margin"] < 0:
            upsets += 1
            assert ratings == [1880, 1520]
        else:
            assert ratings == [1902, 1498]
    assert 60 <= upsets <= 140


def test_a_tie_counts_as_half_a_win():
    # A margin rounding to 0 is a tie: the 200-point favourite (expected 0.76) gives up 32 × 0.26 ≈ 8.
    result = handler(request([1700, 1500], k=32, margin_model={"intercept": 0.0, "slope": 0.0, "sd": 0.0}), None)
    assert result["results"][0]["margin"] == 0
    assert [t["rating"] for t in result["teams"]] == [1692, 1508]


def test_teams_without_a_game_keep_their_rating():
    payload = request([1500, 1500, 1600, 1400])
    payload["games"] = payload["games"][:1]
    result = handler(payload, None)
    assert [t["rating"] for t in result["teams"][2:]] == [1600, 1400]

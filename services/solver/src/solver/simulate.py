import random

from solver.models import SimulateRequest, SimulateResult


def simulate(payload: object) -> dict:
    """Draws one Backtest week's Simulated results and applies simple Elo to every Game (ADR-0007)."""
    request = SimulateRequest.model_validate(payload).model_dump()
    rng = random.Random(request["seed"])
    model = request["marginModel"]
    ratings = {team["name"]: team["rating"] for team in request["teams"]}
    results = []
    for game in request["games"]:
        a, b = game["teams"]
        expected = 1 / (1 + 10 ** ((ratings[b] - ratings[a]) / 400))
        a_wins = rng.random() < expected
        winner, loser = (a, b) if a_wins else (b, a)
        drawn = model["intercept"] + model["slope"] * (ratings[winner] - ratings[loser]) + rng.gauss(0, model["sd"])
        margin = max(0, round(drawn))
        actual = 0.5 if margin == 0 else 1.0 if a_wins else 0.0
        # Zero-sum in whole points, since Ratings are integers.
        change = round(request["kFactor"] * (actual - expected))
        ratings[a] += change
        ratings[b] -= change
        results.append({**game, "margin": margin if a_wins else -margin})
    teams = [{"name": team["name"], "rating": ratings[team["name"]]} for team in request["teams"]]
    return SimulateResult(schemaVersion="3", results=results, teams=teams).model_dump()

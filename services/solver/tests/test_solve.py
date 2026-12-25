import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from solver.models import SolveResult
from solver.solve import solve

FIXTURES = Path(__file__).resolve().parents[3] / "packages" / "schema" / "fixtures"


def problem() -> dict:
    return json.loads((FIXTURES / "thirty-team-problem.json").read_text())


def test_solve_schedules_every_team_once_and_fills_every_slot():
    payload = problem()
    result = solve(payload)

    SolveResult.model_validate(result)
    played = [team for game in result["games"] for team in game["teams"]]
    assert sorted(played) == sorted(payload["teams"])

    slots = [(game["field"], game["timeslot"]) for game in result["games"]]
    expected = [
        (field, timeslot)
        for timeslot in payload["timeslots"]
        for field in payload["fields"]
    ]
    assert sorted(slots) == sorted(expected)


def test_solve_reports_the_rule_that_keeps_the_grid_from_being_filled():
    payload = problem()
    payload["teams"] = payload["teams"][:-1]

    result = solve(payload)

    SolveResult.model_validate(result)
    assert result == {
        "schemaVersion": "1",
        "rules": ["Every team plays once and every slot is filled"],
    }


def test_solve_rejects_a_payload_that_breaks_the_schema():
    payload = problem()
    del payload["schemaVersion"]

    with pytest.raises(ValidationError):
        solve(payload)


def test_solve_rejects_unknown_fields():
    payload = problem()
    payload["seed"] = 1

    with pytest.raises(ValidationError):
        solve(payload)

from solver.models import Game, SolveProblem, SolveResult


class InvalidProblem(Exception):
    """The problem cannot fill every slot with every team playing once."""


def solve(payload: object) -> dict:
    problem = SolveProblem.model_validate(payload)
    data = problem.model_dump()
    teams: list[str] = data["teams"]
    fields: list[str] = data["fields"]
    timeslots: list[str] = data["timeslots"]
    slots = [(field, timeslot) for timeslot in timeslots for field in fields]
    if len(teams) != 2 * len(slots):
        raise InvalidProblem(
            f"Team count must be twice the number of slots ({len(teams)} teams, {len(slots)} slots)."
        )

    games = [
        Game(
            field=field,
            timeslot=timeslot,
            teams=[teams[index * 2], teams[index * 2 + 1]],
        )
        for index, (field, timeslot) in enumerate(slots)
    ]
    return SolveResult(schemaVersion="1", games=games).model_dump()

from solver.models import Game, InfeasibilityReport, ScheduleResult, SolveProblem

GRID_RULE = "Every team plays once and every slot is filled"


def solve(payload: object) -> dict:
    problem = SolveProblem.model_validate(payload)
    data = problem.model_dump()
    teams: list[str] = data["teams"]
    fields: list[str] = data["fields"]
    timeslots: list[str] = data["timeslots"]
    slots = [(field, timeslot) for timeslot in timeslots for field in fields]
    if len(teams) != 2 * len(slots):
        return InfeasibilityReport(schemaVersion="1", rules=[GRID_RULE]).model_dump()

    games = [
        Game(
            field=field,
            timeslot=timeslot,
            teams=[teams[index * 2], teams[index * 2 + 1]],
        )
        for index, (field, timeslot) in enumerate(slots)
    ]
    return ScheduleResult(schemaVersion="1", games=games).model_dump()

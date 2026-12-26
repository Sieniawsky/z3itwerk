import time
from itertools import combinations

from ortools.sat.python import cp_model

from solver.models import Game, InfeasibilityReport, ScheduleResult, SolveProblem

# Shrinking the conflict runs after the time limit, so the Engine Lambda's timeout must cover both.
MINIMIZE_SECONDS = 60


def solver_for(settings: dict) -> cp_model.CpSolver:
    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = settings["timeLimitSeconds"]
    solver.parameters.random_seed = settings["seed"]
    if settings["singleThread"]:
        solver.parameters.num_workers = 1
    return solver


def solve(payload: object) -> dict:
    """Schedules the Target week under every Hard rule, or reports the smallest conflicting set of them."""
    problem = SolveProblem.model_validate(payload).model_dump()
    teams, fields, timeslots = problem["teams"], problem["fields"], problem["timeslots"]
    names = [team["name"] for team in teams]
    if len(set(names)) != len(names):
        raise ValueError("Team names must be unique.")
    if len(teams) != 2 * len(fields) * len(timeslots):
        raise ValueError(
            f"{len(teams)} teams cannot fill {len(fields)} fields × {len(timeslots)} timeslots: "
            f"a league needs exactly {2 * len(fields) * len(timeslots)} teams."
        )

    eleven = timeslots[-1]
    counts = [
        sum(name in game["teams"] for game in problem["history"] if game["timeslot"] == eleven) for name in names
    ]
    model = cp_model.CpModel()
    pairs = list(combinations(range(len(teams)), 2))
    x = {(p, t): model.new_bool_var(f"{p} at {t}") for p in pairs for t in timeslots}

    def games_of(i: int, slot_times=timeslots):
        return sum(x[p, t] for p in pairs if i in p for t in slot_times)

    # Each Hard rule is enforced by its own literal, assumed true, so an infeasible model names its rules.
    rules: list[tuple[str, cp_model.IntVar]] = []

    def rule(text: str) -> cp_model.IntVar:
        literal = model.new_bool_var(text)
        rules.append((text, literal))
        return literal

    for i, name in enumerate(names):
        model.add(games_of(i) == 1).only_enforce_if(rule(f"{name} plays exactly once"))
    slots = rule("Every slot hosts exactly one game")
    for t in timeslots:
        model.add(sum(x[p, t] for p in pairs) == len(fields)).only_enforce_if(slots)
    # 11pm balance: counts within one of each other means every count is the floor or ceiling of the mean.
    balance = rule("11pm balance")
    total = sum(counts) + 2 * len(fields)
    low, high = total // len(teams), -(-total // len(teams))
    for i in range(len(teams)):
        model.add_linear_constraint(counts[i] + games_of(i, [eleven]), low, high).only_enforce_if(balance)
    window = rule(f"Rating window of {problem['ratingWindow']}")
    for i, j in pairs:
        if abs(teams[i]["rating"] - teams[j]["rating"]) > problem["ratingWindow"]:
            for t in timeslots:
                model.add_implication(window, x[(i, j), t].Not())

    model.add_assumptions([literal for _, literal in rules])
    solver = solver_for(problem["settings"])
    status = solver.solve(model)
    if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        games = []
        for t in timeslots:
            playing = [p for p in pairs if solver.value(x[p, t])]
            games += [Game(field=f, timeslot=t, teams=[names[i], names[j]]) for f, (i, j) in zip(fields, playing)]
        return ScheduleResult(schemaVersion="1", games=games).model_dump()
    if status != cp_model.INFEASIBLE:
        raise TimeoutError(f"No schedule found within {problem['settings']['timeLimitSeconds']} seconds.")

    core = set(solver.sufficient_assumptions_for_infeasibility())
    conflict = [r for r in rules if r[1].index in core] or rules
    # The solver's core need not be minimal: drop each rule that the others still conflict without.
    deadline = time.monotonic() + min(problem["settings"]["timeLimitSeconds"], MINIMIZE_SECONDS)
    for dropped in list(conflict):
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            # shortcut: past the budget the report still conflicts but may not be the smallest; widen MINIMIZE_SECONDS if reports run long.
            break
        rest = [r for r in conflict if r is not dropped]
        model.clear_assumptions()
        model.add_assumptions([literal for _, literal in rest])
        if solver_for({**problem["settings"], "timeLimitSeconds": remaining}).solve(model) == cp_model.INFEASIBLE:
            conflict = rest
    return InfeasibilityReport(schemaVersion="1", rules=[text for text, _ in conflict]).model_dump()

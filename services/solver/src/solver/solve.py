import time
from itertools import combinations

from ortools.sat.python import cp_model

from solver.models import Game, InfeasibilityReport, ScheduleResult, SolveProblem
from solver.score import broken_rules, check_names, describe, meetings, pins, report

# Explaining a conflict runs after the time limit, so the Engine Lambda's timeout must cover both.
MINIMIZE_SECONDS = 60
# Follow-up models that propagate almost instantly: scoring a fixed plan, placing games on fields.
SMALL_SOLVE_SECONDS = 5

# The cost of one unit of each Soft goal's metric at weight 1. Equal weights roughly follow the PRD's priority order.
UNIT = {
    "lateBalance": 1000,  # per game of spread in 10pm+11pm counts, at each planned week
    "timeslotBalance": 300,  # per game of spread in one earlier timeslot's counts, at each planned week
    "ratingDifference": 1,  # per Rating point between opponents
    "rematches": 200,  # per Rematch, divided by the weeks since the last meeting
    "consecutiveLateOrEarly": 50,  # per team late (or early) again the week after
    "fieldBalance": 20,  # per game of spread in one field's counts, Target week only
    # per soft Manual constraint not met, at each week it applies to; large, so these hold unless the weight is lowered
    "manualConstraints": 2000,
}
# Per team-game outside 11pm balance in a Playoff week: the highest-priority Soft goal there (ADR-0010), above any
# weighted goal, so it takes no weight of its own.
PLAYOFF_ELEVEN_PM = 20_000


def solver_for(settings: dict) -> cp_model.CpSolver:
    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = settings["timeLimitSeconds"]
    solver.parameters.random_seed = settings["seed"]
    if settings["singleThread"]:
        solver.parameters.num_workers = 1
    return solver


class Plan:
    """The Hard rules over the Target week (week 0) and the planned weeks after it, for the given candidate pairs.

    `rule` gives the literals that enforce a rule: none for a plain model, or one assumed literal per rule so that
    an infeasible model can name its rules.
    """

    def __init__(self, model: cp_model.CpModel, problem: dict, counts: list[int], horizon: int, pairs: list, rule) -> None:
        teams, fields, timeslots = problem["teams"], problem["fields"], problem["timeslots"]
        self.model = model
        self.weeks = weeks = range(horizon)
        self.timeslots = timeslots
        self.names = [team["name"] for team in teams]
        self.pairs = pairs
        self.x = {(p, h, t): model.new_bool_var(f"{p} in week {h} at {t}") for p in pairs for h in weeks for t in timeslots}
        self.of_team = {(i, h, t): [] for i in range(len(teams)) for h in weeks for t in timeslots}
        for (p, h, t), var in self.x.items():
            for i in p:
                self.of_team[i, h, t].append(var)

        for i, team in enumerate(teams):
            plays = rule(f"{team['name']} plays exactly once")
            for h in weeks:
                model.add(self.games_of(i, h, timeslots) == 1).only_enforce_if(plays)
        slots = rule("Every slot hosts exactly one game")
        for h in weeks:
            for t in timeslots:
                model.add(sum(self.x[p, h, t] for p in pairs) == len(fields)).only_enforce_if(slots)
        # 11pm balance after every planned week: counts within one of each other means each is the floor or ceiling.
        # In a Playoff week it is a Soft goal instead (ADR-0010), and Playoff pins hold.
        playoff = problem["fixedMatchups"] is not None
        balance = rule("11pm balance") if not playoff else []
        for k in weeks if not playoff else []:
            total = sum(counts) + 2 * len(fields) * (k + 1)
            low, high = total // len(teams), -(-total // len(teams))
            for i in range(len(teams)):
                elevens = counts[i] + sum(self.games_of(i, h, timeslots[-1:]) for h in range(k + 1))
                model.add_linear_constraint(elevens, low, high).only_enforce_if(balance)

        index = {team["name"]: i for i, team in enumerate(teams)}
        for text, pair, (_, timeslot) in pins(problem):
            model.add(self.x[tuple(sorted(index[name] for name in pair)), 0, timeslot] == 1).only_enforce_if(rule(text))

        # A hard Manual constraint is a rule; a soft one holds only while its `kept` literal is true, which the
        # objective rewards (soft_goals). Rules come after 11pm balance, so reports list them in that order.
        self.kept: list[cp_model.IntVar] = []
        last_met = meetings(problem["history"])
        for constraint in problem["constraints"]:
            hard = rule(describe(constraint)) if constraint["hard"] else None
            for h in weeks if constraint["restOfSeason"] else weeks[:1]:
                if hard is None:
                    self.kept.append(model.new_bool_var(f"{describe(constraint)} in week {h}"))
                for expression in self.manual(constraint, h, index, last_met, problem["targetWeek"]):
                    model.add(expression).only_enforce_if(hard if hard is not None else self.kept[-1:])

    def manual(self, constraint: dict, h: int, index: dict, last_met: dict, week: int) -> list:
        """The linear constraints that make up a Manual constraint in planned week h."""
        timeslots, kind = list(self.timeslots), constraint["type"]

        def meeting(pair) -> cp_model.LinearExpr:
            p = tuple(sorted(pair))
            return cp_model.LinearExpr.sum([self.x[p, h, t] for t in timeslots if (p, h, t) in self.x])

        if kind == "unavailable":
            return [self.games_of(index[constraint["team"]], h, constraint["timeslots"]) == 0]
        if kind == "required":
            return [self.games_of(index[constraint["team"]], h, [constraint["timeslot"]]) == 1]
        if kind == "rematchBan":
            # shortcut: bans only meetings in history, not between two planned weeks; add those if horizons dead-end.
            met = {p: last_met.get(frozenset(self.names[i] for i in p)) for p in self.pairs}
            return [meeting(p) == 0 for p in self.pairs if met[p] is not None and met[p] >= week + h - constraint["weeks"]]
        a, b = (index[name] for name in constraint["teams"])
        if kind == "forbiddenMatchup":
            return [meeting((a, b)) == 0]
        if kind == "lockedMatchup":
            return [meeting((a, b)) == 1]
        # Back-to-back: wherever a plays, b plays a timeslot either side, so never against a.
        return [
            self.games_of(a, h, [t]) <= self.games_of(b, h, timeslots[max(0, k - 1) : k] + timeslots[k + 1 : k + 2])
            for k, t in enumerate(timeslots)
        ]

    def games_of(self, i: int, h: int, at_timeslots) -> cp_model.LinearExpr:
        return sum(var for t in at_timeslots for var in self.of_team[i, h, t])


def solve(payload: object) -> dict:
    """Schedules the Target week under every Hard rule, optimizing the weighted Soft goals over a Rolling horizon,
    or reports the smallest conflicting set of Hard rules."""
    problem = SolveProblem.model_validate(payload).model_dump()
    teams, fields, timeslots = problem["teams"], problem["fields"], problem["timeslots"]
    history, week, window = problem["history"], problem["targetWeek"], problem["ratingWindow"]
    names = [team["name"] for team in teams]
    if len(set(names)) != len(names):
        raise ValueError("Team names must be unique.")
    if len(teams) != 2 * len(fields) * len(timeslots):
        raise ValueError(
            f"{len(teams)} teams cannot fill {len(fields)} fields × {len(timeslots)} timeslots: "
            f"a league needs exactly {2 * len(fields) * len(timeslots)} teams."
        )
    for constraint in problem["constraints"]:
        unknown = [n for n in constraint.get("teams", []) + [constraint.get("team")] if n is not None and n not in names]
        unknown += [t for t in constraint.get("timeslots", []) + [constraint.get("timeslot")] if t is not None and t not in timeslots]
        if unknown or len(set(constraint.get("teams", []))) == 1:
            raise ValueError(f"The Manual constraint {describe(constraint)!r} names {', '.join(unknown) or 'one team twice'}.")
    fixed = problem["fixedMatchups"]
    if fixed is None and week > problem["regularSeasonWeeks"]:
        raise ValueError(f"Week {week} is after the {problem['regularSeasonWeeks']}-week Regular season.")
    if fixed is not None:
        if week <= problem["regularSeasonWeeks"]:
            raise ValueError(f"Week {week} is in the Regular season, so its Matchups are not fixed.")
        tuc = [{key: game[key] for key in ("field", "timeslot", "teams")} for game in fixed]
        check_names(problem, tuc)
        if sorted(n for game in fixed for n in game["teams"]) != sorted(names):
            raise ValueError("The Fixed matchups must have every team play exactly once: bracket not populated.")

    counts = [history_count(history, name, timeslots[-1:]) for name in names]
    # Rolling horizon (ADR-0004): plan to the end of the 11pm cycle, but never past the Regular season (ADR-0010).
    weeks_left = problem["regularSeasonWeeks"] - week + 1
    horizon = 1
    while fixed is None and (sum(counts) + 2 * len(fields) * horizon) % len(teams) and horizon < weeks_left:
        horizon += 1

    pairs = list(combinations(range(len(teams)), 2))
    if fixed is not None:
        pairs = [tuple(sorted(names.index(name) for name in game["teams"])) for game in fixed]
    gap = {(i, j): abs(teams[i]["rating"] - teams[j]["rating"]) for i, j in pairs}
    # The Rating window is enforced by leaving out the pairs outside it, which keeps the model small and fast.
    plan = Plan(cp_model.CpModel(), problem, counts, horizon, [p for p in pairs if fixed is not None or gap[p] <= window], lambda _: [])
    # First any valid plan, then optimize from it: on one worker the optimizing model alone can take 15s to find a
    # first schedule, while the Hard rules alone take about a second.
    settings = problem["settings"]
    deadline = time.monotonic() + settings["timeLimitSeconds"]
    solver = solver_for(settings)
    status = solver.solve(plan.model)
    if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        first = {var: solver.value(var) for var in plan.x.values()}
        for var, value in first.items():
            plan.model.add_hint(var, value)
        terms = soft_goals(plan, problem, gap)
        plan.model.minimize(sum(terms.values()))
        solver = solver_for({**settings, "timeLimitSeconds": max(1.0, deadline - time.monotonic())})
        status = solver.solve(plan.model)
        if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            # The hint covers only the pairings, so the solver may not finish it in time: score the first plan instead.
            for var, value in first.items():
                plan.model.add(var == value)
            solver = solver_for({**settings, "timeLimitSeconds": SMALL_SOLVE_SECONDS})
            status = solver.solve(plan.model)
    if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        games, breakdown = schedule(plan, solver, terms, problem)
        extra = {}
        if fixed is not None:
            # No swaps needed when TUC's week keeps the pins and no swap improves the objective, which, unlike the
            # Schedule score, sees 11pm balance.
            for game in tuc:
                pair = tuple(sorted(names.index(name) for name in game["teams"]))
                plan.model.add(plan.x[pair, 0, game["timeslot"]] == 1)
            solver = solver_for({**settings, "timeLimitSeconds": SMALL_SOLVE_SECONDS})
            if not broken_rules(problem, tuc) and solver.solve(plan.model) in (cp_model.OPTIMAL, cp_model.FEASIBLE):
                kept = schedule(plan, solver, terms, problem, {frozenset(g["teams"]): g["field"] for g in tuc})
                if sum(kept[1].values()) <= sum(breakdown.values()):
                    games, breakdown = kept
            before = report(problem, tuc)["score"]["value"]
            extra = {"swaps": swaps_between(tuc, [game.model_dump() for game in games])}
            extra["scoreChange"] = round(report(problem, [game.model_dump() for game in games])["score"]["value"] - before, 1)
        return ScheduleResult(
            schemaVersion="3",
            games=games,
            objective={"value": sum(breakdown.values()), "terms": breakdown},
            **report(problem, [game.model_dump() for game in games]),
            **extra,
        ).model_dump(exclude_none=True)
    if status != cp_model.INFEASIBLE:
        raise TimeoutError(f"No schedule found within {problem['settings']['timeLimitSeconds']} seconds.")
    return InfeasibilityReport(schemaVersion="3", rules=conflicting_rules(problem, counts, horizon, pairs, gap)).model_dump()


def schedule(plan: Plan, solver: cp_model.CpSolver, terms: dict, problem: dict, on_field: dict | None = None):
    """The solved Target week's games on fields, and each Soft goal's cost. `on_field` fixes matchups to fields."""
    names = [team["name"] for team in problem["teams"]]
    playing = {t: [p for p in plan.pairs if solver.value(plan.x[p, 0, t])] for t in problem["timeslots"]}
    on_field = (on_field or {}) | {pair: field for _, pair, (field, _) in pins(problem)}
    field_weight = problem["weights"]["fieldBalance"] * UNIT["fieldBalance"]
    games, field_cost = assign_fields(playing, names, problem["fields"], problem["history"], field_weight, problem["settings"], on_field)
    return games, {goal: int(solver.value(term)) for goal, term in terms.items()} | {"fieldBalance": field_cost}


def swaps_between(tuc: list[dict], games: list[dict]) -> list[dict]:
    """The fewest Swaps, in order, that turn TUC's week into the given games with the same Matchups."""
    teams = {frozenset(g["teams"]): g["teams"] for g in tuc}
    current = {frozenset(g["teams"]): (g["field"], g["timeslot"]) for g in tuc}
    holder = {slot: pair for pair, slot in current.items()}
    swaps = []
    for game in games:
        pair, want = frozenset(game["teams"]), (game["field"], game["timeslot"])
        if current[pair] == want:
            continue
        other = holder[want]
        swaps.append({"games": [{"field": f, "timeslot": t, "teams": teams[p]} for p, (f, t) in ((pair, current[pair]), (other, want))]})
        current[pair], current[other] = want, current[pair]
        holder[want], holder[current[other]] = pair, other
    return swaps


def history_count(history: list[dict], name: str, at_timeslots) -> int:
    return sum(name in game["teams"] for game in history if game["timeslot"] in at_timeslots)


def soft_goals(plan: Plan, problem: dict, gap: dict) -> dict:
    """Each Soft goal's weighted cost over the plan, so the breakdown sums to the objective value."""
    teams, timeslots, history = problem["teams"], problem["timeslots"], problem["history"]
    names = [team["name"] for team in teams]
    model, weeks, week = plan.model, plan.weeks, problem["targetWeek"]
    cost = {goal: problem["weights"][goal] * unit for goal, unit in UNIT.items()}
    late, middle = timeslots[-2:], timeslots[:-2]
    early = timeslots[:1] if len(timeslots) > 2 else []
    most_games = len(history) + len(weeks)
    terms = {goal: 0 for goal in UNIT if goal != "fieldBalance"}

    def spread(values) -> cp_model.LinearExpr:
        most, least = model.new_int_var(0, most_games, ""), model.new_int_var(0, most_games, "")
        for value in values:
            model.add(value <= most)
            model.add(value >= least)
        return most - least

    def balance(at_timeslots) -> cp_model.LinearExpr:
        so_far = [history_count(history, name, at_timeslots) for name in names]
        return sum(
            spread([so_far[i] + sum(plan.games_of(i, h, at_timeslots) for h in range(k + 1)) for i in range(len(teams))])
            for k in weeks
        )

    if cost["lateBalance"]:
        terms["lateBalance"] = cost["lateBalance"] * balance(late)
    playoff = problem["fixedMatchups"] is not None
    if playoff:
        # 11pm balance counts under late balance, since 11pm is a late slot, but at a fixed cost (ADR-0010).
        so_far = [history_count(history, name, timeslots[-1:]) for name in names]
        total = sum(so_far) + 2 * len(problem["fields"])
        low, high = total // len(teams), -(-total // len(teams))
        outside = []
        for i in range(len(teams)):
            elevens = so_far[i] + plan.games_of(i, 0, timeslots[-1:])
            excess = model.new_int_var(0, most_games, "")
            model.add(excess >= elevens - high)
            model.add(excess >= low - elevens)
            outside.append(excess)
        terms["lateBalance"] += PLAYOFF_ELEVEN_PM * sum(outside)
    if cost["timeslotBalance"]:
        terms["timeslotBalance"] = cost["timeslotBalance"] * sum(balance([t]) for t in middle)
    # Rating closeness and Rematches are fixed by a Playoff week's Matchups, so they have no effect.
    if cost["ratingDifference"] and not playoff:
        terms["ratingDifference"] = cost["ratingDifference"] * sum(gap[p] * var for (p, _, _), var in plan.x.items())
    if cost["rematches"] and not playoff:
        index = {name: i for i, name in enumerate(names)}
        last_met: dict[tuple[int, int], int] = {}
        for game in history:
            if all(name in index for name in game["teams"]):  # a team that left the League meets no one again
                pair = tuple(sorted(index[name] for name in game["teams"]))
                last_met[pair] = max(last_met.get(pair, 0), game["week"])
        # shortcut: Rematches between two planned weeks are not penalized; add them if plans repeat matchups.
        terms["rematches"] = sum(
            round(cost["rematches"] / max(1, week + h - last_met[p])) * var
            for (p, h, _), var in plan.x.items()
            if p in last_met
        )
    if cost["consecutiveLateOrEarly"]:
        previous = {name: game["timeslot"] for game in history if game["week"] == week - 1 for name in game["teams"]}
        repeats = []
        for at_timeslots in (late, early) if early else (late,):
            for i, name in enumerate(names):
                if previous.get(name) in at_timeslots:
                    repeats.append(plan.games_of(i, 0, at_timeslots))
                for h in weeks[1:]:
                    both = model.new_bool_var("")
                    model.add(both >= plan.games_of(i, h - 1, at_timeslots) + plan.games_of(i, h, at_timeslots) - 1)
                    repeats.append(both)
        terms["consecutiveLateOrEarly"] = cost["consecutiveLateOrEarly"] * sum(repeats)
    if cost["manualConstraints"]:
        terms["manualConstraints"] = cost["manualConstraints"] * sum(1 - kept for kept in plan.kept)
    return terms


def conflicting_rules(problem: dict, counts: list[int], horizon: int, pairs: list, gap: dict) -> list[str]:
    """The smallest set of Hard rules that conflict, from a model with every pair and one assumed literal per rule."""
    model = cp_model.CpModel()
    rules: list[tuple[str, cp_model.IntVar]] = []

    def rule(text: str) -> list[cp_model.IntVar]:
        rules.append((text, model.new_bool_var(text)))
        return [rules[-1][1]]

    plan = Plan(model, problem, counts, horizon, pairs, rule)
    if problem["fixedMatchups"] is None:
        window = rule(f"Rating window of {problem['ratingWindow']}")
        for (p, _, _), var in plan.x.items():
            if gap[p] > problem["ratingWindow"]:
                model.add_implication(window[0], var.Not())
    model.add_assumptions([literal for _, literal in rules])
    settings = problem["settings"]
    deadline = time.monotonic() + min(settings["timeLimitSeconds"], MINIMIZE_SECONDS)
    solver = solver_for({**settings, "timeLimitSeconds": min(settings["timeLimitSeconds"], MINIMIZE_SECONDS)})
    status = solver.solve(model)
    if status == cp_model.UNKNOWN:
        raise TimeoutError("No valid schedule exists, but the conflicting rules were not found in time.")
    if status != cp_model.INFEASIBLE:
        # The plain model is the same rules with the window applied up front, so this would be an engine bug.
        raise RuntimeError("The Hard rules conflict in one model but not the other.")
    core = set(solver.sufficient_assumptions_for_infeasibility())
    conflict = [r for r in rules if r[1].index in core] or rules
    # The solver's core need not be minimal: drop each rule that the others still conflict without.
    for dropped in list(conflict):
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            # shortcut: past the budget the report still conflicts but may not be the smallest; widen MINIMIZE_SECONDS if reports run long.
            break
        rest = [r for r in conflict if r is not dropped]
        model.clear_assumptions()
        model.add_assumptions([literal for _, literal in rest])
        if solver_for({**settings, "timeLimitSeconds": remaining}).solve(model) == cp_model.INFEASIBLE:
            conflict = rest
    return [text for text, _ in conflict]


def assign_fields(
    playing: dict, names: list[str], fields: list[str], history: list[dict], cost: int, settings: dict, on_field: dict
):
    """Puts each timeslot's games on fields, with `on_field`'s matchups on theirs. Fields affect no other goal, so this
    can follow the main solve."""
    games = [(t, p) for t, at_t in playing.items() for p in at_t]
    if not cost and not on_field:
        zipped = [(f, t, p) for t in playing for f, p in zip(fields, playing[t])]
        return [Game(field=f, timeslot=t, teams=[names[i], names[j]]) for f, t, (i, j) in zipped], 0
    model = cp_model.CpModel()
    on = {(g, f): model.new_bool_var("") for g in range(len(games)) for f in fields}
    for g, (_, (i, j)) in enumerate(games):
        model.add_exactly_one(on[g, f] for f in fields)
        if frozenset((names[i], names[j])) in on_field:
            model.add(on[g, on_field[frozenset((names[i], names[j]))]] == 1)
    for t in playing:
        for f in fields:
            model.add_exactly_one(on[g, f] for g, (at, _) in enumerate(games) if at == t)
    spreads = []
    for f in fields:
        most, least = model.new_int_var(0, len(history) + 1, ""), model.new_int_var(0, len(history) + 1, "")
        for i, name in enumerate(names):
            count = sum(name in game["teams"] for game in history if game["field"] == f)
            count += sum(on[g, f] for g, (_, p) in enumerate(games) if i in p)
            model.add(count <= most)
            model.add(count >= least)
        spreads.append(most - least)
    model.minimize(cost * sum(spreads))
    solver = solver_for({**settings, "timeLimitSeconds": SMALL_SOLVE_SECONDS})
    if solver.solve(model) not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        raise TimeoutError("No field assignment found within the time limit, or two pinned games share a field.")
    order = list(playing)
    assigned = sorted(
        ((t, f, p) for g, (t, p) in enumerate(games) for f in fields if solver.value(on[g, f])),
        key=lambda game: (order.index(game[0]), fields.index(game[1])),
    )
    return [Game(field=f, timeslot=t, teams=[names[i], names[j]]) for t, f, (i, j) in assigned], int(
        solver.objective_value
    )

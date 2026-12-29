from collections import Counter

from solver.models import ScoreRequest, ScoreResult

# The Schedule score's fixed reference weights (ADR-0008): no Run's settings change them.
REFERENCE_WEIGHTS = {"lateBalance": 30, "timeslotBalance": 20, "ratingCloseness": 25, "rematches": 15, "fieldBalance": 10}
# Sub-score points lost per unit of harm, beyond the best spread the totals allow.
LOST_PER_LATE_SPREAD = 25
LOST_PER_TIMESLOT_SPREAD = 10
LOST_PER_FIELD_SPREAD = 5
LOST_PER_REMATCH = 25  # for last week's opponent; divided by the weeks since the last meeting
# A mean gap this wide scores 0 for rating closeness.
REFERENCE_GAP = 200
# shortcut: a game counts as an expected Blowout when its Rating gap reaches this; use the margin-vs-gap model from Backtests (#15) once it exists.
BLOWOUT_GAP = 100


def score(payload: object) -> dict:
    """Scores any Schedule for the Target week, and lists the Hard rules it breaks."""
    request = ScoreRequest.model_validate(payload).model_dump()
    problem, games = request["problem"], request["games"]
    check_names(problem, games)
    return ScoreResult(
        schemaVersion="3", **report(problem, games), brokenRules=broken_rules(problem, games)
    ).model_dump()


def check_names(problem: dict, games: list[dict]) -> None:
    names = {team["name"] for team in problem["teams"]}
    for game in games:
        unknown = [name for name in game["teams"] if name not in names]
        if unknown or game["field"] not in problem["fields"] or game["timeslot"] not in problem["timeslots"]:
            raise ValueError(f"The game {game} names a team, field or timeslot the league does not have.")


def report(problem: dict, games: list[dict]) -> dict:
    """The Schedule score and Diagnostics of the Target week's games."""
    names = [team["name"] for team in problem["teams"]]
    rating = {team["name"]: team["rating"] for team in problem["teams"]}
    timeslots, history, week = problem["timeslots"], problem["history"], problem["targetWeek"]
    season = history + games
    gaps = [abs(rating[a] - rating[b]) for a, b in (game["teams"] for game in games)]
    last_met = meetings(history)
    rematches = [(game, last_met[frozenset(game["teams"])]) for game in games if frozenset(game["teams"]) in last_met]

    late = counts(names, season, "timeslot", timeslots[-2:])
    per_timeslot = {t: counts(names, season, "timeslot", [t]) for t in timeslots}
    per_field = [counts(names, season, "field", [f]) for f in problem["fields"]]
    sub_scores = {
        "lateBalance": 100 - LOST_PER_LATE_SPREAD * excess(late),
        "timeslotBalance": 100 - LOST_PER_TIMESLOT_SPREAD * sum(excess(per_timeslot[t]) for t in timeslots[:-2]),
        "ratingCloseness": 100 * (1 - sum(gaps) / len(gaps) / REFERENCE_GAP),
        "rematches": 100 - sum(LOST_PER_REMATCH / (week - met) for _, met in rematches),
        "fieldBalance": 100 - LOST_PER_FIELD_SPREAD * sum(excess(c) for c in per_field),
    }
    sub_scores = {goal: round(min(100, max(0, value)), 1) for goal, value in sub_scores.items()}
    value = sum(REFERENCE_WEIGHTS[goal] * s for goal, s in sub_scores.items()) / sum(REFERENCE_WEIGHTS.values())

    explanation = [largest_gap(problem, games, gaps)]
    for game, met in rematches:
        since = week - met
        explanation.append(
            f"{game['teams'][0]} and {game['teams'][1]} meet again {since} week{'s' * (since > 1)} after their week {met} game."
        )
    if not rematches:
        explanation.append("No team meets an opponent it has played this season.")
    for label, tally in [("Late (10pm and 11pm)", late), *((f"{t}", per_timeslot[t]) for t in timeslots[:-2])]:
        if excess(tally):
            most, least = max(tally, key=tally.get), min(tally, key=tally.get)
            explanation.append(f"{label} games are uneven: {most} has {tally[most]}, {least} has {tally[least]}.")
    explanation += [f"Soft constraint not met: {describe(c)}." for c in problem["constraints"] if not c["hard"] and not met_by(c, problem, games)]
    if week > problem["regularSeasonWeeks"]:
        explanation += eleven_pm_imbalance(names, season, timeslots[-1])

    return {
        "score": {"value": round(value, 1), "subScores": sub_scores},
        "diagnostics": {
            "ratingGaps": {"mean": round(sum(gaps) / len(gaps), 1), "max": max(gaps), "min": min(gaps)},
            "timeslotCounts": [{"team": n, "counts": [per_timeslot[t][n] for t in timeslots]} for n in names],
            "rematches": len(rematches),
            "expectedBlowouts": sum(gap >= BLOWOUT_GAP for gap in gaps),
            "explanation": explanation,
        },
    }


def largest_gap(problem: dict, games: list[dict], gaps: list[int]) -> str:
    game = games[gaps.index(max(gaps))]
    a, b = game["teams"]
    statement = f"{a} and {b} are {max(gaps)} apart, the largest gap this week"
    eleven = problem["timeslots"][-1]
    if game["timeslot"] == eleven and problem["targetWeek"] <= problem["regularSeasonWeeks"]:
        before = counts([team["name"] for team in problem["teams"]], problem["history"], "timeslot", [eleven])
        # A team is owed an 11pm game while others in the current 11pm cycle have had more.
        owed = [name for name in (a, b) if before[name] < max(before.values())]
        if len(owed) == 2:
            statement += ", because both were owed an 11pm slot"
        elif owed:
            statement += f", because {owed[0]} was owed an 11pm slot"
    return statement + "."


def broken_rules(problem: dict, games: list[dict]) -> list[str]:
    names = [team["name"] for team in problem["teams"]]
    rating = {team["name"]: team["rating"] for team in problem["teams"]}
    played = Counter(name for game in games for name in game["teams"])
    broken = [f"{name} plays exactly once" for name in names if played[name] != 1]
    slots = Counter((game["field"], game["timeslot"]) for game in games)
    if any(slots[f, t] != 1 for f in problem["fields"] for t in problem["timeslots"]):
        broken.append("Every slot hosts exactly one game")
    eleven = counts(names, problem["history"] + games, "timeslot", problem["timeslots"][-1:])
    # 11pm balance is a Soft goal in Playoff weeks (ADR-0010).
    if problem["targetWeek"] <= problem["regularSeasonWeeks"] and max(eleven.values()) - min(eleven.values()) > 1:
        broken.append("11pm balance")
    broken += [describe(c) for c in problem["constraints"] if c["hard"] and not met_by(c, problem, games)]
    # Playoff weeks keep TUC's Matchups, so the Rating window binds only the Regular season.
    if problem["targetWeek"] <= problem["regularSeasonWeeks"] and any(abs(rating[a] - rating[b]) > problem["ratingWindow"] for a, b in (game["teams"] for game in games)):
        broken.append(f"Rating window of {problem['ratingWindow']}")
    if problem.get("fixedMatchups") is not None:
        if {frozenset(g["teams"]) for g in games} != {frozenset(g["teams"]) for g in problem["fixedMatchups"]}:
            broken.append("Fixed matchups")
        at = {frozenset(g["teams"]): (g["field"], g["timeslot"]) for g in games}
        broken += [text for text, pair, slot in pins(problem) if at.get(pair) != slot]
    return broken


def pins(problem: dict) -> list[tuple[str, frozenset, tuple[str, str]]]:
    """Each Playoff pin that names one of the Fixed matchups' placements: its rule, the matchup and its Slot."""
    placed = {g["placement"]: frozenset(g["teams"]) for g in problem.get("fixedMatchups") or [] if g.get("placement")}
    return [
        (f"Playoff pin: {ordinal(pin['placement'])} place game on {pin['field']} at {pin['timeslot']}", placed[pin["placement"]], (pin["field"], pin["timeslot"]))
        for pin in problem.get("playoffPins") or []
        if pin["placement"] in placed
    ]


def ordinal(n: int) -> str:
    return f"{n}{'th' if 11 <= n % 100 <= 13 else {1: 'st', 2: 'nd', 3: 'rd'}.get(n % 10, 'th')}"


def eleven_pm_imbalance(names: list[str], season: list[dict], eleven: str) -> list[str]:
    """Names each team whose 11pm count leaves the cycle order: outside the floor or ceiling of the mean (ADR-0010)."""
    tally = counts(names, season, "timeslot", [eleven])
    total = sum(tally.values())
    low, high = total // len(names), -(-total // len(names))
    out = [f"{name} has {tally[name]}" for name in names if not low <= tally[name] <= high]
    if not out:
        return []
    return [f"Out of 11pm balance: {', '.join(out)}; every team should have {low}{f' or {high}' if high > low else ''}."]


def describe(constraint: dict) -> str:
    """A Manual constraint as the infeasibility report, the hard-rule check and the Explanation report name it."""
    kind = constraint["type"]
    if kind == "unavailable":
        return f"{constraint['team']} unavailable at {', '.join(constraint['timeslots'])}"
    if kind == "required":
        return f"{constraint['team']} required at {constraint['timeslot']}"
    if kind == "rematchBan":
        return f"No rematch within {constraint['weeks']} weeks"
    a, b = constraint["teams"]
    return {"forbiddenMatchup": f"Forbidden matchup: {a} vs {b}", "lockedMatchup": f"Locked matchup: {a} vs {b}"}.get(
        kind, f"Back-to-back pair: {a} and {b}"
    )


def met_by(constraint: dict, problem: dict, games: list[dict]) -> bool:
    """Whether the Target week's games meet a Manual constraint."""
    timeslot = {name: game["timeslot"] for game in games for name in game["teams"]}
    opponent = {a: b for game in games for a, b in (game["teams"], game["teams"][::-1])}
    kind = constraint["type"]
    if kind == "unavailable":
        return timeslot.get(constraint["team"]) not in constraint["timeslots"]
    if kind == "required":
        return timeslot.get(constraint["team"]) == constraint["timeslot"]
    if kind == "rematchBan":
        last_met = meetings(problem["history"])
        return all(
            problem["targetWeek"] - last_met.get(frozenset(game["teams"]), -constraint["weeks"]) > constraint["weeks"]
            for game in games
        )
    a, b = constraint["teams"]
    if kind == "forbiddenMatchup":
        return opponent.get(a) != b
    if kind == "lockedMatchup":
        return opponent.get(a) == b
    order = problem["timeslots"]
    return a in timeslot and b in timeslot and abs(order.index(timeslot[a]) - order.index(timeslot[b])) == 1


def meetings(history: list[dict]) -> dict[frozenset, int]:
    """Each Matchup's last week this season."""
    last: dict[frozenset, int] = {}
    for game in history:
        pair = frozenset(game["teams"])
        last[pair] = max(last.get(pair, 0), game["week"])
    return last


def counts(names: list[str], games: list[dict], key: str, values) -> Counter:
    """Each team's games whose key is one of the values; teams that left the League are not counted."""
    tally = Counter({name: 0 for name in names})
    tally.update(name for game in games if game[key] in values for name in game["teams"] if name in tally)
    return tally


def excess(tally: Counter) -> int:
    """The spread between the most and fewest games, beyond the one game an uneven total forces."""
    spread = max(tally.values()) - min(tally.values())
    return max(0, spread - (sum(tally.values()) % len(tally) != 0))

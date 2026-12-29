from solver.score import score
from solver.simulate import simulate
from solver.solve import solve


def handler(event, _context):
    # A score request wraps its problem; a simulate request carries Elo parameters; a solve request is the problem.
    if "problem" in event:
        return score(event)
    return simulate(event) if "kFactor" in event else solve(event)

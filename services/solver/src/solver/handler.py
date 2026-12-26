from solver.score import score
from solver.solve import solve


def handler(event, _context):
    # A score request wraps its problem; a solve request is the problem itself.
    return score(event) if "problem" in event else solve(event)

from solver.solve import solve


def handler(event, _context):
    return solve(event)

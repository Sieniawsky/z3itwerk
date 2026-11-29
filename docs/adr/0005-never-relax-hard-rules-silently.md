# Never relax hard rules silently; report infeasibility instead

When the hard rules (11pm balance, rating window, hard manual constraints) cannot all hold, the solver fails and reports the smallest conflicting set of rules, rather than quietly turning a hard rule into a penalty. A schedule that bends a rule without saying so would look valid while breaking the fairness promises the league depends on. The scheduler decides what to loosen, for example widening the rating window or dropping a constraint, and re-runs.

# 11pm balance becomes a soft goal in playoff weeks

The last three weeks of every league are playoffs. Their matchups come from brackets the scheduler builds by hand in Zuluru, and only their slots can change. Playoff weeks still count toward the season's 11pm balance, but with fixed matchups the hard rule is usually unsatisfiable: the teams still owed an 11pm game must play each other at 11pm, and the brackets rarely pair them that way. For example, in a 10-week season the second 11pm cycle ends in week 10, so 18 owed teams would need to fill all nine 11pm games of the three playoff weeks. Under ADR-0005 a hard failure gives the scheduler a lever to pull, but here nothing can be loosened. So in playoff weeks, 11pm balance (including the cycle order: no team gets another 11pm game before every team has had the same number) is the highest-priority soft goal, and diagnostics name any team left out of balance. This is a stated rule, not a silent relaxation, so ADR-0005 still holds. The rolling horizon stops at the end of the regular season, because playoff matchups are not known in advance.

## Considered Options

- **Keep it hard in playoffs.** Playoff runs would often be infeasible, with no rule the scheduler could adjust.
- **Exclude playoff weeks from 11pm balance.** That would give up late-slot fairness in the weeks where the slots can still change.
- **Finish the 11pm cycle before playoffs.** Not possible in general: a cycle lasts 5 weeks with 30 teams, which doesn't line up with the regular-season length.

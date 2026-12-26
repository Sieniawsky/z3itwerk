# Default Soft goal weights

What each **Soft goal** weight means, the defaults a **League** should start from, and the evidence for them. Engine: `services/solver/src/solver/solve.py`. Prototype: `services/solver/spikes/weights_season.py` (throwaway, run on 2026-12-26 on a 10-core Mac).

## Recommended defaults

| Soft goal (PRD priority) | Key | Default |
|---|---|---|
| 1. Combined 10pm+11pm balance | `lateBalance` | 5 |
| 2. 7/8/9pm balance | `timeslotBalance` | 5 |
| 3. Rating difference | `ratingDifference` | 5 |
| 4. **Rematches** | `rematches` | **8** |
| 5. Late or early **Timeslot** in consecutive weeks | `consecutiveLateOrEarly` | 5 |
| 6. **Field** balance | `fieldBalance` | 5 |
| 7. Soft **Manual constraints** | `manualConstraints` | 5 |

Migration 0005 starts every League at 5 for all six. Raising `rematches` to 8 is tentative. In the simulations it cut **Rematches**, recent ones most, at no visible cost to rating difference, which matches the PRD goal "Minimize repeat matchups, with recent rematches penalized most". The effect is within the run-to-run noise of three seeds, though, so **Backtests** should confirm it before it becomes permanent.

## What a weight means

Weights run from 0 (the goal is ignored) to 10. The engine multiplies each weight by a fixed unit (`UNIT` in `solve.py`), so the priority order lives in the units, not in the weights:

| Soft goal | Cost of one unit of harm at weight 1 | At weight 5 |
|---|---|---|
| 10pm+11pm balance | 1000 per game of spread between the most and fewest late games, at each planned week | 5000 |
| 7/8/9pm balance | 300 per game of spread at one Timeslot, at each planned week | 1500 |
| Rating difference | 1 per Rating point between opponents | 5 per point |
| Rematches | 200 divided by the weeks since the last meeting | 1000 for last week's opponent, 250 for one from 4 weeks ago |
| Consecutive late or early | 50 per team | 250 |
| Field balance | 20 per game of spread at one Field (Target week only) | 100 |
| Soft Manual constraints | 2000 per constraint not met, at each week it applies to | 10000 |

At equal weights, one game of late spread outweighs 1000 Rating points of total gap. A Rematch with last week's opponent is worth 200 points, and a team's back-to-back late slot is worth 50. The units roughly follow the PRD's priority order. Soft Manual constraints are the exception, chosen on 2026-12-25: their unit is large, so at weight 5 one outweighs two games of late spread and holds unless the Hard rules leave no room. The scheduler lowers the weight when a soft constraint should give way more easily. They are not strictly lexicographic: rating difference is summed over every game of every planned week, so a large enough rating saving can outweigh one game of 7/8/9pm spread or an old Rematch.

## Findings

Each run is a 10-week **Regular season** with 30 Teams, a 150-point **Rating window** (the League default) and a 5s time limit per Week. Starting Ratings are spread evenly over 1300–1700 and shuffled. **Simulated results** come from Elo win probability, and Ratings move by simple Elo (K=32), so the **Rolling horizon** plans with Ratings that turn out to be wrong, as in the rolling-horizon spike. Values are means over the seasons, with the range in brackets. Rematches are counted out of 150 Games.

| Weights | Seasons | Late spread | 7/8/9 spread | Mean gap | Max gap | Rematches | Within 2 weeks | Late/early repeats | Field spread |
|---|---|---|---|---|---|---|---|---|---|
| all 5 (current) | 6 | 0.3 [0–2] | 0.3 [0–2] | 42.5 | 147 | 24.2 [20–28] | 3.5 [0–6] | 12.8 | 8.8 |
| graded 10, 8, 6, 4, 2, 1 | 3 | 0.0 | 1.3 [0–4] | 43.2 | 143 | 23.7 | 4.3 | 11.7 | 8.7 |
| rating difference 8 | 3 | 0.7 [0–2] | 0.7 [0–2] | **37.1** | 147 | **29.0** | 4.7 | 9.3 | 8.3 |
| 7/8/9pm balance 3 | 3 | 0.0 | 0.0 | 41.7 | 143 | 23.0 | 4.0 | 9.3 | 9.7 |
| rematches 8 | 3 | 0.0 | 1.3 [0–4] | 42.8 | 146 | **20.7** [18–23] | **2.0** [0–3] | 11.3 | 8.3 |

- **The top priority holds under every weight set.** Late spread ended at 0 or 2, against a best possible 0 for 10 Weeks. No season dead-ended.
- **Grading the weights by priority adds nothing.** The units already encode the order, so 10, 8, 6, 4, 2, 1 performed like all 5.
- **Rating difference and Rematches trade against each other.** It is the one clear effect in these runs: raising rating difference to 8 cut the mean gap by 5 points and added 5 Rematches a season.
- **Raising Rematches to 8 is a cheap improvement.** It gave 3–4 fewer Rematches a season and fewer recent ones, with the same mean gap.
- **The max gap always reaches the window.** It is about 145–150 under every weight set. The last week of each **11pm cycle** forces some wide matchups. The earlier spike showed the same.
- **Rematches stay common under every weight set,** at about 15% of Games. In a 150-point window each Team has roughly 20 eligible opponents, and the late-slot and rating goals outrank Rematches. Rematches between two planned weeks are not penalized at all (a `shortcut:` in `solve.py`), which likely adds a few.

Caveats: three to six seasons per weight set is too few to separate small effects from noise. The 5s limit is shorter than the 60s default, and runs are multi-threaded, so repeats differ. Backtests against real leagues (PRD, "Backtesting") are the right place to settle the final defaults.

## Reproduce

```sh
cd services/solver
uv run python spikes/weights_season.py 10 150 5 0:3                       # every weight set, seeds 0-2
uv run python spikes/weights_season.py 10 150 5 3:6 "all 5 (current)"     # the extra baseline seeds
```

# Spike: is the Rolling horizon fast enough?

Issue #4. Prototype: `services/solver/spikes/rolling_horizon.py` (throwaway, not the engine). Run on 2026-12-24 on a 10-core Mac, OR-Tools CP-SAT 9.15 (Lambda gives at most 6 vCPU).

## Headline

**Keep the full Rolling horizon (ADR-0004).** It returns a valid **Schedule** within 1s on an idle machine (about 2s when sharing the CPU). On an idle machine with 8 workers, its median Week takes 1–2s, and only 1 of 128 Weeks used the whole 60s default. With a 150-point **Rating window** it finished every simulated season with no dead end and with the best possible late-slot balance. The narrower option is faster still, but it has more dead ends and worse late-slot balance, so it does not replace the horizon. Two caveats:

- With a tight window (100 points) and fast-moving **Ratings**, the full horizon still dead-ends in a third to well over half of seasons, depending on the run. That would surface as an **Infeasibility report** (ADR-0005).
- Picking among several near-best Target weeks by how well they survive simulated Rating drift (`robust` below) cut dead ends at window 100 from 9 to 6 of 15 seasons. That is encouraging but within the run-to-run noise, and it fits within 60s.

## Setup

- 30 synthetic **Teams**, 3 **Fields** × 5 **Timeslots**. Starting Ratings are spread evenly over 1300–1700 and shuffled.
- Each **Week**, the prototype solves the **Target week**, checks the kept week against the **Hard rules** (every Team plays once, every **Slot** filled, Rating window, **11pm balance** at every week), then plays it. **Simulated results** are drawn from Elo win probability, and Ratings move by simple Elo (K=32). The horizon therefore plans with Ratings that turn out to be wrong, as it will in production.
- **11pm balance** is modelled at every prefix of the season: after each Week, every Team's 11pm count is the floor or ceiling of the mean. That gives 5-week **11pm cycles**, a single-week final cycle in 11-week seasons (six Teams get a third 11pm Game) and a three-week final cycle in 13-week seasons.
- **Soft goals** modelled, highest first: balance of combined 10pm+11pm counts (the spread between the most and fewest, at every Week of the horizon), Rating difference, a decaying **Rematch** penalty (200 / weeks since the last meeting), and late or early Timeslots in consecutive weeks. Not modelled: 7/8/9pm balance, Field balance (Fields are assigned after solving), and Rematches between planned future weeks.
- A **dead end** is a Target week with no valid Schedule. Every dead end in the results tables was proven infeasible by the solver, not a timeout.

The ways of solving a Week:

| Mode | What it models |
|---|---|
| `full` | The Target week plus the rest of the current 11pm cycle, then keeps only the Target week |
| `narrow` | Only the Target week, plus a constraint that the Teams still owed an 11pm Game can be perfectly paired within the Rating window |
| `greedy` | Only the Target week (a baseline showing that dead ends are real) |
| `robust` | The full model, then up to 8 near-best Target weeks (different 11pm Teams, at most 10% worse plus one point of late spread). Each faces the same 10 simulated futures: its Games played with Simulated results and Elo updates, plus random drift of about one Game's Elo change per later Week. It keeps the one whose rest of the cycle is most often still schedulable, breaking ties on objective |

With 10pm as a Soft goal there is no "owed a 10pm Game", so the narrow option checks only the 11pm tier.

## Results

5 seeds for each season length (10, 11, 13 Weeks), 60s limit, run with `--ten-soft`. The window 150 and first window 100 tables ran two experiments side by side with 4 workers each, so their full-horizon times are inflated by CPU contention. The last table ran alone with 8 workers. "Wall" is the solver's time per Week. "First" is the time to the first valid Schedule. "Late spread" is the final difference between the most and fewest 10pm+11pm Games, over the seasons that finished. The best possible is 0 for 10 Weeks and 1 for 11 and 13 Weeks.

### Rating window 150

| Mode | Season | Dead ends | Median wall | Weeks at the 60s limit | Worst first | Late spread |
|---|---|---|---|---|---|---|
| full | 10 | **0** / 5 | 10.7s | 22 / 50 | 1.5s | **0** |
| full | 11 | **0** / 5 | 9.8s | 20 / 55 | 2.1s | 1 |
| full | 13 | **0** / 5 | 9.1s | 27 / 65 | 1.7s | 1 |
| narrow | 10 | 1 / 5 (week 10) | 0.1s | 0 | 0.1s | 2 |
| narrow | 11 | 0 / 5 | 0.1s | 0 | 0.1s | 1 |
| narrow | 13 | 0 / 5 | 0.1s | 0 | 0.1s | 1 |

### Rating window 100 (tight: each Team has about 7 Rating neighbours on each side)

| Mode | Season | Dead ends | Median wall | Weeks at the 60s limit | Worst first | Late spread |
|---|---|---|---|---|---|---|
| full | 10 | 2 / 5 (weeks 4, 9) | 13.5s | 16 / 41 | 1.9s | 2 |
| full | 11 | 2 / 5 (weeks 3, 8) | 9.8s | 15 / 42 | 0.8s | 1 |
| full | 13 | 1 / 5 (week 9) | 8.6s | 20 / 60 | 1.2s | 1 |
| narrow | 10 | 0 / 5 | 0.1s | 0 | 0.2s | 2 |
| narrow | 11 | 3 / 5 (weeks 3, 5, 10) | 0.1s | 0 | 0.1s | 1 |
| narrow | 13 | 5 / 5 (weeks 4, 5, 5, 10, 11) | 0.1s | 0 | 0.1s | none finished |

### Rating window 100, full against robust, run alone with 8 workers

| Mode | Season | Dead ends (seed, week) | Median wall | p95 wall | Worst wall | Worst first | Late spread |
|---|---|---|---|---|---|---|---|
| full | 10 | 3 / 5 (1:5, 2:7, 5:5) | 2.2s | 17.2s | 60s (1 timeout) | 0.6s | 0 |
| full | 11 | 2 / 5 (1:10, 2:10) | 0.9s | 8.6s | 53.5s | 0.8s | 1 |
| full | 13 | 4 / 5 (1:9, 2:5, 4:10, 5:10) | 1.4s | 15.1s | 35.4s | 0.5s | 1 |
| robust | 10 | 1 / 5 (5:7) | 7.8s | 21.0s | 24.4s | 0.5s | 0, one season 2 |
| robust | 11 | 2 / 5 (3:3, 5:8) | 7.3s | 17.6s | 23.7s | 0.5s | 1 |
| robust | 13 | 3 / 5 (2:7, 4:8, 5:10) | 7.6s | 15.2s | 24.3s | 0.5s | 1 |

- Seed for seed, robust avoided 5 of the full horizon's dead ends and hit 2 new ones.
- Robust chose a Target week other than the best-objective one in 17 of 108 Weeks with candidates. Candidates differed in survival in 39 of those Weeks.
- The candidate pool is the weak link: the median Week found only 1–2 candidates, mostly early in a cycle when the 10% cap leaves little room. A larger, more varied pool would give the selection more to work with.
- The full horizon's dead-end rate moved from 5/15 (contended run, 4 workers) to 9/15 (this run) on the same seeds. Which near-optimal week the solver lands on decides many seasons, which is why choosing deliberately among candidates can help.

The solver's reported optimality gap stays near 60% for the full horizon. That says little about Schedule quality: the lower bound of a most-minus-fewest balance term is weak. In the contended runs the last improvement came as late as 59s. Run alone, almost every Week was proven optimal well within the limit.

## What causes the dead ends

These findings come from earlier runs of the same prototype, before the late-slot Soft goal was added. In those runs, 10pm soft meant no 10pm term at all. Re-running the commands below now gives different numbers, but the causes still apply to the results above.

- **Rating drift, not the model.** With Ratings frozen (`--k 0`), the full horizon finished all 9 seasons (3 seeds × 3 lengths) with no dead end, even with a hard 10pm tier. The narrow option did the same in the three 10-week seasons tried. Greedy dead-ended in 9 of 9 seasons at window 100, mostly in week 5, because it hands out 11pm Games without regard to who is left.
- **The narrow option fails more under drift** because its pairability check is satisfied by pairings right at the edge of the window, and one week of drift breaks them. The full horizon probably holds up better because it minimises Rating difference over the whole cycle, so its planned pairings are close rather than barely legal.
- **A hard 10pm tier makes dead ends twice as common.** At window 100 with seeds 1–3, the full horizon dead-ended in 6 of 9 seasons with a hard 10pm tier, against 3 of 9 with the late-slot Soft goal (the results above). The PRD only makes 11pm balance hard, and production should keep it that way.
- **A planning margin does not help.** Requiring planned (not kept) pairings to sit 15, 30 or 45 points inside the window did not reduce dead ends. The likely reason is that it removes pairings the last week of a cycle needs.

## Recommendation

1. Use the full Rolling horizon in production, as ADR-0004 says. A valid Schedule comes within 1–2s, so a timeout never means an empty result. It plans late-slot balance over the whole cycle, which the narrow option cannot do: 10-week seasons ended perfectly balanced under the full horizon, and with a spread of 2 under the narrow option.
2. Keep 10pm balance soft (the top Soft goal, combined with 11pm), not hard.
3. Expect occasional dead ends with tight Rating windows. They appear as an Infeasibility report naming 11pm balance and the Rating window (ADR-0005), and the scheduler widens the window for that **Run**. A 150-point window removed them in these simulations.
4. Treat survival-based selection among candidates as a promising add-on for #10, not a requirement. It fits in the 60s default and cut dead ends here, but 15 seasons is too few to be sure. Before adopting it, widen the candidate pool and test on more seeds.
5. With the real engine (#8), measure Schedule quality against time limit on Lambda at the deployed vCPU count. The 60s default may be too short for the full model with all Soft goals.

## Reproduce

```sh
cd services/solver
uv run python spikes/rolling_horizon.py --modes full,narrow --ten-soft --seeds 1,2,3,4,5 --window 150 --workers 4
uv run python spikes/rolling_horizon.py --modes full,narrow --ten-soft --seeds 1,2,3,4,5 --window 100 --workers 4
uv run python spikes/rolling_horizon.py --k 0                   # frozen Ratings
uv run python spikes/rolling_horizon.py --margin 30 --ten-soft  # planning margin
uv run python spikes/rolling_horizon.py                         # hard 10pm tier
uv run python spikes/rolling_horizon.py --modes full,robust --ten-soft --seeds 1,2,3,4,5 --window 100 --workers 8
```

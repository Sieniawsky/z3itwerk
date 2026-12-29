# League Scheduler: Product Requirements

## Purpose

A single-user scheduling assistant for TUC indoor ultimate leagues. TUC (which runs on Zuluru) remains the source of truth. This system imports league data from TUC, generates optimized weekly schedules with Google OR-Tools CP-SAT, scores and explains them, and displays them for manual entry into TUC. It can also backtest the solver against completed leagues.

Vocabulary follows `GLOSSARY.md`. Architectural decisions are recorded in `docs/adr/`.

## Goals

- Generate fair weekly schedules for every league the scheduler administers (e.g. Monday West and Tuesday East running in the same season).
- Balance late timeslots across the season, above all other soft goals.
- Keep opponents within a rating window to prevent blowouts.
- Minimize repeat matchups, with recent rematches penalized most.
- Keep the system simple and auditable: every input and output is retained.
- Validate the solver by backtesting it against completed leagues.
- Re-time playoff weeks, whose matchups are fixed, for fairness.
- Do the routine weekly work unattended: notice when a week's scores are final, generate and score options, and email the scheduler when they are ready.

## Non-goals

- Replacing TUC league management (registrations, standings, payments, users).
- Publishing schedules to TUC automatically. Schedules are displayed in the app and entered manually.
- Multi-user access, roles, or invitations.
- Handling byes or partially filled grids.
- Porting Zuluru's rating calculator.
- Creating or populating playoff brackets. The scheduler does this by hand in Zuluru.

## Users

One scheduler, signing in with a single admin account.

## League configuration

Each league stores:

- TUC league URL
- Team count, field count, timeslot list, and season length in weeks
- Defaults: 30 teams, 3 fields, timeslots 7, 8, 9, 10, and 11pm, season length set per league (TUC seasons vary, e.g. 10 or 13 weeks)
- Blowout margin threshold (default 7 points)
- Default rating window and default constraint weights
- Playoff pins: a list of placement → field and timeslot for the final playoff week (default: 1st place game on field B at 8pm, 9th place game on field B at 9pm)
- Score threshold for a "good" schedule (optional, suggested from the latest backtest)

Every league's last three weeks are **playoff weeks** and count toward its season length. The weeks before them are the **regular season**. Field names come from TUC (e.g. LAM B).

The solver requires team count = 2 × fields × timeslots, so every slot is filled every week. Any other configuration is rejected with a clear error.

Leagues are either **active** (schedulable) or **past** (read-only: schedules, fairness, and scores can be viewed but not generated).

## Workflow

1. **Add a league** by pasting its TUC URL. Past and completed leagues are added the same way.
2. **Sync** on demand. A sync runs in the background with progress shown on the dashboard. Only one sync per league runs at a time. Each sync produces an immutable sync snapshot. Re-sync whenever results or ratings change in TUC.
3. **Review imported data**, including what changed since the previous sync (e.g. "3 scores changed, 2 ratings changed").
4. **Generate** a schedule for the target week. By default the target week is the first week after the last one with games in TUC, and it can be overridden. Generation runs in the background.
5. **Review** the schedule, its score, and diagnostics. Optionally edit it by hand, which creates a new linked schedule that is re-scored and re-checked.
6. **Select** the schedule to use, which records it as the week's **selected schedule**, then **enter** it into TUC manually and re-sync. The app labels the TUC week as matching the selected schedule (or another stored one), or as **diverged**.

Steps 2–5 also run automatically (see **Automatic pipeline**). The scheduler then only reviews, selects and enters.

### Playoff weeks

In a playoff week the matchups come from the brackets that the scheduler creates and populates in Zuluru, and cannot change. Only slots (timeslot and field) can. Once a sync shows every game of a playoff week with both teams assigned, a **playoff run** keeps those matchups and reassigns their slots. Until then the week reports "bracket not populated". The result is a normal schedule, scored and diagnosed, plus the list of **swaps** that turns the current TUC week into it, for entry into Zuluru game by game. If TUC's week keeps the playoff pins and no swap improves the solver's objective (which, unlike the schedule score, sees 11pm balance), it says "no swaps needed". Manual constraints on matchups don't apply, since the matchups are fixed.

## Data imported from TUC

Per league, per sync:

- Teams and their current ratings
- Every game: week, timeslot, field, teams, score (if played), rating points exchanged (if available)
- Games entered but not yet played count as history for matchups, timeslots, and fields, but have no results.

Weekly rating history is reconstructed from starting ratings plus per-game rating points. If TUC does not expose rating points, the system falls back to ratings captured at each sync.

All teams start a season with a TUC rating (around 1500). Starting ratings are used as-is. Early weeks may pair near-randomly while ratings are tightly clustered. This is accepted, and backtests measure the cost.

## Scheduling model

The solver schedules **one week at a time**, using the full league history from TUC (never from stored schedules) and the current ratings.

To avoid painting later weeks into a corner, each solve uses a **rolling horizon**: it plans the target week together with the remaining weeks of the current 11pm cycle, using current ratings, but only the target week is kept. At a minimum, the teams still owed an 11pm game, and likewise a 10pm game, must remain pairable within the rating window. The horizon stops at the end of the regular season, because playoff matchups are not known in advance.

### Hard rules

- Every team plays exactly once per week.
- Every field/timeslot hosts exactly one game.
- **11pm balance** (regular season): within a season, no team's 11pm count may exceed any other team's by more than one. (For example, in an 11-week season every team gets two 11pm games and six teams get a third.) The solver picks which teams receive the extra game using the soft goals below.
- **Rating window** (regular season): opponents' ratings differ by no more than the configured maximum (Elo points, set per run, default remembered per league).
- **Fixed matchups** (playoff weeks): the week's matchups are exactly those in TUC.
- **Playoff pins** (final playoff week): each pinned placement game is in its configured slot.
- All hard manual constraints.

### Soft goals (highest priority first)

1. Balance combined 10pm+11pm counts across teams.
2. Balance 7/8/9pm counts.
3. Minimize rating differences within the window.
4. Minimize repeat opponents within the current season, with a penalty that decays as the previous meeting gets older. Prior seasons are ignored.
5. Avoid late (10/11pm) or early (7pm) slots in consecutive weeks for the same team.
6. Balance field usage (fields are treated as equivalent, low weight).
7. Soft manual constraints. Listed last, but weighted heavily by default so that they hold whenever the hard rules allow; the scheduler lowers their weight to let them give way.

In playoff weeks, **11pm balance** becomes the highest-priority soft goal (ADR-0010). The solver prefers that no team gets another 11pm game before every team has had the same number (the 11pm cycle order) and that the season ends with counts at most one apart. Fixed matchups may make this impossible, and the diagnostics name any team left out of balance. Rating closeness and repeat opponents are fixed by the matchups and have no effect. The remaining soft goals apply as above. Placement games get no slot preference beyond their pins.

### Manual constraints

Each applies to the target week by default, with an option to repeat it for the rest of the season. Each is hard unless marked soft.

- Team unavailable at selected timeslots
- Team required at a timeslot
- Forbidden matchup
- Locked matchup
- Rematch ban within N weeks
- **Back-to-back pair:** two teams play different opponents in consecutive timeslots, on any field. This is hard by default and can be made soft.

### Infeasibility

The solver never relaxes a rule silently. When no valid schedule exists, it reports the smallest conflicting set of rules (e.g. "Team X has no eligible opponent within 150", "11pm balance conflicts with a locked slot"). The scheduler then adjusts and re-runs.

### Determinism and auditability

Each run stores its exact problem, its solver settings (weights, rating window, timeout, seed), the sync snapshot it was built from, and its output. The solver runs with a fixed seed. Auditing relies on these stored records. Re-running the same problem is not guaranteed to give an identical schedule, because the solver is multi-threaded. A single-thread mode can be enabled per run when an exact reproduction is needed.

Each run produces one schedule. Comparison comes from re-running with adjusted settings. All runs are retained and listed side by side.

## Outputs

For each schedule:

- 15 games (field × timeslot × matchup)
- **Schedule score** (0–100): a composite of sub-scores for late-slot balance, overall slot balance, rating closeness, repeat opponents, and field balance. It is computed with fixed reference weights that are independent of the run's solver weights, so schedules stay comparable. Any schedule can be scored, including hand edits and the actual TUC week.
- Objective value and the contribution of each objective term
- Diagnostics: rating-gap statistics, timeslot distribution, repeat-matchup count, expected blowouts
- **Explanation report:** template-generated statements of the major trade-offs (e.g. "Teams A and B are 140 apart, the largest gap this week, because A was owed an 11pm slot"). No AI-generated text.
- Infeasibility report, when the run fails
- For a playoff run: the swaps from the current TUC week, and the change in schedule score

## Automatic pipeline

Each active league is checked on its own schedule, keyed to its game night (e.g. Mondays for Monday West):

1. **Wait for scores.** From the morning after game night, a scheduled sync runs every 3 hours until the week just played is a **finalized week**: every game has a score or a default, and none shows "not entered". Checking then stops until the next game night.
2. **Check for issues.** The pipeline stops and emails the scheduler, instead of generating, if games are still not entered 48 hours after game night (a reminder), a score in an earlier week changed (from the sync diff), or the TUC data doesn't match what is expected (e.g. a missing team or a wrong number of games).
3. **Generate.**
   - **Regular season:** unless the target week already exists in TUC, launch a **run batch**: one run with the league's saved defaults plus variations (a tighter and a wider rating window, different seeds). Score every schedule.
   - **Playoff weeks:** keep syncing every 3 hours until the next playoff week's bracket is populated, then make one playoff run.
4. **Notify.** When the batch or playoff run finishes, email the scheduler with a link to the Review page:
   - run batch: the best schedule score, the spread across the batch, and a flag if the best is below the league's threshold. If every run was infeasible, the infeasibility reports instead.
   - playoff run: the swaps and the score change, or "no swaps needed".

Every failure (sync error, an unexpected Zuluru page, solver crash or timeout) sends one email naming the league and step, and stops that week's pipeline until the scheduler re-runs it from the dashboard. Repeated failures don't send repeated emails.

Marking a **selected schedule** closes the week's pipeline: no further runs or emails for it. The selection can be changed until the next week is finalized.

The score threshold is suggested per league from its latest backtest (the 25th percentile of weekly schedule scores across seeds). Backtests of a past league at the same night and venue supply the suggestion for an active league. The scheduler accepts or edits it. It never changes on its own.

## Backtesting

A backtest replays a completed league to validate the solver:

1. Take the league's teams and week-1 ratings.
2. For each week, the solver generates a schedule using the backtest's own simulated history. Real history is never used, because the generated schedules differ from what was actually played.
3. Results are simulated. The winner is drawn from the Elo win probability, and the score margin is drawn from a margin-vs-rating-gap model fitted to the league's real scores.
4. Ratings are updated with simple Elo: 400-point scale, ties count as half a win, and a K-factor fitted to the league's real week-to-week rating changes (default 32 if it can't be fitted, editable per backtest).
5. Repeat with several fixed seeds (default 5). Report means and spread.

Backtests cover the regular season only. Playoff weeks are skipped, because their matchups come from brackets built by hand.

The backtest report compares the backtest season against the real TUC regular season using the same schedule score, blowout rate, and fairness views. Backtests are stored separately from live schedules and never feed live scheduling.

## UI

All pages are scoped to a selected league. A league switcher lists active and past leagues.

- **Dashboard:** leagues, last sync and its diff, sync progress, target week, Generate, and each league's pipeline status (waiting for scores, issue, waiting for bracket, generating, ready, selected) with a re-run button.
- **Fairness:** per-team counts by timeslot and field, rating history, repeat-matchup indicators, blowouts.
- **Generate:** rating window, constraint weights (sliders seeded from saved defaults, reset button), manual constraints, solver timeout (default 60s, max 10 min).
- **Review:** schedule grid, score with sub-scores, diagnostics, explanation, hand editing, comparison with other runs for the same week, a button to mark the selected schedule, and whether the TUC week matches or has diverged. For a playoff week: the TUC week, the playoff run's schedule, and the list of swaps between them.
- **Backtests:** start a backtest on a completed league, track progress, view the report.

## Architecture

- **Hosting:** AWS, deployed with SST v3. Two stages: `dev` (personal) and `prod`.
- **Web app and API:** react-router with server-side rendering on Lambda behind CloudFront. TypeScript.
- **Scraper:** TypeScript Lambda using plain HTTP with a cookie jar and HTML parsing (e.g. `cheerio`). Playwright is used only if a page proves to need JavaScript.
- **Solver:** Python 3.12 container Lambda running OR-Tools CP-SAT, managed with `uv`.
- **Backtest orchestration:** Step Functions. Seeds run in parallel, weeks within a seed run sequentially, and each step calls the solver Lambda.
- **Database:** Postgres on Aurora Serverless v2 with scale-to-zero (roughly 15s cold start accepted).
- **Contract:** a single JSON Schema defines the scheduling problem and result. TypeScript types and Pydantic models are generated from it. Stored problems record their schema version.
- **Secrets:** TUC credentials and the admin password hash are kept in Secrets Manager. TUC login is plain username/password. If login fails, the scraper reports "login required" rather than retrying.
- **Auth:** a single admin password with a signed session cookie.
- **Long-running work:** syncs, generation, and backtests run asynchronously with a status record that the UI polls.
- **Automatic pipeline:** an EventBridge schedule triggers each league's checks. Notifications are emailed to the scheduler through Amazon SES.

### Repository layout

A `pnpm` workspace:

- `apps/web`: react-router app and API
- `services/scraper`: TUC/Zuluru scraper
- `services/solver`: CP-SAT solver (Python)
- `packages/schema`: JSON Schema and generated types
- SST config at the root

### Development and CI

- Local Postgres in Docker. The solver runs from the CLI. Scraper tests run against saved Zuluru HTML fixtures, so CI never touches TUC.
- GitHub Actions runs tests on each PR. `prod` is deployed manually with `sst deploy`.

## Core data

- League (with its configuration and active/past state)
- Team
- Week
- Game (timeslot, field, teams, score, rating points)
- SyncSnapshot (immutable, with the diff from the previous snapshot)
- RatingSnapshot (from sync, reconstructed, or simulated)
- ManualConstraint
- Run (problem, settings, schema version, source snapshot, status, regular or playoff, run batch it belongs to)
- RunBatch (target week, the runs launched together, best score)
- Schedule (output of a Run or a hand edit, with lineage, score, diagnostics, and swaps for a playoff run)
- SelectedSchedule (one per league and week)
- PipelineState (per league and week: status, last check, issues, notifications sent)
- Backtest (source league, seeds, Elo parameters, simulated weeks, report)

## Open items to verify early

- Which Zuluru pages expose per-game rating points and the full schedule history (first scraper spike).
- Whether the rolling-horizon model solves within the default 60s for 30 teams.
- ~~How Zuluru shows playoff games before a bracket is populated, and where each game's placement label (e.g. "1st", "9th") can be read.~~ Answered in `docs/spikes/zuluru-pages.md` ("Playoff weeks", #21): placeholder text instead of team links, and the label in the schedule row's first cell. Populated brackets were checked against league 863.

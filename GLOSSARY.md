# League Scheduler

A scheduling assistant for TUC indoor ultimate leagues. It imports league data from TUC, proposes fair weekly schedules, and scores them, while TUC remains the source of truth.

## Language

### League structure

**TUC**:
The Toronto Ultimate Club's league system (built on Zuluru), and the source of truth for teams, ratings, and games.
_Avoid_: the portal, the admin site

**League**:
One TUC competition on a fixed night and venue within a season, such as Monday West in Winter 2027.
_Avoid_: division, program

**Active league**:
A **League** that can still be scheduled.

**Past league**:
A completed **League** imported for viewing or **Backtests**. It cannot be scheduled.
_Avoid_: archived league, historic league

**Season length**:
The number of **Weeks** in a **League**.

**Team**:
A team registered in a **League**. A team belongs to exactly one league.

**Week**:
One night of play in a **League**, in which every **Team** plays exactly one **Game**.
_Avoid_: round, matchday

**Target week**:
The **Week** a **Run** is scheduling.

**Finalized week**:
A played **Week** in which every **Game** has a score, a default or a cancellation in **TUC**. A **Week** whose **Games** are all cancelled is still a **Week**: it keeps its number and counts toward the **Season length**.

**Regular season**:
The **Weeks** of a **League** before its **Playoff weeks**, in which the scheduler chooses the **Matchups**.

**Playoff week**:
One of the last three **Weeks** of a **League**. Its **Matchups** come from **TUC's** playoff brackets and cannot be changed, but its **Slots** can.
_Avoid_: postseason, finals week

**Placement game**:
A **Game** in the final **Playoff week** that decides a final position, such as the 1st place game or the 9th place game.

### The grid

**Field**:
One of the playing surfaces at a **League's** venue, named as in **TUC** (e.g. LAM B). Fields are treated as equivalent, except where a **Playoff pin** names one.
_Avoid_: court, pitch

**Timeslot**:
An hourly start time in a **Week** (7, 8, 9, 10, or 11pm by default).
_Avoid_: slot time, game time

**Slot**:
One **Field** at one **Timeslot**, which hosts exactly one **Game**.

**Late timeslot**:
The 10pm or 11pm **Timeslot**.

**Early timeslot**:
The 7pm **Timeslot**.

**11pm cycle**:
The run of **Weeks** in which every **Team** receives one 11pm **Game** before any team receives another.

### Games and ratings

**Game**:
Two **Teams** playing in one **Slot** in one **Week**, with a score once played.
_Avoid_: match, fixture

**Cancelled game**:
A **Game** TUC marked cancelled. It is settled with no result and is not history for later weeks.

**Matchup**:
A pairing of two **Teams**, regardless of when or where they play.

**Rematch**:
A **Matchup** that already occurred earlier in the same season.
_Avoid_: repeat game

**Rating**:
A **Team's** Elo-like strength number, as published by **TUC**.
_Avoid_: ranking, ELO score

**Rating points**:
The **Rating** change a **Team** gains or loses from one **Game**.

**Rating snapshot**:
A **Team's** **Rating** at a point in time, either captured by a **Sync**, rebuilt from **Rating points**, or simulated in a **Backtest**.

**Rating window**:
The largest **Rating** difference allowed between opponents.
_Avoid_: rating band, skill gap limit

**Blowout**:
A **Game** whose score margin meets or exceeds the **League's** blowout threshold.

### Syncing

**Sync**:
Importing a **League's** current data from **TUC**.
_Avoid_: import, refresh, scrape

**Sync snapshot**:
The unchangeable record of everything one **Sync** captured.

**Automatic pipeline**:
The scheduled **Syncs** that watch each **Active league's** latest played **Week** until it is a **Finalized week**, and then, when the next **Week** is a **Playoff week**, until **TUC** has its bracket populated for one **Playoff run**. It stops with one email to the scheduler on an issue or failure until it is re-run.
_Avoid_: monitor, job

**Diverged**:
A **Week** in **TUC** that differs from every **Schedule** generated for it.

### Scheduling

**Run**:
One request to generate a **Schedule** for a **Target week**, with its settings and inputs.
_Avoid_: job, solve, generation

**Schedule**:
A full assignment of **Matchups** to **Slots** for one **Week**, produced by a **Run** or by hand-editing another **Schedule**.
_Avoid_: candidate, proposal, ScheduleCandidate

**Hard rule**:
A requirement every **Schedule** must satisfy, or the **Run** reports infeasibility.
_Avoid_: hard constraint

**Soft goal**:
A preference that the solver trades off against others, weighted by the **Run's** settings.
_Avoid_: soft constraint, objective

**11pm balance**:
The rule that no **Team's** count of 11pm **Games** in a season exceeds another's by more than one. It is a **Hard rule** in the **Regular season** and the highest-priority **Soft goal** in **Playoff weeks**.

**Manual constraint**:
A scheduler-entered rule for a specific **Week**, or for the rest of the season, which is hard unless marked soft.
_Avoid_: override, exception

**Back-to-back pair**:
A **Manual constraint** requiring two **Teams** to play different opponents in consecutive **Timeslots**.
_Avoid_: sequential games, linked teams

**Locked matchup**:
A **Manual constraint** requiring a specific **Matchup** in the **Target week**.

**Forbidden matchup**:
A **Manual constraint** preventing a specific **Matchup** in the **Target week**.

**Rolling horizon**:
Planning the **Target week** together with the rest of the current **11pm cycle**, then keeping only the target week.
_Avoid_: lookahead

**Playoff run**:
A **Run** for a **Playoff week** that keeps **TUC's** **Matchups** and only reassigns their **Slots**.

**Swap**:
An exchange of two **Games'** **Slots**. It is how a **Playoff run's** **Schedule** is shown for entry into **TUC**.

**Playoff pin**:
A **League** rule that fixes a **Placement game** to a specific **Slot**, such as the 1st place game on field B at 8pm.

**Run batch**:
The **Runs** launched together, with varied settings, for one **Target week** once the previous **Week** is a **Finalized week**.

**Selected schedule**:
The **Schedule** the scheduler chose to enter into **TUC** for a **Week**.

**Infeasibility report**:
The smallest set of conflicting rules explaining why a **Run** found no valid **Schedule**.

### Evaluation

**Schedule score**:
A 0–100 rating of a **Schedule's** fairness, calculated with fixed reference weights so that schedules from any source can be compared.
_Avoid_: grade, quality

**Objective value**:
The solver's own weighted total for a **Schedule**, which depends on that **Run's** settings.

**Diagnostics**:
The statistics and **Explanation report** attached to a **Schedule**.

**Explanation report**:
Plain-language statements of the main trade-offs in a **Schedule**.

### Backtesting

**Backtest**:
A replay of a **Past league's** **Regular season** in which the solver schedules every **Week** from that league's own simulated history. **Playoff weeks** are skipped.
_Avoid_: simulation, dry run

**Simulated result**:
A **Game** outcome and margin drawn at random from the two **Teams'** **Ratings** during a **Backtest**.
_Avoid_: fake result

**Seed**:
One independent, reproducible sequence of **Simulated results** within a **Backtest**.

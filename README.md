# z3itwerk

A scheduling assistant for [TUC](https://www.tuc.org/) indoor ultimate leagues.

z3itwerk syncs league data (teams, ratings, game history, timeslots, and fields) from TUC, generates fair weekly schedules with [Google OR-Tools CP-SAT](https://developers.google.com/optimization/cp/cp_solver), scores and explains each schedule, and displays it for manual entry into TUC. It can also backtest the solver against completed leagues to check that it beats what was actually played.

TUC remains the source of truth. z3itwerk never writes to it.

## Status

Early development. The walking skeleton signs in, stores migrations in Postgres, and asks the scheduling engine for a 15-game schedule. Work is tracked in [GitHub Issues](https://github.com/Sieniawsky/z3itwerk/issues), starting from the [League Scheduler spec](https://github.com/Sieniawsky/z3itwerk/issues/1).

## Run locally

```bash
pnpm db
pnpm --silent --filter @z3itwerk/web hash-password "your-password"
```

Put the printed hash in `ADMIN_PASSWORD_HASH` and any long random string in `SESSION_SECRET` (see `.env.example`), with `ENGINE=subprocess` and `DATABASE_URL` pointing at the Docker database. Then:

```bash
pnpm --filter @z3itwerk/web dev
```

`pnpm dev` runs `sst dev` against that local database. `sst deploy --stage dev` brings up the app, Aurora, and the engine. Before the deployed app can sign in, store the password hash and a session secret:

```bash
aws secretsmanager put-secret-value \
  --secret-id z3itwerk/dev/admin-password-hash \
  --secret-string "$(pnpm --silent --filter @z3itwerk/web hash-password 'your-password')"
aws secretsmanager put-secret-value \
  --secret-id z3itwerk/dev/session-secret \
  --secret-string "$(openssl rand -base64 32)"
```

## What it does

- **Sync** one or more leagues (e.g. Monday West and Tuesday East) from TUC on demand. Each sync is kept as an unchangeable snapshot.
- **Generate** a schedule for the target week. Every team plays once across 3 fields × 5 timeslots (7–11pm).
  - **Hard rules:** 11pm games stay balanced across teams, and opponents stay within a rating window to prevent blowouts.
  - **Soft goals:**
    - spread late games evenly
    - keep matchups close in rating
    - avoid recent rematches
    - avoid late or early games in back-to-back weeks
    - balance fields
- **Manual constraints** for one-off situations: unavailable teams, locked or forbidden matchups, and teams that need back-to-back games.
- **Explain** every result: a 0–100 schedule score, diagnostics, and a plain-language explanation of the trade-offs, or a report of which rules conflict when no valid schedule exists.
- **Backtest** the solver on completed leagues using simulated Elo results.

## Architecture

All on AWS, deployed with [SST](https://sst.dev/):

| Part | Technology |
| --- | --- |
| Web app and API | react-router (with server-side rendering) on Lambda behind CloudFront, TypeScript |
| Scraper | TypeScript Lambda, plain HTTP and HTML parsing of TUC's Zuluru pages |
| Scheduling engine | Python 3.12 Lambda running OR-Tools CP-SAT, managed with `uv` |
| Backtests | AWS Step Functions |
| Database | Postgres on Aurora Serverless v2 |
| Contract | A shared JSON Schema that generates the TypeScript types and Python (Pydantic) models |

Planned repository layout (a `pnpm` workspace):

```text
apps/web/          react-router app and API
services/scraper/  TUC (Zuluru) scraper
services/solver/   CP-SAT scheduling engine (Python)
packages/schema/   JSON Schema and generated types
```

## Documentation

- [Product requirements](docs/PRD.md)
- [Glossary](GLOSSARY.md): the project's vocabulary (League, Sync, Run, Schedule, Rating window, and so on)
- [Architecture decision records](docs/adr/)
- [Agent conventions](AGENTS.md)

## License

See [LICENSE](LICENSE).

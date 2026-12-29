# Host everything on serverless AWS, deployed with SST

The original PRD mentioned a "local database". We chose to host the whole system on AWS instead: a react-router app on Lambda behind CloudFront, two TypeScript worker Lambdas (SyncWorker and RunWorker), a Python solver Lambda, Step Functions for backtests, and Postgres on Aurora Serverless v2 with scale-to-zero, all defined in SST v3. "Local database" now just means our own cache of TUC data. The tool is used by one person, roughly weekly, from any device. Scale-to-zero keeps cost near zero, and we accept a cold start of about 15s on the first request.

## Worker Lambdas

Long-running work runs in worker Lambdas that the web app invokes asynchronously, each with a status record the UI polls. All are defined in `apps/web` and share its persistence code:

- **SyncWorker** (`apps/web/app/sync-worker.ts`) runs `@z3itwerk/scraper` as a library and writes the **Sync snapshot** through `sync.server.ts`.
- **RunWorker** (`apps/web/app/run-worker.ts`) calls the Engine Lambda and writes the **Run**'s result through `runs.server.ts`.
- **PipelineWorker** (`apps/web/app/pipeline-worker.ts`) runs the **Automatic pipeline**'s checks every 3 hours from an EventBridge schedule, and when the web app re-runs a stopped pipeline. It Syncs through `sync.server.ts`, records each Week's state through `pipeline.server.ts`, and emails the scheduler through SES. The web app invokes it by a fixed function name rather than a link, because the worker links back to the web app's URL.

We first planned a separate scraper Lambda in `services/scraper`. We kept the workers in the web app instead so that every database write stays in one place: the scraper stays a pure library (TUC pages in, a parsed league out) with no database access of its own, and the engine stays stateless behind the JSON Schema contract (ADR-0009). A future worker, such as backtest steps, should take the same shape.

## Considered Options

- **Run everything locally, with the solver packaged so it could become a Lambda later.** Simpler, but limits scheduling to one machine and makes the Lambda pointless.
- **DynamoDB.** Rejected because the data (games, snapshots, schedule lineage, fairness aggregates) is relational and heavy on queries.
- **A scraper Lambda in `services/scraper` with its own database writes.** Rejected: it would duplicate the snapshot persistence and diffing that the web app already owns, and give a second service database credentials.

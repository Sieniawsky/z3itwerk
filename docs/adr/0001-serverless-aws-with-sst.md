# Host everything on serverless AWS, deployed with SST

The original PRD mentioned a "local database". We chose to host the whole system on AWS instead: a react-router app on Lambda behind CloudFront, a TypeScript scraper Lambda, a Python solver Lambda, Step Functions for backtests, and Postgres on Aurora Serverless v2 with scale-to-zero, all defined in SST v3. "Local database" now just means our own cache of TUC data. The tool is used by one person, roughly weekly, from any device. Scale-to-zero keeps cost near zero, and we accept a cold start of about 15s on the first request.

## Considered Options

- **Run everything locally, with the solver packaged so it could become a Lambda later.** Simpler, but limits scheduling to one machine and makes the Lambda pointless.
- **DynamoDB.** Rejected because the data (games, snapshots, schedule lineage, fairness aggregates) is relational and heavy on queries.

/// <reference path="./.sst/platform/config.d.ts" />

export default $config({
  app(input) {
    return {
      name: "z3itwerk",
      removal: input?.stage === "prod" ? "retain" : "remove",
      home: "aws",
    };
  },
  async run() {
    const vpc = new sst.aws.Vpc("Vpc", { nat: "ec2" });

    const database = new sst.aws.Aurora("Database", {
      engine: "postgres",
      vpc,
      database: "z3itwerk",
      // Lets IAM users run SQL over HTTPS (aws rds-data) to inspect non-prod data.
      dataApi: $app.stage !== "prod",
      scaling: {
        min: "0 ACU",
        max: "1 ACU",
        pauseAfter: "5 minutes",
      },
      dev: {
        username: "postgres",
        password: "password",
        database: "z3itwerk",
        host: "localhost",
        port: 5432,
      },
    });

    const engine = new sst.aws.Function("Engine", {
      runtime: "python3.12",
      handler: "services/solver/src/solver/handler.handler",
      python: { container: true },
      // Up to 10 minutes of solving, then up to 1 minute shrinking an infeasibility report.
      timeout: "12 minutes",
      // CPU scales with memory. At 1024 MB a week-1 Rolling horizon found no schedule within 10s (#10).
      memory: "3008 MB", // this account's Lambda maximum
    });

    const adminPasswordHash = new aws.secretsmanager.Secret("AdminPasswordHash", {
      name: `${$app.name}/${$app.stage}/admin-password-hash`,
      recoveryWindowInDays: $app.stage === "prod" ? 30 : 0,
    });
    const sessionSecret = new aws.secretsmanager.Secret("SessionSecret", {
      name: `${$app.name}/${$app.stage}/session-secret`,
      recoveryWindowInDays: $app.stage === "prod" ? 30 : 0,
    });

    // JSON: {"username": "…", "password": "…"}. Set its value by hand, outside SST.
    const tucCredentials = new aws.secretsmanager.Secret("TucCredentials", {
      name: `${$app.name}/${$app.stage}/tuc-credentials`,
      recoveryWindowInDays: $app.stage === "prod" ? 30 : 0,
    });

    const syncWorker = new sst.aws.Function("SyncWorker", {
      handler: "apps/web/app/sync-worker.handler",
      runtime: "nodejs24.x",
      vpc,
      link: [database],
      timeout: "5 minutes",
      // A retry would log in to TUC again, and Drupal rate-limits failed logins.
      retries: 0,
      permissions: [{ actions: ["secretsmanager:GetSecretValue"], resources: [tucCredentials.arn] }],
      environment: { TUC_CREDENTIALS_SECRET_ID: tucCredentials.name },
    });

    // A fixed name, so the web app can invoke it for a re-run, and the run worker when a batch's Run finishes, while it
    // links back to the web app's URL.
    const pipelineWorkerName = `${$app.name}-${$app.stage}-PipelineWorker`;
    const invokePipelineWorker = {
      actions: ["lambda:InvokeFunction"],
      resources: [`arn:aws:lambda:*:*:function:${pipelineWorkerName}`],
    };

    const runWorker = new sst.aws.Function("RunWorker", {
      handler: "apps/web/app/run-worker.handler",
      runtime: "nodejs24.x",
      vpc,
      link: [database, engine],
      // Longer than the Engine's; runs still running after 15 minutes are marked failed.
      timeout: "13 minutes",
      retries: 0,
      permissions: [invokePipelineWorker],
      environment: { PIPELINE_WORKER_NAME: pipelineWorkerName, ...($dev ? { ENGINE: "subprocess" } : {}) },
    });

    const backtestWorker = new sst.aws.Function("BacktestWorker", {
      handler: "apps/web/app/backtest-worker.handler",
      runtime: "nodejs24.x",
      vpc,
      link: [database, engine],
      // One Week: a solve of up to 10 minutes, then simulateWeek.
      timeout: "13 minutes",
      retries: 0,
      environment: $dev ? { ENGINE: "subprocess" } : {},
    });

    // A Backtest's Seeds run in parallel; within a seed its Weeks run one at a time, in order, each solving, simulating
    // and recording the seed's next Week. Maps rather than a loop, which SST's state builder cannot express.
    const start = sst.aws.StepFunctions.pass({
      name: "Start",
      assign: { backtestId: "{% $states.input.backtestId %}", weeks: "{% $states.input.weeks %}" },
    });
    const seed = sst.aws.StepFunctions.pass({ name: "Seed", assign: { seed: "{% $states.input %}" } });
    const weeks = sst.aws.StepFunctions.map({
      name: "Weeks",
      items: "{% [1..$weeks] %}",
      maxConcurrency: 1,
      processor: sst.aws.StepFunctions.lambdaInvoke({
        name: "Week",
        function: backtestWorker,
        payload: { backtestId: "{% $backtestId %}", seed: "{% $seed %}" },
        // The worker records each week itself; dropping Lambda's response keeps many seeds' outputs under the state size limit.
        output: {},
      }),
    });
    // A step that dies (a timeout, say) cannot record its own failure. Caught within the seed, so the others go on.
    weeks.catch(
      sst.aws.StepFunctions.lambdaInvoke({
        name: "RecordFailure",
        function: backtestWorker,
        payload: { backtestId: "{% $backtestId %}", seed: "{% $seed %}", error: "{% $states.input.Cause %}" },
        output: {},
      }),
    );
    const seeds = sst.aws.StepFunctions.map({
      name: "Seeds",
      items: "{% $states.input.seeds %}",
      processor: seed.next(weeks),
    });
    const backtest = new sst.aws.StepFunctions("Backtest", {
      definition: start.next(seeds).next(sst.aws.StepFunctions.succeed({ name: "Done" })),
    });

    // The Automatic pipeline's emails. Set both per stage, e.g. `sst secret set AlertSender scheduler@example.com --stage
    // prod`. SES sends a verification email to an address sender; while the account is in the SES sandbox the
    // recipient must be verified too.
    const alertSender = new sst.Secret("AlertSender");
    const alertRecipient = new sst.Secret("AlertRecipient");
    const alerts = new sst.aws.Email("Alerts", { sender: alertSender.value });

    const web = new sst.aws.React("Web", {
      path: "apps/web",
      // SST defaults to Node 20, which Lambda no longer supports; 24 matches .nvmrc and CI.
      server: { runtime: "nodejs24.x" },
      vpc,
      link: [database, syncWorker, runWorker, engine],
      permissions: [
        {
          actions: ["secretsmanager:GetSecretValue"],
          resources: [adminPasswordHash.arn, sessionSecret.arn],
        },
        { actions: ["states:StartExecution"], resources: [backtest.arn] },
        invokePipelineWorker,
      ],
      environment: {
        PIPELINE_WORKER_NAME: pipelineWorkerName,
        BACKTEST_STATE_MACHINE_ARN: backtest.arn,
        ADMIN_PASSWORD_SECRET_ID: adminPasswordHash.name,
        SESSION_SECRET_ID: sessionSecret.name,
        ...($dev ? { ENGINE: "subprocess" } : {}),
      },
    });

    const pipelineWorker = new sst.aws.Function("PipelineWorker", {
      name: pipelineWorkerName,
      handler: "apps/web/app/pipeline-worker.handler",
      runtime: "nodejs24.x",
      vpc,
      link: [database, alerts, alertRecipient, runWorker],
      // A Sync of up to 5 minutes for each Active league, one after another, each launching at most one Run batch.
      timeout: "15 minutes",
      // A retry would log in to TUC again, and Drupal rate-limits failed logins.
      retries: 0,
      permissions: [{ actions: ["secretsmanager:GetSecretValue"], resources: [tucCredentials.arn] }],
      environment: { TUC_CREDENTIALS_SECRET_ID: tucCredentials.name, APP_URL: web.url },
    });
    // Each league's checks are keyed to its game night by the worker itself: it syncs only leagues whose Week just
    // played is over and not yet finalized or stopped.
    new sst.aws.Cron("PipelineSchedule", { schedule: "rate(3 hours)", function: pipelineWorker.arn });

    // Printed after each deploy and written to .sst/outputs.json.
    return { url: web.url };
  },
});

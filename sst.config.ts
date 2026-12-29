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

    const runWorker = new sst.aws.Function("RunWorker", {
      handler: "apps/web/app/run-worker.handler",
      runtime: "nodejs24.x",
      vpc,
      link: [database, engine],
      // Longer than the Engine's; runs still running after 15 minutes are marked failed.
      timeout: "13 minutes",
      retries: 0,
      environment: $dev ? { ENGINE: "subprocess" } : {},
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

    // A Backtest's Weeks run one at a time, in order: each solves, simulates and records the backtest's next Week.
    // A Map rather than a loop, which SST's state builder cannot express.
    const start = sst.aws.StepFunctions.pass({
      name: "Start",
      assign: { backtestId: "{% $states.input.backtestId %}" },
    });
    const weeks = sst.aws.StepFunctions.map({
      name: "Weeks",
      items: "{% [1..$states.input.weeks] %}",
      maxConcurrency: 1,
      processor: sst.aws.StepFunctions.lambdaInvoke({
        name: "Week",
        function: backtestWorker,
        payload: { backtestId: "{% $backtestId %}" },
      }),
    });
    // A step that dies (a timeout, say) cannot record its own failure.
    const recordFailure = sst.aws.StepFunctions.lambdaInvoke({
      name: "RecordFailure",
      function: backtestWorker,
      payload: { backtestId: "{% $backtestId %}", error: "{% $states.input.Cause %}" },
    });
    weeks.catch(recordFailure.next(sst.aws.StepFunctions.fail({ name: "Failed" })));
    const backtest = new sst.aws.StepFunctions("Backtest", {
      definition: start.next(weeks).next(sst.aws.StepFunctions.succeed({ name: "Done" })),
    });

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
      ],
      environment: {
        BACKTEST_STATE_MACHINE_ARN: backtest.arn,
        ADMIN_PASSWORD_SECRET_ID: adminPasswordHash.name,
        SESSION_SECRET_ID: sessionSecret.name,
        ...($dev ? { ENGINE: "subprocess" } : {}),
      },
    });

    // Printed after each deploy and written to .sst/outputs.json.
    return { url: web.url };
  },
});

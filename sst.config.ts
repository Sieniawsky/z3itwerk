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
      timeout: "30 seconds",
    });

    const adminPasswordHash = new aws.secretsmanager.Secret("AdminPasswordHash", {
      name: `${$app.name}/${$app.stage}/admin-password-hash`,
      recoveryWindowInDays: $app.stage === "prod" ? 30 : 0,
    });
    const sessionSecret = new aws.secretsmanager.Secret("SessionSecret", {
      name: `${$app.name}/${$app.stage}/session-secret`,
      recoveryWindowInDays: $app.stage === "prod" ? 30 : 0,
    });

    new sst.aws.React("Web", {
      path: "apps/web",
      vpc,
      link: [database, engine],
      permissions: [
        {
          actions: ["secretsmanager:GetSecretValue"],
          resources: [adminPasswordHash.arn, sessionSecret.arn],
        },
      ],
      environment: {
        ADMIN_PASSWORD_SECRET_ID: adminPasswordHash.name,
        SESSION_SECRET_ID: sessionSecret.name,
        ...($dev ? { ENGINE: "subprocess" } : {}),
      },
    });
  },
});

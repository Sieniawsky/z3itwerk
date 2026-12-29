import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  parseScoreRequest,
  parseScoreResult,
  parseSimulateRequest,
  parseSimulateResult,
  parseSolveProblem,
  parseSolveResult,
  type ScoreRequest,
  type ScoreResult,
  type SimulateRequest,
  type SimulateResult,
  type SolveProblem,
  type SolveResult,
} from "@z3itwerk/schema";
import { postgresUrl } from "./pool.server";

export type AppDeps = {
  /** Starts a running Sync in the background; it must not wait for the Sync to finish. */
  startSync: (syncId: string) => Promise<void>;
  /** Starts a running Run in the background; it must not wait for the Run to finish. */
  startRun: (runId: string) => Promise<void>;
  /**
   * Starts a running Backtest's Step Functions workflow: its Seeds in parallel, each over its weeks in order. It must
   * not wait for the Backtest to finish.
   */
  startBacktest: (backtestId: string, seeds: number[], weeks: number) => Promise<void>;
  /** Starts the Automatic pipeline's check of one league in the background, as when its schedule fires. */
  startCheck: (leagueId: string) => Promise<void>;
  /** Scores a Schedule with the engine and lists the Hard rules it breaks. */
  score: (request: ScoreRequest) => Promise<ScoreResult>;
  databaseUrl: string;
  passwordHash: string;
  sessionSecret: string;
};

export async function productionDeps(): Promise<AppDeps> {
  return {
    databaseUrl: process.env.DATABASE_URL ?? (await databaseUrlFromLink()),
    passwordHash:
      process.env.ADMIN_PASSWORD_HASH ?? (await readSecret(process.env.ADMIN_PASSWORD_SECRET_ID)),
    sessionSecret: process.env.SESSION_SECRET ?? (await readSecret(process.env.SESSION_SECRET_ID)),
    startSync: async (syncId) => invokeInBackground((await sstLinks()).SyncWorker.name, { syncId }),
    startRun: async (runId) => invokeInBackground((await sstLinks()).RunWorker.name, { runId }),
    startBacktest: async (backtestId, seeds, weeks) => {
      const { SFNClient, StartExecutionCommand } = await import("@aws-sdk/client-sfn");
      await new SFNClient({}).send(
        new StartExecutionCommand({
          stateMachineArn: process.env.BACKTEST_STATE_MACHINE_ARN,
          input: JSON.stringify({ backtestId, seeds, weeks }),
        }),
      );
    },
    startCheck: async (leagueId) => {
      if (!process.env.PIPELINE_WORKER_NAME) throw new Error("PIPELINE_WORKER_NAME is not configured");
      await invokeInBackground(process.env.PIPELINE_WORKER_NAME, { leagueId });
    },
    score: async (request) => parseScoreResult(await callEngine(parseScoreRequest(request))),
  };
}

/** The engine the run worker calls: the Engine Lambda, or the solver CLI under `sst dev`. */
export function engine(): (problem: SolveProblem) => Promise<SolveResult> {
  return async (problem) => parseSolveResult(await callEngine(parseSolveProblem(problem)));
}

/** The engine's simulateWeek, which the backtest worker calls. */
export function simulator(): (request: SimulateRequest) => Promise<SimulateResult> {
  return async (request) => parseSimulateResult(await callEngine(parseSimulateRequest(request)));
}

function callEngine(payload: SolveProblem | ScoreRequest | SimulateRequest): Promise<unknown> {
  return process.env.ENGINE === "subprocess" ? callViaSubprocess(payload) : callViaLambda(payload);
}

export async function invokeInBackground(functionName: string, payload: object): Promise<void> {
  const { InvokeCommand, LambdaClient } = await import("@aws-sdk/client-lambda");
  // "Event" queues the invocation and returns at once; the worker updates its status record.
  await new LambdaClient({}).send(
    new InvokeCommand({
      FunctionName: functionName,
      InvocationType: "Event",
      Payload: Buffer.from(JSON.stringify(payload)),
    }),
  );
}

async function databaseUrlFromLink(): Promise<string> {
  return postgresUrl((await sstLinks()).Database);
}

type SstLinks = {
  Database: {
    host: string;
    port: number;
    username: string;
    password: string;
    database: string;
  };
  Engine: { name: string };
  SyncWorker: { name: string };
  RunWorker: { name: string };
};

export async function sstLinks(
  load: () => Promise<{ Resource: SstLinks }> = async () => {
    const { Resource } = await import("sst/resource");
    return { Resource: Resource as unknown as SstLinks };
  },
): Promise<SstLinks> {
  const { Resource } = await load();
  // Getters, so each function reads only the links it uses: SST throws for a resource it isn't linked to.
  return {
    get Database() {
      const { host, port, username, password, database } = Resource.Database;
      return { host, port, username, password, database };
    },
    get Engine() {
      return { name: Resource.Engine.name };
    },
    get SyncWorker() {
      return { name: Resource.SyncWorker.name };
    },
    get RunWorker() {
      return { name: Resource.RunWorker.name };
    },
  };
}

export async function readSecret(id: string | undefined): Promise<string> {
  if (!id) throw new Error("Secret id is not configured");
  const { GetSecretValueCommand, SecretsManagerClient } = await import(
    "@aws-sdk/client-secrets-manager"
  );
  const response = await new SecretsManagerClient({}).send(
    new GetSecretValueCommand({ SecretId: id }),
  );
  if (!response.SecretString) throw new Error(`Secret ${id} has no value`);
  return response.SecretString;
}

async function callViaLambda(payload: object): Promise<unknown> {
  const { InvokeCommand, LambdaClient } = await import("@aws-sdk/client-lambda");
  const engine = (await sstLinks()).Engine;
  const response = await new LambdaClient({}).send(
    new InvokeCommand({
      FunctionName: engine.name,
      Payload: Buffer.from(JSON.stringify(payload)),
    }),
  );
  const output = Buffer.from(response.Payload ?? []).toString();
  if (response.FunctionError) throw new Error(output || response.FunctionError);
  return JSON.parse(output);
}

function callViaSubprocess(payload: object): Promise<unknown> {
  const solverDir = fileURLToPath(new URL("../../../services/solver", import.meta.url));
  return new Promise((resolve, reject) => {
    const child = spawn("uv", ["run", "--directory", solverDir, "python", "-m", "solver.local"], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(stderr || `Engine exited ${code}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

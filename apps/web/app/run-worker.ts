import { engine, invokeInBackground } from "./deps.server";
import { batchOf } from "./pipeline.server";
import { postgresUrl } from "./pool.server";
import { executeRun } from "./runs.server";
import type { Linked } from "./sync-worker";

/**
 * Lambda entry point: the web app or the Automatic pipeline invokes it asynchronously with a Run that createRun
 * recorded. A Run of a Run batch then asks the pipeline worker to email the batch, if it is the last to finish.
 */
export async function handler(event: { runId: string }): Promise<void> {
  const { Resource } = await import("sst/resource");
  const databaseUrl = postgresUrl((Resource as unknown as Linked).Database);
  await executeRun(databaseUrl, event.runId, engine());
  const batchId = await batchOf(databaseUrl, event.runId);
  if (!batchId) return;
  if (!process.env.PIPELINE_WORKER_NAME) throw new Error("PIPELINE_WORKER_NAME is not configured");
  await invokeInBackground(process.env.PIPELINE_WORKER_NAME, { batchId });
}

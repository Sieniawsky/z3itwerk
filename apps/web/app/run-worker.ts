import { engine } from "./deps.server";
import { postgresUrl } from "./pool.server";
import { executeRun } from "./runs.server";

type Linked = {
  Database: { host: string; port: number; username: string; password: string; database: string };
};

/** Lambda entry point: the web app invokes it asynchronously with a Run that createRun recorded. */
export async function handler(event: { runId: string }): Promise<void> {
  const { Resource } = await import("sst/resource");
  await executeRun(postgresUrl((Resource as unknown as Linked).Database), event.runId, engine());
}

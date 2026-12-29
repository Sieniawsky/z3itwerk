import { executeBacktestWeek, failBacktest } from "./backtests.server";
import { engine, simulator } from "./deps.server";
import { postgresUrl } from "./pool.server";
import type { Linked } from "./sync-worker";

/**
 * Lambda entry point for the Backtest workflow: runs the backtest's next Week, or marks it failed when the workflow
 * caught an error the step could not record itself, such as a timeout. Once a backtest has failed, later steps do nothing.
 */
export async function handler(event: { backtestId: string; error?: string }): Promise<void> {
  const { Resource } = await import("sst/resource");
  const databaseUrl = postgresUrl((Resource as unknown as Linked).Database);
  if (event.error !== undefined) {
    await failBacktest(databaseUrl, event.backtestId, event.error || "The backtest stopped without finishing.");
    return;
  }
  await executeBacktestWeek(databaseUrl, event.backtestId, { solve: engine(), simulate: simulator() });
}

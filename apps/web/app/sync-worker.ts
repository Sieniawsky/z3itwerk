import { type TucCredentials, sync } from "@z3itwerk/scraper";
import { readSecret } from "./deps.server";
import { postgresUrl } from "./pool.server";
import { runSync } from "./sync.server";

export type Linked = {
  Database: { host: string; port: number; username: string; password: string; database: string };
};

/** Lambda entry point: the web app invokes it asynchronously with a Sync that beginSync recorded. */
export async function handler(event: { syncId: string }): Promise<void> {
  const { Resource } = await import("sst/resource");
  const databaseUrl = postgresUrl((Resource as unknown as Linked).Database);
  // Read inside the Sync, so a missing or malformed secret marks it failed.
  await runSync(databaseUrl, event.syncId, async (leagueUrl) =>
    sync(leagueUrl, parseCredentials(await readSecret(process.env.TUC_CREDENTIALS_SECRET_ID))),
  );
}

// Never put the secret's value in an error message: errors end up in logs and on the dashboard.
export function parseCredentials(secret: string): TucCredentials {
  const malformed = new Error('The TUC credentials secret must be JSON: {"username": "…", "password": "…"}.');
  let value: unknown;
  try {
    value = JSON.parse(secret);
  } catch {
    throw malformed;
  }
  const { username, password } = (value ?? {}) as Record<string, unknown>;
  if (typeof username !== "string" || !username || typeof password !== "string" || !password) throw malformed;
  return { username, password };
}

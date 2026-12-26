import { prepareDatabase } from "../db.server";
import type { AppDeps } from "../deps.server";
import { productionDeps } from "../deps.server";

/**
 * Resumes a paused Aurora and returns nothing, so the login page can wake it before anyone signs in.
 * shortcut: unauthenticated, so anyone who knows the URL can keep the database awake; add a rate limit if that costs.
 */
export async function loader(_args: { request: Request }, deps?: AppDeps) {
  const resolved = deps ?? (await productionDeps());
  await prepareDatabase(resolved.databaseUrl);
  return new Response(null, { status: 204 });
}

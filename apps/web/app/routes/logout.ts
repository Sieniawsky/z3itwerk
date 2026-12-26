import { redirect } from "react-router";
import type { AppDeps } from "../deps.server";
import { productionDeps } from "../deps.server";
import { destroyAuthenticated } from "../session.server";

/** Ends the session. POST only, so a prefetched or crawled link cannot sign anyone out. */
export async function action(args: { request: Request }, deps?: AppDeps) {
  const resolved = deps ?? (await productionDeps());
  return redirect("/login", { headers: { "Set-Cookie": await destroyAuthenticated(args.request, resolved.sessionSecret) } });
}

export const loader = () => redirect("/");

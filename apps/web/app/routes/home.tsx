import { redirect } from "react-router";
import type { AppDeps } from "../deps.server";
import { productionDeps } from "../deps.server";
import { readAuthenticated } from "../session.server";

export async function loader(args: { request: Request }, deps?: AppDeps) {
  const resolved = deps ?? (await productionDeps());
  return redirect((await readAuthenticated(args.request, resolved.sessionSecret)) ? "/leagues" : "/login");
}

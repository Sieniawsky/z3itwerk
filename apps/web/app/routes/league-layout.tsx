import { Outlet, redirect, useLoaderData, useParams } from "react-router";
import { prepareDatabase } from "../db.server";
import type { AppDeps } from "../deps.server";
import { productionDeps } from "../deps.server";
import { LeagueSwitcher } from "../league-switcher";
import { listLeagues } from "../leagues.server";
import { readAuthenticated } from "../session.server";

export async function loader(args: { request: Request }, deps?: AppDeps) {
  const resolved = deps ?? (await productionDeps());
  if (!(await readAuthenticated(args.request, resolved.sessionSecret))) return redirect("/login");
  await prepareDatabase(resolved.databaseUrl);
  return { leagues: await listLeagues(resolved.databaseUrl) };
}

export default function LeagueLayout() {
  const { leagues } = useLoaderData<typeof loader>();
  return (
    <>
      <LeagueSwitcher leagues={leagues} currentId={useParams().leagueId} />
      <Outlet />
    </>
  );
}

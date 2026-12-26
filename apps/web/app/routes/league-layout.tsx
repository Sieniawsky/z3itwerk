import { Outlet, redirect, useLoaderData, useParams } from "react-router";
import { prepareDatabase } from "../db.server";
import type { AppDeps } from "../deps.server";
import { productionDeps } from "../deps.server";
import { listLeagues } from "../leagues.server";
import { usePollWhile } from "../poll";
import { listRuns } from "../runs.server";
import { readAuthenticated } from "../session.server";
import { Shell } from "../shell";
import { latestSync } from "../sync.server";

export async function loader(args: { request: Request; params?: { leagueId?: string } }, deps?: AppDeps) {
  const resolved = deps ?? (await productionDeps());
  if (!(await readAuthenticated(args.request, resolved.sessionSecret))) return redirect("/login");
  await prepareDatabase(resolved.databaseUrl);
  const leagues = await listLeagues(resolved.databaseUrl);
  // The header's live badges; an unknown league is left for the page to report.
  const id = leagues.some((league) => league.id === args.params?.leagueId) ? args.params!.leagueId! : null;
  return {
    leagues,
    syncing: id ? (await latestSync(resolved.databaseUrl, id))?.status === "running" : false,
    solving: id ? (await listRuns(resolved.databaseUrl, id)).some((run) => run.status === "running") : false,
  };
}

export default function LeagueLayout() {
  const { leagues, syncing, solving } = useLoaderData<typeof loader>();
  const leagueId = useParams().leagueId;
  usePollWhile(syncing || solving);
  return (
    <Shell leagues={leagues} current={leagues.find((league) => league.id === leagueId)} syncing={syncing} solving={solving}>
      <Outlet />
    </Shell>
  );
}

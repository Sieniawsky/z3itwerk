import { Link, data, redirect, useLoaderData } from "react-router";
import { prepareDatabase } from "../db.server";
import type { AppDeps } from "../deps.server";
import { productionDeps } from "../deps.server";
import { fairness } from "../fairness.server";
import { findLeague } from "../leagues.server";
import { readAuthenticated } from "../session.server";

type Args = { request: Request; params: { leagueId?: string } };

export async function loader(args: Args, deps?: AppDeps) {
  const resolved = deps ?? (await productionDeps());
  if (!(await readAuthenticated(args.request, resolved.sessionSecret))) return redirect("/login");
  await prepareDatabase(resolved.databaseUrl);
  const league = await findLeague(resolved.databaseUrl, args.params.leagueId ?? "");
  if (!league) throw data("League not found", { status: 404 });
  const report = await fairness(resolved.databaseUrl, league.id, league.blowoutThreshold);
  return { league, leagueName: report?.leagueName ?? null, historySource: report?.historySource, teams: report?.teams ?? [] };
}

export default function FairnessPage() {
  const { league, leagueName, historySource, teams } = useLoaderData<typeof loader>();
  const fields = [...new Set(teams.flatMap((team) => Object.keys(team.fields)))].sort();
  return (
    <main>
      <p>
        <Link to={`/leagues/${league.id}`}>{leagueName ?? league.tucUrl}</Link>
      </p>
      <h1>Fairness</h1>
      {teams.length ? (
        <>
          <p>
            Blowouts are games won by {league.blowoutThreshold} or more. Rating history is{" "}
            {historySource === "rating points"
              ? "rebuilt from each game's rating points."
              : "taken from the ratings captured at each sync, because some games have no rating points."}
          </p>
          <table>
            <thead>
              <tr>
                <th>Team</th>
                {league.timeslots.map((slot) => (
                  <th key={slot}>{slot}</th>
                ))}
                {fields.map((field) => (
                  <th key={field}>{field}</th>
                ))}
                <th>Rematches</th>
                <th>Blowouts</th>
                <th>Rating history</th>
              </tr>
            </thead>
            <tbody>
              {teams.map((team) => (
                <tr key={team.tucId}>
                  <td>{team.name}</td>
                  {league.timeslots.map((slot) => (
                    <td key={slot}>{team.timeslots[slot] ?? 0}</td>
                  ))}
                  {fields.map((field) => (
                    <td key={field}>{team.fields[field] ?? 0}</td>
                  ))}
                  <td>{team.rematches.map((rematch) => `${rematch.opponent} ×${rematch.games}`).join(", ") || "None"}</td>
                  <td>
                    {team.blowouts} of {team.scoredGames}
                    {team.scoredGames ? ` (${Math.round((100 * team.blowouts) / team.scoredGames)}%)` : null}
                  </td>
                  <td>
                    {team.history
                      .map((point) => `${point.week === 0 ? "Start" : `W${point.week}`} ${point.rating}`)
                      .join(" → ")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : (
        <p>Sync the league to see its fairness.</p>
      )}
    </main>
  );
}

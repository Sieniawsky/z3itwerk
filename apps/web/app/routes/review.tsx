import { Link, data, redirect, useLoaderData } from "react-router";
import { prepareDatabase } from "../db.server";
import type { AppDeps } from "../deps.server";
import { productionDeps } from "../deps.server";
import { findLeague } from "../leagues.server";
import { usePollWhile } from "../poll";
import { findRun } from "../runs.server";
import { readAuthenticated } from "../session.server";
import { softGoals } from "../soft-goals";

type Args = { request: Request; params: { leagueId?: string; runId?: string } };

export async function loader(args: Args, deps?: AppDeps) {
  const resolved = deps ?? (await productionDeps());
  if (!(await readAuthenticated(args.request, resolved.sessionSecret))) return redirect("/login");
  await prepareDatabase(resolved.databaseUrl);
  const league = await findLeague(resolved.databaseUrl, args.params.leagueId ?? "");
  if (!league) throw data("League not found", { status: 404 });
  const run = await findRun(resolved.databaseUrl, league.id, args.params.runId ?? "");
  if (!run) throw data("Run not found", { status: 404 });
  return { league, run };
}

export default function ReviewPage() {
  const { league, run } = useLoaderData<typeof loader>();
  usePollWhile(run.status === "running");
  const { problem, result } = run;
  const games = result && "games" in result ? result.games : null;
  return (
    <main>
      <p>
        <Link to={`/leagues/${league.id}/generate`}>Generate</Link>
      </p>
      <h1>Week {run.targetWeek}</h1>
      <dl>
        <dt>Rating window</dt>
        <dd>{problem.ratingWindow}</dd>
        <dt>Timeout</dt>
        <dd>{problem.settings.timeLimitSeconds}s</dd>
        <dt>Seed</dt>
        <dd>
          {problem.settings.seed}
          {problem.settings.singleThread ? ", single thread" : null}
        </dd>
        <dt>Built from</dt>
        <dd>
          Sync snapshot {run.snapshotId}, schema version {run.schemaVersion}
        </dd>
      </dl>
      {run.status === "running" ? <p role="status">Running…</p> : null}
      {run.status === "failed" ? <p role="alert">The run failed. {run.error}</p> : null}
      {result && "rules" in result ? (
        <div role="alert">
          <p>No valid schedule. These rules conflict:</p>
          <ul>
            {result.rules.map((rule) => (
              <li key={rule}>{rule}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {games ? (
        <table>
          <caption>Field by timeslot</caption>
          <thead>
            <tr>
              <th>Time</th>
              {problem.fields.map((field) => (
                <th key={field}>{field}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {problem.timeslots.map((timeslot) => (
              <tr key={timeslot}>
                <th scope="row">{timeslot}</th>
                {problem.fields.map((field) => {
                  const game = games.find((game) => game.field === field && game.timeslot === timeslot);
                  return <td key={field}>{game ? `${game.teams[0]} vs ${game.teams[1]}` : ""}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {result && "objective" in result && result.objective ? (
        <table>
          <caption>Objective value {result.objective.value}</caption>
          <thead>
            <tr>
              <th>Soft goal</th>
              <th>Weight</th>
              <th>Contribution</th>
            </tr>
          </thead>
          <tbody>
            {softGoals.map(([goal, label]) => (
              <tr key={goal}>
                <th scope="row">{label}</th>
                <td>{problem.weights?.[goal]}</td>
                <td>{result.objective.terms[goal]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </main>
  );
}

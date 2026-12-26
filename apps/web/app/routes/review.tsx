import { Link, data, redirect, useLoaderData } from "react-router";
import { prepareDatabase } from "../db.server";
import type { AppDeps } from "../deps.server";
import { productionDeps } from "../deps.server";
import { findLeague } from "../leagues.server";
import { usePollWhile } from "../poll";
import { findRun, listWeekRuns } from "../runs.server";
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
  return { league, run, weekRuns: await listWeekRuns(resolved.databaseUrl, league.id, run.targetWeek) };
}

const statusText = { running: "Running", succeeded: "Schedule", infeasible: "Infeasible", failed: "Failed" } as const;

/** The Schedule score's sub-scores, in the order the score weighs them. */
const subScores = [
  ["lateBalance", "10pm + 11pm balance"],
  ["timeslotBalance", "7, 8 and 9pm balance"],
  ["ratingCloseness", "Rating closeness"],
  ["rematches", "Rematches"],
  ["fieldBalance", "Field balance"],
] as const;

export default function ReviewPage() {
  const { league, run, weekRuns } = useLoaderData<typeof loader>();
  usePollWhile(run.status === "running");
  const { problem, result } = run;
  const games = result && "games" in result ? result.games : null;
  // Schedules stored before schema version 3 have no score or diagnostics.
  const diagnostics = result && "diagnostics" in result ? result.diagnostics : null;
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
      <table>
        <caption>Runs for week {run.targetWeek}</caption>
        <thead>
          <tr>
            <th>Run</th>
            <th>Status</th>
            <th>Score</th>
            {subScores.map(([key, label]) => (
              <th key={key}>{label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weekRuns.map((other) => (
            <tr key={other.id}>
              <th scope="row">
                {other.id === run.id ? (
                  `This run (${other.id})`
                ) : (
                  <Link to={`/leagues/${league.id}/runs/${other.id}`}>Run {other.id}</Link>
                )}
              </th>
              <td>{statusText[other.status]}</td>
              {other.score ? (
                <>
                  <td>{other.score.value}</td>
                  {subScores.map(([key]) => (
                    <td key={key}>{other.score!.subScores[key]}</td>
                  ))}
                </>
              ) : (
                <td colSpan={1 + subScores.length} />
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {diagnostics ? (
        <>
          <h2>Explanation</h2>
          <ul>
            {diagnostics.explanation.map((statement) => (
              <li key={statement}>{statement}</li>
            ))}
          </ul>
          <table>
            <caption>Diagnostics</caption>
            <tbody>
              <tr>
                <th scope="row">Rating gap (mean, min, max)</th>
                <td>
                  {diagnostics.ratingGaps.mean}, {diagnostics.ratingGaps.min}, {diagnostics.ratingGaps.max}
                </td>
              </tr>
              <tr>
                <th scope="row">Rematches</th>
                <td>{diagnostics.rematches}</td>
              </tr>
              <tr>
                <th scope="row">Expected blowouts</th>
                <td>{diagnostics.expectedBlowouts}</td>
              </tr>
            </tbody>
          </table>
          <table>
            <caption>Timeslot distribution</caption>
            <thead>
              <tr>
                <th>Team</th>
                {problem.timeslots.map((timeslot) => (
                  <th key={timeslot}>{timeslot}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {diagnostics.timeslotCounts.map(({ team, counts }) => (
                <tr key={team}>
                  <th scope="row">{team}</th>
                  {counts.map((count, index) => (
                    <td key={problem.timeslots[index]}>{count}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </>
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
            {result.objective.terms.manualConstraints ? (
              <tr>
                <th scope="row">Soft manual constraints not met</th>
                <td />
                <td>{result.objective.terms.manualConstraints}</td>
              </tr>
            ) : null}
          </tbody>
        </table>
      ) : null}
    </main>
  );
}

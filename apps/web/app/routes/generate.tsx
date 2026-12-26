import { useState } from "react";
import { Form, Link, data, redirect, useActionData, useLoaderData } from "react-router";
import { prepareDatabase } from "../db.server";
import type { AppDeps } from "../deps.server";
import { productionDeps } from "../deps.server";
import { findLeague } from "../leagues.server";
import { createRun, failRun, latestSnapshot, listRuns, parseRunForm } from "../runs.server";
import { readAuthenticated } from "../session.server";
import { maxWeight, softGoals } from "../soft-goals";

type Args = { request: Request; params: { leagueId?: string } };

const pastLeague = "Past leagues are read-only: Generate is unavailable.";
const notSynced = "Sync the league before generating a schedule.";

export async function loader(args: Args, deps?: AppDeps) {
  const resolved = deps ?? (await productionDeps());
  if (!(await readAuthenticated(args.request, resolved.sessionSecret))) return redirect("/login");
  await prepareDatabase(resolved.databaseUrl);
  const league = await findLeague(resolved.databaseUrl, args.params.leagueId ?? "");
  if (!league) throw data("League not found", { status: 404 });
  const snapshot = await latestSnapshot(resolved.databaseUrl, league.id);
  return {
    league,
    defaultTargetWeek: snapshot?.defaultTargetWeek ?? null,
    runs: await listRuns(resolved.databaseUrl, league.id),
  };
}

/** Starts a Run in the background from the league's latest Sync snapshot, then shows its Review page. */
export async function action(args: Args, deps?: AppDeps) {
  const resolved = deps ?? (await productionDeps());
  if (!(await readAuthenticated(args.request, resolved.sessionSecret))) return redirect("/login");
  await prepareDatabase(resolved.databaseUrl);
  const league = await findLeague(resolved.databaseUrl, args.params.leagueId ?? "");
  if (!league) throw data("League not found", { status: 404 });
  if (league.past) return data({ error: pastLeague }, { status: 403 });
  const snapshot = await latestSnapshot(resolved.databaseUrl, league.id);
  if (!snapshot) return data({ error: notSynced }, { status: 400 });
  const settings = parseRunForm(await args.request.formData(), league, snapshot.defaultTargetWeek);
  if ("error" in settings) return data(settings, { status: 400 });
  const runId = await createRun(resolved.databaseUrl, league, snapshot.id, settings);
  try {
    await resolved.startRun(runId);
  } catch (error) {
    await failRun(resolved.databaseUrl, runId, "The run could not be started.");
    throw error;
  }
  return redirect(`/leagues/${league.id}/runs/${runId}`);
}

const statusText = { running: "Running", succeeded: "Schedule", infeasible: "Infeasible", failed: "Failed" } as const;

export default function GeneratePage() {
  const { league, defaultTargetWeek, runs } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const [weights, setWeights] = useState(league.weights);
  return (
    <main>
      <p>
        <Link to={`/leagues/${league.id}`}>{league.name ?? league.tucUrl}</Link>
      </p>
      <h1>Generate</h1>
      {league.past ? (
        <p>{pastLeague}</p>
      ) : defaultTargetWeek === null ? (
        <p>{notSynced}</p>
      ) : (
        <Form method="post">
          <label>
            Target week
            <input type="number" name="targetWeek" min={1} max={league.seasonLength} defaultValue={defaultTargetWeek} />
          </label>
          <label>
            Rating window
            <input type="number" name="ratingWindow" min={1} defaultValue={league.ratingWindow} />
          </label>
          <label>
            Timeout (seconds)
            <input type="number" name="timeLimitSeconds" min={1} max={600} defaultValue={60} />
          </label>
          <fieldset>
            <legend>Soft goal weights (0 ignores a goal)</legend>
            {softGoals.map(([goal, label]) => (
              <label key={goal}>
                {label}
                <input
                  type="range"
                  name={`weight.${goal}`}
                  min={0}
                  max={maxWeight}
                  value={weights[goal]}
                  onChange={(event) => setWeights({ ...weights, [goal]: Number(event.target.value) })}
                />
                <output>{weights[goal]}</output>
              </label>
            ))}
            <button type="button" onClick={() => setWeights(league.weights)}>
              Reset weights
            </button>
          </fieldset>
          <label>
            <input type="checkbox" name="singleThread" />
            Single thread (slower, but the same settings give the same schedule)
          </label>
          <button type="submit">Generate</button>
        </Form>
      )}
      {result && "error" in result ? <p role="alert">{result.error}</p> : null}

      <h2>Runs</h2>
      {runs.length ? (
        <ul>
          {runs.map((run) => (
            <li key={run.id}>
              <Link to={`/leagues/${league.id}/runs/${run.id}`}>
                Week {run.targetWeek}: {statusText[run.status]}, {new Date(run.startedAt).toLocaleString()}
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p>No runs yet.</p>
      )}
    </main>
  );
}

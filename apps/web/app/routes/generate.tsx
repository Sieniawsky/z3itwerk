import type { ManualConstraint } from "@z3itwerk/schema";
import { useState } from "react";
import { Form, Link, data, redirect, useActionData, useLoaderData } from "react-router";
import { prepareDatabase } from "../db.server";
import type { AppDeps } from "../deps.server";
import { productionDeps } from "../deps.server";
import {
  listConstraints,
  parseConstraintForm,
  removeConstraint,
  saveConstraint,
  snapshotTeamNames,
} from "../constraints.server";
import { findLeague } from "../leagues.server";
import { createRun, failRun, latestSnapshot, listRuns, parseRunForm, playoffWeeks } from "../runs.server";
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
  const constraints = await listConstraints(resolved.databaseUrl, league.id);
  const edit = new URL(args.request.url).searchParams.get("edit");
  return {
    league,
    defaultTargetWeek: snapshot?.defaultTargetWeek ?? null,
    runs: await listRuns(resolved.databaseUrl, league.id),
    teams: snapshot ? await snapshotTeamNames(resolved.databaseUrl, snapshot.id) : [],
    constraints,
    editing: constraints.find((constraint) => constraint.id === edit) ?? null,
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
  const form = await args.request.formData();
  const intent = form.get("intent");
  if (intent === "saveConstraint" || intent === "removeConstraint") {
    const id = String(form.get("id") ?? "");
    if ((id !== "" || intent === "removeConstraint") && !/^\d+$/.test(id)) {
      return data({ error: "No such constraint." }, { status: 400 });
    }
    if (intent === "removeConstraint") {
      await removeConstraint(resolved.databaseUrl, league.id, id);
    } else {
      const teams = await snapshotTeamNames(resolved.databaseUrl, snapshot.id);
      const lastWeek = league.seasonLength - playoffWeeks;
      const parsed = parseConstraintForm(form, teams, league.timeslots, snapshot.defaultTargetWeek, lastWeek);
      if ("error" in parsed) return data(parsed, { status: 400 });
      await saveConstraint(resolved.databaseUrl, league.id, id || null, parsed.week, parsed.rule);
    }
    return redirect(`/leagues/${league.id}/generate`);
  }
  const settings = parseRunForm(form, league, snapshot.defaultTargetWeek);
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
  const { league, defaultTargetWeek, runs, teams, constraints, editing } = useLoaderData<typeof loader>();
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

      {!league.past && defaultTargetWeek !== null ? (
        <section>
          <h2>Manual constraints</h2>
          {constraints.length ? (
            <ul aria-label="Manual constraints">
              {constraints.map((constraint) => (
                <li key={constraint.id}>
                  Week {constraint.week}: {constraint.description}{" "}
                  <Link to={`/leagues/${league.id}/generate?edit=${constraint.id}`}>Edit</Link>
                  <Form method="post" style={{ display: "inline" }}>
                    <input type="hidden" name="intent" value="removeConstraint" />
                    <input type="hidden" name="id" value={constraint.id} />
                    <button type="submit">Remove</button>
                  </Form>
                </li>
              ))}
            </ul>
          ) : (
            <p>No manual constraints.</p>
          )}
          <ConstraintForm
            key={editing?.id ?? "new"}
            editing={editing}
            teams={teams}
            timeslots={league.timeslots}
            defaultWeek={defaultTargetWeek}
          />
        </section>
      ) : null}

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

const kindLabels = [
  ["unavailable", "Team unavailable at timeslots"],
  ["required", "Team required at a timeslot"],
  ["forbiddenMatchup", "Forbidden matchup"],
  ["lockedMatchup", "Locked matchup"],
  ["rematchBan", "Rematch ban within N weeks"],
  ["backToBack", "Back-to-back pair"],
] as const;

/** Adds a Manual constraint, or edits the one given. Each kind uses only the fields it needs. */
function ConstraintForm(props: {
  editing: { id: string; week: number; rule: ManualConstraint } | null;
  teams: string[];
  timeslots: string[];
  defaultWeek: number;
}) {
  const rule = props.editing?.rule;
  const team = rule && "team" in rule ? rule.team : rule && "teams" in rule ? rule.teams[0] : "";
  const other = rule && "teams" in rule ? rule.teams[1] : "";
  const chosen = rule?.type === "unavailable" ? rule.timeslots : rule?.type === "required" ? [rule.timeslot] : [];
  const teamOptions = props.teams.map((name) => (
    <option key={name} value={name}>
      {name}
    </option>
  ));
  return (
    <Form method="post">
      <input type="hidden" name="intent" value="saveConstraint" />
      {props.editing ? <input type="hidden" name="id" value={props.editing.id} /> : null}
      <label>
        Kind
        <select name="type" defaultValue={rule?.type ?? "unavailable"}>
          {kindLabels.map(([kind, label]) => (
            <option key={kind} value={kind}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Week
        <input type="number" name="week" min={1} defaultValue={props.editing?.week ?? props.defaultWeek} />
      </label>
      <label>
        Team
        <select name="teamA" defaultValue={team}>
          <option value="">—</option>
          {teamOptions}
        </select>
      </label>
      <label>
        Second team (matchups and back-to-back pairs)
        <select name="teamB" defaultValue={other}>
          <option value="">—</option>
          {teamOptions}
        </select>
      </label>
      <fieldset>
        <legend>Timeslots (unavailable: any; required: one)</legend>
        {props.timeslots.map((slot) => (
          <label key={slot}>
            <input type="checkbox" name="timeslot" value={slot} defaultChecked={chosen.includes(slot)} />
            {slot}
          </label>
        ))}
      </fieldset>
      <label>
        Weeks (rematch ban)
        <input type="number" name="weeks" min={1} defaultValue={rule?.type === "rematchBan" ? rule.weeks : ""} />
      </label>
      <label>
        <input type="checkbox" name="restOfSeason" defaultChecked={rule?.restOfSeason ?? false} />
        Rest of season
      </label>
      <label>
        <input type="checkbox" name="soft" defaultChecked={rule ? !rule.hard : false} />
        Soft (a Soft goal, weighted by the soft manual constraints slider)
      </label>
      <button type="submit">{props.editing ? "Save constraint" : "Add constraint"}</button>
    </Form>
  );
}

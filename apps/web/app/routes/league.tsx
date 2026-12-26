import { Form, Link, data, redirect, useActionData, useLoaderData } from "react-router";
import { prepareDatabase } from "../db.server";
import type { AppDeps } from "../deps.server";
import { productionDeps } from "../deps.server";
import {
  findLeague,
  leagueFields,
  markPast,
  parsePinsForm,
  saveDefaultWeights,
  savePlayoffPins,
} from "../leagues.server";
import { ordinal } from "../ordinal";
import { usePollWhile } from "../poll";
import { latestSnapshot } from "../runs.server";
import { beginSync, finishSync, latestSync, snapshots, type SnapshotDiff } from "../sync.server";
import { readAuthenticated } from "../session.server";
import { maxWeight, readWeights, softGoals } from "../soft-goals";

type Args = { request: Request; params: { leagueId?: string } };

export async function loader(args: Args, deps?: AppDeps) {
  const resolved = deps ?? (await productionDeps());
  if (!(await readAuthenticated(args.request, resolved.sessionSecret))) return redirect("/login");
  await prepareDatabase(resolved.databaseUrl);
  const league = await findLeague(resolved.databaseUrl, args.params.leagueId ?? "");
  if (!league) throw data("League not found", { status: 404 });
  return {
    league,
    fields: await leagueFields(resolved.databaseUrl, league.id),
    latestSync: await latestSync(resolved.databaseUrl, league.id),
    snapshots: await snapshots(resolved.databaseUrl, league.id),
  };
}

export async function action(args: Args, deps?: AppDeps) {
  const resolved = deps ?? (await productionDeps());
  if (!(await readAuthenticated(args.request, resolved.sessionSecret))) return redirect("/login");
  await prepareDatabase(resolved.databaseUrl);
  const league = await findLeague(resolved.databaseUrl, args.params.leagueId ?? "");
  if (!league) throw data("League not found", { status: 404 });
  const form = await args.request.formData();
  const intent = form.get("intent");
  if (intent === "markPast") {
    await markPast(resolved.databaseUrl, league.id);
    return { markedPast: true };
  }
  if (intent === "savePins" || intent === "saveWeights") {
    if (league.past) return data({ error: "A past league is read-only." }, { status: 409 });
    if (intent === "savePins") {
      const fields = (await leagueFields(resolved.databaseUrl, league.id)).map((field) => field.name);
      const pins = parsePinsForm(form, league, fields);
      if ("error" in pins) return data(pins, { status: 400 });
      await savePlayoffPins(resolved.databaseUrl, league.id, pins);
    } else {
      const weights = readWeights(form, league.weights);
      if ("error" in weights) return data(weights, { status: 400 });
      await saveDefaultWeights(resolved.databaseUrl, league.id, weights);
    }
    return { saved: intent };
  }
  if (league.past && (await latestSnapshot(resolved.databaseUrl, league.id))) {
    return data({ error: "A past league syncs once and is then read-only." }, { status: 409 });
  }
  const syncId = await beginSync(resolved.databaseUrl, league.id);
  if (!syncId) return data({ error: "A sync is already running for this league." }, { status: 409 });
  try {
    await resolved.startSync(syncId);
  } catch (error) {
    // Otherwise the sync would block the league until it went stale.
    await finishSync(resolved.databaseUrl, syncId, "failed", "The sync could not be started.");
    throw error;
  }
  return { started: syncId };
}

const statusText = {
  running: "Sync in progress…",
  succeeded: "Last sync succeeded.",
  failed: "Last sync failed.",
  login_required: "Login required: TUC rejected the stored credentials. Update them, then sync again.",
} as const;

function describeDiff(diff: SnapshotDiff): string {
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const parts = [
    diff.gamesScored && count(diff.gamesScored, "game scored", "games scored"),
    diff.scoresCorrected && count(diff.scoresCorrected, "score corrected", "scores corrected"),
    diff.ratingsChanged && count(diff.ratingsChanged, "rating changed", "ratings changed"),
    diff.gamesAdded && count(diff.gamesAdded, "game added", "games added"),
    diff.gamesRemoved && count(diff.gamesRemoved, "game removed", "games removed"),
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : "No changes";
}

export default function LeaguePage() {
  const { league, fields, latestSync, snapshots } = useLoaderData<typeof loader>();
  const fieldNames = fields.map((field) => field.name);
  const result = useActionData<typeof action>();
  const running = latestSync?.status === "running";
  usePollWhile(running);

  return (
    <main>
      <p>
        <Link to="/leagues">Leagues</Link>
      </p>
      <h1>{snapshots[0]?.leagueName ?? league.tucUrl}</h1>
      {league.past ? <p>Past league: read-only. Schedules, fairness and scores can be viewed, but not generated.</p> : null}
      {result && "error" in result ? <p role="alert">{result.error}</p> : null}
      <dl>
        <dt>TUC</dt>
        <dd>
          <a href={league.tucUrl}>{league.tucUrl}</a>
        </dd>
        <dt>Teams</dt>
        <dd>{league.teamCount}</dd>
        <dt>Fields</dt>
        <dd>{fieldNames.length ? fieldNames.join(", ") : league.fieldCount}</dd>
        <dt>Timeslots</dt>
        <dd>{league.timeslots.join(", ")}</dd>
        <dt>Season length</dt>
        <dd>{league.seasonLength} weeks</dd>
        <dt>Blowout threshold</dt>
        <dd>{league.blowoutThreshold} points</dd>
        <dt>Default rating window</dt>
        <dd>{league.ratingWindow}</dd>
      </dl>

      <p>
        <Link to={`/leagues/${league.id}/fairness`}>Fairness</Link>
        {league.past ? null : (
          <>
            {" · "}
            <Link to={`/leagues/${league.id}/generate`}>Generate</Link>
          </>
        )}
      </p>
      {league.past ? null : (
        <Form method="post">
          <input type="hidden" name="intent" value="markPast" />
          <button type="submit">Mark as past</button>
        </Form>
      )}

      <h2>Default Soft goal weights</h2>
      <Form method="post">
        <input type="hidden" name="intent" value="saveWeights" />
        {/* key: a save remounts the inputs with the stored values. */}
        <fieldset disabled={league.past} key={JSON.stringify(league.weights)}>
          <legend>Where Generate's sliders start, 0 to {maxWeight} (0 ignores a goal)</legend>
          {softGoals.map(([goal, label]) => (
            <p key={goal}>
              <label htmlFor={`weight-${goal}`}>{label}</label>{" "}
              <input
                id={`weight-${goal}`}
                type="number"
                name={`weight.${goal}`}
                min={0}
                max={maxWeight}
                step={1}
                required
                defaultValue={league.weights[goal]}
              />
            </p>
          ))}
          <button type="submit">Save weights</button>
        </fieldset>
      </Form>

      <h2>Playoff pins</h2>
      <p>Each pin fixes a placement game of the final playoff week to a field and timeslot.</p>
      {fieldNames.length ? null : <p>Sync the league to edit its pins: field names come from TUC.</p>}
      <Form method="post">
        <input type="hidden" name="intent" value="savePins" />
        <fieldset disabled={league.past || !fieldNames.length} key={JSON.stringify(league.playoffPins)}>
          <table>
            <thead>
              <tr>
                <th>Placement game</th>
                <th>Field</th>
                <th>Timeslot</th>
              </tr>
            </thead>
            <tbody>
              {/* The last, blank row adds a pin; blanking a row removes its pin. */}
              {[...league.playoffPins, { placement: "", field: "", timeslot: "" }].map((pin, index) => (
                <tr key={index}>
                  <td>
                    <input
                      type="number"
                      name="placement"
                      min={1}
                      max={league.teamCount}
                      aria-label={typeof pin.placement === "number" ? `${ordinal(pin.placement)} place game` : "New pin's placement"}
                      defaultValue={pin.placement}
                    />
                  </td>
                  <td>
                    <select name="field" aria-label="Field" defaultValue={pin.field}>
                      <option value="" />
                      {[...new Set([...fieldNames, ...(pin.field ? [pin.field] : [])])].map((name) => (
                        <option key={name}>{name}</option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <select name="timeslot" aria-label="Timeslot" defaultValue={pin.timeslot}>
                      <option value="" />
                      {league.timeslots.map((slot) => (
                        <option key={slot}>{slot}</option>
                      ))}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <button type="submit">Save pins</button>
        </fieldset>
      </Form>

      <h2>Sync</h2>
      {league.past && snapshots.length ? null : (
        <Form method="post">
          <button type="submit" disabled={running}>
            Sync from TUC
          </button>
        </Form>
      )}
      {latestSync ? (
        <p role="status">
          {statusText[latestSync.status]}
          {latestSync.finishedAt ? ` Finished ${new Date(latestSync.finishedAt).toLocaleString()}.` : null}
          {latestSync.status === "failed" && latestSync.error ? ` ${latestSync.error}` : null}
        </p>
      ) : (
        <p role="status">Not synced yet.</p>
      )}

      <h2>Sync snapshots</h2>
      {snapshots.length ? (
        <table>
          <thead>
            <tr>
              <th>Captured</th>
              <th>Teams</th>
              <th>Games</th>
              <th>Played</th>
              <th>Changes since previous</th>
            </tr>
          </thead>
          <tbody>
            {snapshots.map((snapshot) => (
              <tr key={snapshot.id}>
                <td>{new Date(snapshot.capturedAt).toLocaleString()}</td>
                <td>{snapshot.teamCount}</td>
                <td>{snapshot.gameCount}</td>
                <td>{snapshot.playedCount}</td>
                <td>{snapshot.diff ? describeDiff(snapshot.diff) : "First snapshot"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p>No snapshots yet.</p>
      )}
    </main>
  );
}

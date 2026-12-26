import { Form, Link, data, redirect, useActionData, useLoaderData } from "react-router";
import { prepareDatabase } from "../db.server";
import type { AppDeps } from "../deps.server";
import { productionDeps } from "../deps.server";
import { findLeague, markPast } from "../leagues.server";
import { usePollWhile } from "../poll";
import { latestSnapshot } from "../runs.server";
import { beginSync, finishSync, latestSync, snapshots, type SnapshotDiff } from "../sync.server";
import { readAuthenticated } from "../session.server";

type Args = { request: Request; params: { leagueId?: string } };

export async function loader(args: Args, deps?: AppDeps) {
  const resolved = deps ?? (await productionDeps());
  if (!(await readAuthenticated(args.request, resolved.sessionSecret))) return redirect("/login");
  await prepareDatabase(resolved.databaseUrl);
  const league = await findLeague(resolved.databaseUrl, args.params.leagueId ?? "");
  if (!league) throw data("League not found", { status: 404 });
  return {
    league,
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
  if ((await args.request.formData()).get("intent") === "markPast") {
    await markPast(resolved.databaseUrl, league.id);
    return { markedPast: true };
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
  const { league, latestSync, snapshots } = useLoaderData<typeof loader>();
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
      <dl>
        <dt>TUC</dt>
        <dd>
          <a href={league.tucUrl}>{league.tucUrl}</a>
        </dd>
        <dt>Teams</dt>
        <dd>{league.teamCount}</dd>
        <dt>Fields</dt>
        <dd>{league.fieldCount}</dd>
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
      {result && "error" in result ? <p role="alert">{result.error}</p> : null}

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

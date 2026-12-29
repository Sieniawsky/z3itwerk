import type { Game, Swap } from "@z3itwerk/schema";
import { type SyncedLeague, isFinalized } from "@z3itwerk/scraper";
import { type League, findLeague } from "./leagues.server";
import { poolFor } from "./pool.server";
import {
  bracketPopulated,
  createRun,
  defaultTimeLimitSeconds,
  failStaleRuns,
  latestSnapshot,
  playoffWeeks,
  type RunSettings,
  type RunStatus,
} from "./runs.server";
import { beginSync, latestSync, runSync } from "./sync.server";

export type Email = { subject: string; text: string };

/** "bracket": the Week before is finalized, and the pipeline waits for this Playoff week's bracket. */
export type PipelineStatus = "watching" | "finalized" | "stopped" | "bracket";

export type Pipeline = { week: number; status: PipelineStatus; reason: string | null; updatedAt: Date };

export type PipelineDeps = {
  databaseUrl: string;
  fetchLeague: (leagueUrl: string) => Promise<SyncedLeague>;
  /** Emails the scheduler. */
  sendEmail: (email: Email) => Promise<void>;
  /** Starts a running Run in the background; it must not wait for the Run to finish. */
  startRun: (runId: string) => Promise<void>;
  /** The web app's URL, linked from each email. */
  appUrl: string;
  now?: Date;
};

/** A league due a check: of the Week it watches, or of the Week it expects next, maybe a bracket it waits for. */
type Due = { id: string; name: string; teamCount: number; week: number; watching: boolean; bracket: boolean };

/**
 * SQL, over a pipeline `p` of league `l`: whether the Week after it is a Playoff week whose bracket the pipeline waits
 * for, since the Week is finalized and the next has neither a Playoff run, a Selected schedule nor a stopped pipeline.
 */
const waitingForBracket = `(p.status = 'finalized' AND p.week >= l.season_length - ${playoffWeeks} AND p.week < l.season_length
  AND NOT EXISTS (SELECT 1 FROM run_batches WHERE league_id = l.id AND target_week = p.week + 1)
  AND NOT EXISTS (SELECT 1 FROM selected_schedules WHERE league_id = l.id AND week = p.week + 1)
  AND NOT EXISTS (SELECT 1 FROM pipelines WHERE league_id = l.id AND week = p.week + 1 AND status = 'stopped'))`;

/**
 * The scheduled check of the Automatic pipeline, for each Active league (in Toronto time):
 * - while the Week just played is neither finalized nor stopped, it Syncs, then finalizes the Week, keeps watching it,
 *   or stops it with one email for an issue or failure;
 * - once a week has passed since the league's last game night in its latest Sync snapshot, it Syncs to find the next
 *   Week, which the scheduler may have entered in TUC since, and watches that Week if its game night is over;
 * - while a finalized Week is followed by a Playoff week, it Syncs until that week's bracket is populated in TUC, then
 *   launches its one Playoff run.
 * Leagues never synced have no game night yet, so are skipped.
 */
export async function checkLeagues(deps: PipelineDeps, leagueId?: string): Promise<void> {
  const today = torontoDate(deps.now ?? new Date());
  const { rows } = await poolFor(deps.databaseUrl).query<Due>(
    `SELECT l.id::text, s.league_name AS name, l.team_count AS "teamCount",
       CASE WHEN p.status IS DISTINCT FROM 'watching' AND p.status IS NOT NULL THEN w.week + 1 ELSE w.week END AS week,
       coalesce(p.status, 'watching') = 'watching' AS watching, coalesce(${waitingForBracket}, false) AS bracket
     FROM leagues l
     JOIN sync_snapshots s ON s.id = (SELECT max(id) FROM sync_snapshots WHERE league_id = l.id)
     JOIN LATERAL (SELECT week, date FROM snapshot_games
                   WHERE snapshot_id = s.id AND date < $1::date ORDER BY week DESC LIMIT 1) w ON true
     LEFT JOIN pipelines p ON p.league_id = l.id AND p.week = w.week
     WHERE NOT l.past AND ($2::bigint IS NULL OR l.id = $2)
       AND (coalesce(p.status, 'watching') = 'watching' OR ${waitingForBracket}
         OR (w.date + 7 < $1::date AND w.week < l.season_length
           AND NOT EXISTS (SELECT 1 FROM snapshot_games g WHERE g.snapshot_id = s.id AND g.week > w.week)))
     ORDER BY l.id`,
    [today, leagueId ?? null],
  );
  for (const league of rows) {
    try {
      await checkLeague(deps, league, today);
    } catch (error) {
      console.error(error);
      await stop(deps, league, league.week, `The check crashed: ${(error as Error).message}`).catch(console.error);
    }
  }
  // Catches batches whose email failed, or whose run worker died before asking for it.
  if (!leagueId) await notifyBatches(deps);
}

async function checkLeague(deps: PipelineDeps, league: Due, today: string): Promise<void> {
  const pool = poolFor(deps.databaseUrl);
  if (league.watching) {
    await pool.query(
      "INSERT INTO pipelines (league_id, week, status) VALUES ($1, $2, 'watching') ON CONFLICT DO NOTHING",
      [league.id, league.week],
    );
  }
  const syncId = await beginSync(deps.databaseUrl, league.id);
  if (!syncId) return; // a Sync is already running; the next check picks the week up
  let synced: SyncedLeague | undefined;
  await runSync(deps.databaseUrl, syncId, async (url) => (synced = await deps.fetchLeague(url)));
  const sync = await latestSync(deps.databaseUrl, league.id);
  if (sync?.id !== syncId || sync.status !== "succeeded" || !synced) {
    return stop(deps, league, league.week, `The sync failed: ${sync?.error ?? "it did not finish."}`);
  }

  const played = synced.games.filter((game) => game.date < today);
  const week = Math.max(0, ...played.map((game) => game.week));
  if (week < league.week) {
    // TUC has no later Week whose game night is over.
    if (league.bracket) await launchBatch(deps, league.id, league.week, true); // Playoff weeks are always in TUC
    return;
  }
  const date = played.find((game) => game.week === week)!.date;
  const watched = await pool.query(
    `INSERT INTO pipelines (league_id, week, status) VALUES ($1, $2, 'watching')
     ON CONFLICT (league_id, week) DO UPDATE SET updated_at = now() WHERE pipelines.status = 'watching'`,
    [league.id, week],
  );
  if (watched.rowCount !== 1) return; // already finalized or stopped

  const corrected = await correctedGames(deps.databaseUrl, league.id, week);
  // The baseline of the next check's corrections, so a manual Sync in between hides none.
  await pool.query(
    `UPDATE pipelines SET snapshot_id = (SELECT max(id) FROM sync_snapshots WHERE league_id = $1)
     WHERE league_id = $1 AND week = $2`,
    [league.id, week],
  );
  if (corrected.length) {
    return stop(deps, league, week, `A score changed in an earlier week: ${corrected.join(", ")}.`);
  }
  const mismatch = tucMismatch(synced, league.teamCount, week);
  if (mismatch) return stop(deps, league, week, `TUC's data doesn't match what is expected: ${mismatch}.`);
  if (isFinalized(synced.games, week)) {
    // Before finalizing, so a launch that crashes stops the Week with an email instead of passing silently.
    await launchBatch(deps, league.id, week + 1, synced.games.some((game) => game.week === week + 1));
    await pool.query(
      "UPDATE pipelines SET status = 'finalized', updated_at = now() WHERE league_id = $1 AND week = $2 AND status = 'watching'",
      [league.id, week],
    );
    return;
  }
  // 48 hours after game night ends at midnight.
  if (today >= addDays(date, 3)) {
    const missing = synced.games.filter((game) => game.week === week && !game.result && !game.cancelled).length;
    const games = missing === 1 ? "1 game" : `${missing} games`;
    return stop(deps, league, week, `${games} in week ${week} ${missing === 1 ? "is" : "are"} still not entered, 48 hours after game night.`);
  }
}

/**
 * Launches the Run batch for a Target week: for a Regular season week not yet in TUC, the league's saved defaults, a
 * tighter and a wider Rating window, and two other seeds; for a Playoff week, which TUC always has first, one Playoff
 * run with the defaults once its bracket is populated. None when the week already has a batch or a Selected schedule.
 */
async function launchBatch(deps: PipelineDeps, leagueId: string, week: number, inTuc: boolean): Promise<void> {
  const league = (await findLeague(deps.databaseUrl, leagueId))!;
  const snapshot = (await latestSnapshot(deps.databaseUrl, league.id))!;
  const playoff = week > league.seasonLength - playoffWeeks;
  if (week > league.seasonLength || (playoff ? !(await bracketPopulated(deps.databaseUrl, league, snapshot.id, week)) : inTuc)) {
    return;
  }
  const { rows } = await poolFor(deps.databaseUrl).query<{ id: string }>(
    `INSERT INTO run_batches (league_id, target_week)
     SELECT $1, $2 WHERE NOT EXISTS (SELECT 1 FROM selected_schedules WHERE league_id = $1 AND week = $2)
     ON CONFLICT DO NOTHING RETURNING id::text`,
    [league.id, week],
  );
  if (!rows[0]) return;
  const defaults: RunSettings = {
    targetWeek: week,
    ratingWindow: league.ratingWindow,
    timeLimitSeconds: defaultTimeLimitSeconds,
    singleThread: false,
    weights: league.weights,
  };
  const variations: Partial<RunSettings>[] = playoff ? [{}] : [
    {},
    { ratingWindow: Math.round(league.ratingWindow * 0.8) },
    { ratingWindow: Math.round(league.ratingWindow * 1.2) },
    { seed: 2 },
    { seed: 3 },
  ];
  // Every Run is recorded before any starts, so the batch never looks finished while some are still to be added.
  const runIds: string[] = [];
  try {
    for (const variation of variations) {
      runIds.push(await createRun(deps.databaseUrl, league, snapshot.id, { ...defaults, ...variation }, rows[0].id));
    }
  } catch (error) {
    // Removes the partial batch with its Runs, so the re-run of the stopped week launches it whole.
    await poolFor(deps.databaseUrl).query("DELETE FROM run_batches WHERE id = $1", [rows[0].id]);
    throw error;
  }
  for (const runId of runIds) await deps.startRun(runId);
}

/**
 * Emails the scheduler about each finished Run batch (or only the given one) not yet emailed, once: the best Schedule
 * score, the spread and the threshold flag, or the Infeasibility reports when no Run found a Schedule. A Week with a
 * Selected schedule gets no email. Each email commits only once sent, so one that fails is retried at the next call.
 */
export async function notifyBatches(deps: PipelineDeps, batchId?: string): Promise<void> {
  const pool = poolFor(deps.databaseUrl);
  const { rows: batches } = await pool.query<{ id: string; leagueId: string; week: number }>(
    `SELECT id::text, league_id::text AS "leagueId", target_week AS week FROM run_batches b
     WHERE emailed_at IS NULL AND ($1::bigint IS NULL OR id = $1)
       AND NOT EXISTS (SELECT 1 FROM selected_schedules WHERE league_id = b.league_id AND week = b.target_week)
     ORDER BY b.id`,
    [batchId ?? null],
  );
  for (const batch of batches) {
    const client = await pool.connect();
    try {
      await failStaleRuns(deps.databaseUrl, batch.leagueId);
      await client.query("BEGIN");
      // Locks the batch, so two finishing runs can't both email it.
      const claimed = await client.query(
        `UPDATE run_batches b SET emailed_at = now() WHERE id = $1 AND emailed_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM runs WHERE batch_id = b.id AND status = 'running')
           AND NOT EXISTS (SELECT 1 FROM selected_schedules WHERE league_id = b.league_id AND week = b.target_week)`,
        [batch.id],
      );
      if (claimed.rowCount === 1) {
        const league = (await findLeague(deps.databaseUrl, batch.leagueId))!;
        const { rows: runs } = await client.query<BatchRun>(
          `SELECT id::text, status, (result->'score'->>'value')::float AS score, result->'rules' AS rules, error,
             result->'swaps' AS swaps, (result->>'scoreChange')::float AS "scoreChange"
           FROM runs WHERE batch_id = $1 ORDER BY runs.id`,
          [batch.id],
        );
        await deps.sendEmail(batchEmail(deps.appUrl, league, batch.week, runs));
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      console.error(error);
    } finally {
      client.release();
    }
  }
}

type BatchRun = {
  id: string;
  status: RunStatus;
  score: number | null;
  rules: string[] | null;
  error: string | null;
  /** A Playoff run's; null for a Regular season Run or no schedule. */
  swaps: Swap[] | null;
  scoreChange: number | null;
};

function batchEmail(appUrl: string, league: League, week: number, runs: BatchRun[]): Email {
  const name = league.name ?? `League ${league.id}`;
  const link = (runId: string) => `${appUrl}/leagues/${league.id}/runs/${runId}`;
  const scored = runs.filter((run) => run.score !== null).sort((a, b) => b.score! - a.score!);
  const best = scored[0];
  if (!best) {
    const reports = runs.map((run) =>
      run.rules ? `Run ${run.id}: these rules conflict: ${run.rules.join("; ")}` : `Run ${run.id}: failed: ${run.error}`,
    );
    return {
      subject: `${name}: week ${week} has no schedule`,
      text: `No run in the batch found a valid schedule.\n\n${reports.join("\n")}\n\nReview them from:\n${link(runs[0]!.id)}\n`,
    };
  }
  if (best.swaps) {
    const game = (game: Game) => `${game.teams[0]} vs ${game.teams[1]} (${game.timeslot}, ${game.field})`;
    const swaps = best.swaps.map((swap) => `Swap ${game(swap.games[0])} with ${game(swap.games[1])}`);
    const change = best.scoreChange ?? 0;
    return {
      subject: `${name}: week ${week} ${swaps.length ? "playoff swaps ready" : "no swaps needed"}`,
      text:
        `${swaps.length ? swaps.join("\n") : "No swaps needed."}\n\n` +
        `Schedule score ${change >= 0 ? "+" : ""}${change} against TUC's week.\n\nReview it from:\n${link(best.id)}\n`,
    };
  }
  const worst = scored.at(-1)!;
  const none = runs.length - scored.length;
  const lines = [
    `The best schedule score is ${best.score}, from run ${best.id}:\n${link(best.id)}\n`,
    `Across the batch, scores range from ${worst.score} to ${best.score} (${scored.length} schedule${scored.length === 1 ? "" : "s"}).` +
      (none ? ` ${none} run${none === 1 ? "" : "s"} found no schedule.` : ""),
  ];
  if (league.scoreThreshold !== null && best.score! < league.scoreThreshold) {
    lines.push(`The best score is below the league's threshold of ${league.scoreThreshold}.`);
  }
  return { subject: `${name}: week ${week} schedules ready`, text: `${lines.join("\n")}\n` };
}

/**
 * Games of Weeks before `week` whose score changed or was withdrawn, or that were cancelled or uncancelled, since the
 * Sync snapshot of the league's previous check (or, before its first, the previous snapshot).
 */
async function correctedGames(databaseUrl: string, leagueId: string, week: number): Promise<string[]> {
  const { rows } = await poolFor(databaseUrl).query<{ game: string }>(
    `SELECT format('%s v %s in week %s', h.name, a.name, c.week) AS game
     FROM sync_snapshots s
     JOIN snapshot_games c ON c.snapshot_id = s.id
     JOIN snapshot_games p ON p.tuc_game_id = c.tuc_game_id AND p.snapshot_id = coalesce(
       (SELECT max(snapshot_id) FROM pipelines WHERE league_id = $1 AND snapshot_id < s.id), s.previous_snapshot_id)
     LEFT JOIN snapshot_teams h ON h.snapshot_id = s.id AND h.tuc_team_id = c.home_team_id
     LEFT JOIN snapshot_teams a ON a.snapshot_id = s.id AND a.tuc_team_id = c.away_team_id
     WHERE s.id = (SELECT max(id) FROM sync_snapshots WHERE league_id = $1) AND c.week < $2
       AND (p.home_score IS NOT NULL OR p.cancelled OR c.cancelled)
       AND (c.home_score, c.away_score, c.is_default, c.cancelled)
         IS DISTINCT FROM (p.home_score, p.away_score, p.is_default, p.cancelled)
     ORDER BY c.week, c.tuc_game_id`,
    [leagueId, week],
  );
  return rows.map((row) => row.game);
}

/** What in TUC's data for the Week differs from the league's configuration, or null when it matches. */
function tucMismatch(synced: SyncedLeague, teamCount: number, week: number): string | null {
  if (synced.teams.length !== teamCount) return `TUC lists ${synced.teams.length} teams, not ${teamCount}`;
  const games = synced.games.filter((game) => game.week === week);
  if (games.length !== teamCount / 2) return `week ${week} has ${games.length} games, not ${teamCount / 2}`;
  const teams = new Set(games.flatMap((game) => [game.homeTeamId, game.awayTeamId]));
  if (teams.size !== teamCount) return `not every team plays exactly once in week ${week}`;
  return null;
}

/**
 * Stops the Week's pipeline and emails why, once: a pipeline already stopped or finalized sends nothing. The stop
 * commits only once the email is sent, so an email that fails leaves the Week watching for the next check to retry.
 */
async function stop(deps: PipelineDeps, league: Due, week: number, reason: string): Promise<void> {
  const client = await poolFor(deps.databaseUrl).connect();
  try {
    await client.query("BEGIN");
    const stopped = await client.query(
      `INSERT INTO pipelines (league_id, week, status, reason) VALUES ($1, $2, 'stopped', $3)
       ON CONFLICT (league_id, week) DO UPDATE SET status = 'stopped', reason = $3, updated_at = now()
       WHERE pipelines.status = 'watching'`,
      [league.id, week, reason],
    );
    if (stopped.rowCount === 1) {
      await deps.sendEmail({
        subject: `${league.name}: week ${week} stopped`,
        text: `${reason}\n\nWeek ${week}'s pipeline is stopped until you re-run it from the league's overview:\n${deps.appUrl}/leagues/${league.id}\n`,
      });
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

/**
 * The pipeline of the league's latest watched Week, or of the Playoff week whose bracket it waits for; null before the
 * first scheduled check.
 */
export async function pipelineStatus(databaseUrl: string, leagueId: string): Promise<Pipeline | null> {
  const { rows } = await poolFor(databaseUrl).query<Pipeline>(
    // A Playoff week waiting for its bracket outranks its own pipeline, which a re-run left watching.
    `SELECT week, status, reason, "updatedAt" FROM (
       SELECT week, status, reason, updated_at AS "updatedAt", false AS bracket FROM pipelines WHERE league_id = $1
       UNION ALL
       SELECT p.week + 1, 'bracket', NULL, p.updated_at, true FROM pipelines p JOIN leagues l ON l.id = p.league_id
       WHERE p.league_id = $1 AND ${waitingForBracket}) pipeline
     ORDER BY week DESC, bracket DESC LIMIT 1`,
    [leagueId],
  );
  return rows[0] ?? null;
}

/** Sets the league's stopped pipeline watching again; false when its latest pipeline isn't stopped. */
export async function rerunPipeline(databaseUrl: string, leagueId: string): Promise<boolean> {
  const { rowCount } = await poolFor(databaseUrl).query(
    `UPDATE pipelines SET status = 'watching', reason = NULL, updated_at = now()
     WHERE league_id = $1 AND status = 'stopped' AND week = (SELECT max(week) FROM pipelines WHERE league_id = $1)`,
    [leagueId],
  );
  return rowCount === 1;
}

function torontoDate(at: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto" }).format(at); // YYYY-MM-DD
}

function addDays(date: string, days: number): string {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}

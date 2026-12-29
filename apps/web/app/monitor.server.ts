import { type SyncedLeague, isFinalized } from "@z3itwerk/scraper";
import { poolFor } from "./pool.server";
import { beginSync, latestSync, runSync } from "./sync.server";

export type Email = { subject: string; text: string };

export type PipelineStatus = "watching" | "finalized" | "stopped";

export type Pipeline = { week: number; status: PipelineStatus; reason: string | null; updatedAt: Date };

export type MonitorDeps = {
  databaseUrl: string;
  fetchLeague: (leagueUrl: string) => Promise<SyncedLeague>;
  /** Emails the scheduler. */
  sendEmail: (email: Email) => Promise<void>;
  /** The web app's URL, linked from each email. */
  appUrl: string;
  now?: Date;
};

type Watched = { id: string; name: string; teamCount: number; week: number; date: string };

/**
 * The scheduled check of the Automatic pipeline. For each Active league whose latest game night is over (in Toronto)
 * and whose Week just played is neither finalized nor stopped, it Syncs, then finalizes the Week, keeps watching it,
 * or stops it with one email for an issue or failure. Leagues never synced have no game night yet, so are skipped.
 */
export async function checkLeagues(deps: MonitorDeps, leagueId?: string): Promise<void> {
  const today = torontoDate(deps.now ?? new Date());
  const { rows } = await poolFor(deps.databaseUrl).query<Watched>(
    `SELECT l.id::text, s.league_name AS name, l.team_count AS "teamCount", w.week, w.date::text
     FROM leagues l
     JOIN sync_snapshots s ON s.id = (SELECT max(id) FROM sync_snapshots WHERE league_id = l.id)
     JOIN LATERAL (SELECT week, date FROM snapshot_games
                   WHERE snapshot_id = s.id AND date < $1::date ORDER BY week DESC LIMIT 1) w ON true
     LEFT JOIN pipelines p ON p.league_id = l.id AND p.week = w.week
     WHERE NOT l.past AND coalesce(p.status, 'watching') = 'watching' AND ($2::bigint IS NULL OR l.id = $2)
     ORDER BY l.id`,
    [today, leagueId ?? null],
  );
  for (const league of rows) {
    try {
      await checkLeague(deps, league, today);
    } catch (error) {
      console.error(error);
      await stop(deps, league, `The check crashed: ${(error as Error).message}`).catch(console.error);
    }
  }
}

async function checkLeague(deps: MonitorDeps, league: Watched, today: string): Promise<void> {
  const pool = poolFor(deps.databaseUrl);
  await pool.query(
    "INSERT INTO pipelines (league_id, week, status) VALUES ($1, $2, 'watching') ON CONFLICT DO NOTHING",
    [league.id, league.week],
  );
  const syncId = await beginSync(deps.databaseUrl, league.id);
  if (!syncId) return; // a Sync is already running; the next check picks the week up
  let synced: SyncedLeague | undefined;
  await runSync(deps.databaseUrl, syncId, async (url) => (synced = await deps.fetchLeague(url)));
  const sync = await latestSync(deps.databaseUrl, league.id);
  if (sync?.id !== syncId || sync.status !== "succeeded" || !synced) {
    return stop(deps, league, `The sync failed: ${sync?.error ?? "it did not finish."}`);
  }

  const corrected = await correctedGames(deps.databaseUrl, league);
  if (corrected.length) {
    return stop(deps, league, `A score changed in an earlier week: ${corrected.join(", ")}.`);
  }
  const mismatch = unexpected(synced, league);
  if (mismatch) return stop(deps, league, `TUC's data doesn't match what is expected: ${mismatch}.`);
  if (isFinalized(synced.games, league.week)) {
    await pool.query(
      "UPDATE pipelines SET status = 'finalized', updated_at = now() WHERE league_id = $1 AND week = $2 AND status = 'watching'",
      [league.id, league.week],
    );
    return;
  }
  // 48 hours after game night ends at midnight.
  if (today >= addDays(league.date, 3)) {
    const missing = synced.games.filter((game) => game.week === league.week && !game.result).length;
    const games = missing === 1 ? "1 game" : `${missing} games`;
    return stop(deps, league, `${games} in week ${league.week} ${missing === 1 ? "is" : "are"} still not entered, 48 hours after game night.`);
  }
  await pool.query("UPDATE pipelines SET updated_at = now() WHERE league_id = $1 AND week = $2", [league.id, league.week]);
}

/** Games of earlier Weeks whose score changed or was withdrawn since the previous Sync snapshot. */
async function correctedGames(databaseUrl: string, league: Watched): Promise<string[]> {
  const { rows } = await poolFor(databaseUrl).query<{ game: string }>(
    `SELECT format('%s v %s in week %s', h.name, a.name, c.week) AS game
     FROM sync_snapshots s
     JOIN snapshot_games c ON c.snapshot_id = s.id
     JOIN snapshot_games p ON p.snapshot_id = s.previous_snapshot_id AND p.tuc_game_id = c.tuc_game_id
     LEFT JOIN snapshot_teams h ON h.snapshot_id = s.id AND h.tuc_team_id = c.home_team_id
     LEFT JOIN snapshot_teams a ON a.snapshot_id = s.id AND a.tuc_team_id = c.away_team_id
     WHERE s.id = (SELECT max(id) FROM sync_snapshots WHERE league_id = $1) AND c.week < $2
       AND p.home_score IS NOT NULL
       AND (c.home_score, c.away_score, c.is_default) IS DISTINCT FROM (p.home_score, p.away_score, p.is_default)
     ORDER BY c.week, c.tuc_game_id`,
    [league.id, league.week],
  );
  return rows.map((row) => row.game);
}

/** What in TUC's data differs from the league's configuration, or null when it matches. */
function unexpected(synced: SyncedLeague, league: Watched): string | null {
  if (synced.teams.length !== league.teamCount) {
    return `TUC lists ${synced.teams.length} teams, not ${league.teamCount}`;
  }
  const games = synced.games.filter((game) => game.week === league.week);
  if (games.length !== league.teamCount / 2) {
    return `week ${league.week} has ${games.length} games, not ${league.teamCount / 2}`;
  }
  const teams = new Set(games.flatMap((game) => [game.homeTeamId, game.awayTeamId]));
  if (teams.size !== league.teamCount) return `not every team plays exactly once in week ${league.week}`;
  return null;
}

/** Stops the week's pipeline and emails why, once: a pipeline already stopped sends nothing. */
async function stop(deps: MonitorDeps, league: Watched, reason: string): Promise<void> {
  const stopped = await poolFor(deps.databaseUrl).query(
    `UPDATE pipelines SET status = 'stopped', reason = $3, updated_at = now()
     WHERE league_id = $1 AND week = $2 AND status = 'watching'`,
    [league.id, league.week, reason],
  );
  if (stopped.rowCount !== 1) return;
  await deps.sendEmail({
    subject: `${league.name}: week ${league.week} stopped`,
    text: `${reason}\n\nWeek ${league.week}'s pipeline is stopped until you re-run it from the league's overview:\n${deps.appUrl}/leagues/${league.id}\n`,
  });
}

/** The pipeline of the league's latest watched Week; null before the first scheduled check. */
export async function pipelineStatus(databaseUrl: string, leagueId: string): Promise<Pipeline | null> {
  const { rows } = await poolFor(databaseUrl).query<Pipeline>(
    `SELECT week, status, reason, updated_at AS "updatedAt" FROM pipelines
     WHERE league_id = $1 ORDER BY week DESC LIMIT 1`,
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

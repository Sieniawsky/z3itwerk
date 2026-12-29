import { LoginRequired, type SyncedLeague } from "@z3itwerk/scraper";
import { poolFor } from "./pool.server";

export type SyncStatus = "running" | "succeeded" | "failed" | "login_required";

export type SyncRecord = {
  id: string;
  status: SyncStatus;
  error: string | null;
  startedAt: Date;
  finishedAt: Date | null;
};

export type SnapshotSummary = {
  id: string;
  previousSnapshotId: string | null;
  leagueName: string;
  capturedAt: Date;
  teamCount: number;
  gameCount: number;
  playedCount: number;
  cancelledCount: number;
  /** Changes since the previous snapshot; null for a league's first. */
  diff: SnapshotDiff | null;
};

export type SnapshotDiff = {
  gamesScored: number;
  scoresCorrected: number;
  ratingsChanged: number;
  gamesAdded: number;
  gamesRemoved: number;
  gamesCancelled: number;
};

/** Longer than the sync worker's Lambda timeout: a sync still running after this has died. */
const staleAfter = "15 minutes";

/** Records a running Sync for the league, or returns null when one is already running. */
export async function beginSync(databaseUrl: string, leagueId: string): Promise<string | null> {
  const pool = poolFor(databaseUrl);
  await pool.query(
    `UPDATE syncs SET status = 'failed', error = 'The sync stopped without finishing.', finished_at = now()
     WHERE league_id = $1 AND status = 'running' AND started_at < now() - $2::interval`,
    [leagueId, staleAfter],
  );
  try {
    const { rows } = await pool.query<{ id: string }>(
      "INSERT INTO syncs (league_id, status) VALUES ($1, 'running') RETURNING id::text",
      [leagueId],
    );
    return rows[0]!.id;
  } catch (error) {
    if ((error as { code?: string }).code === "23505") return null; // syncs_one_running_per_league
    throw error;
  }
}

/**
 * Runs a Sync that beginSync recorded: reads the league from TUC and stores what it captured as a new
 * Sync snapshot, then marks the Sync finished. It never retries, so a rejected TUC login
 * is reported once as login required.
 */
export async function runSync(
  databaseUrl: string,
  syncId: string,
  fetchLeague: (leagueUrl: string) => Promise<SyncedLeague>,
): Promise<void> {
  const pool = poolFor(databaseUrl);
  const { rows } = await pool.query<{ leagueId: string; tucUrl: string }>(
    `SELECT l.id::text AS "leagueId", l.tuc_url AS "tucUrl"
     FROM syncs s JOIN leagues l ON l.id = s.league_id
     WHERE s.id = $1 AND s.status = 'running'`,
    [syncId],
  );
  const sync = rows[0];
  if (!sync) return;

  let league: SyncedLeague;
  try {
    league = await fetchLeague(sync.tucUrl);
  } catch (error) {
    const status = error instanceof LoginRequired ? "login_required" : "failed";
    await finishSync(databaseUrl, syncId, status, (error as Error).message);
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const snapshot = await client.query<{ id: string; previousId: string | null }>(
      `INSERT INTO sync_snapshots (sync_id, league_id, previous_snapshot_id, league_name)
       VALUES ($1, $2, (SELECT max(id) FROM sync_snapshots WHERE league_id = $2), $3)
       RETURNING id::text, previous_snapshot_id::text AS "previousId"`,
      [syncId, sync.leagueId, league.name],
    );
    const { id: snapshotId, previousId } = snapshot.rows[0]!;
    await client.query(
      `INSERT INTO snapshot_teams (snapshot_id, tuc_team_id, name, rating)
       SELECT $1, * FROM unnest($2::bigint[], $3::text[], $4::integer[])`,
      [
        snapshotId,
        league.teams.map((team) => team.tucId),
        league.teams.map((team) => team.name),
        league.teams.map((team) => team.rating),
      ],
    );
    await client.query(
      `INSERT INTO snapshot_fields (snapshot_id, tuc_field_id, name)
       SELECT $1, * FROM unnest($2::bigint[], $3::text[])`,
      [snapshotId, league.fields.map((field) => field.tucId), league.fields.map((field) => field.name)],
    );
    const games = league.games;
    await client.query(
      `INSERT INTO snapshot_games (snapshot_id, tuc_game_id, week, date, timeslot, field, home_team_id,
         away_team_id, home_score, away_score, is_default, home_rating_points, label, cancelled)
       SELECT $1, * FROM unnest($2::bigint[], $3::integer[], $4::date[], $5::text[], $6::text[],
         $7::bigint[], $8::bigint[], $9::integer[], $10::integer[], $11::boolean[], $12::integer[], $13::text[],
         $14::boolean[])`,
      [
        snapshotId,
        games.map((game) => game.tucId),
        games.map((game) => game.week),
        games.map((game) => game.date),
        games.map((game) => game.timeslot),
        games.map((game) => game.field),
        games.map((game) => game.homeTeamId),
        games.map((game) => game.awayTeamId),
        games.map((game) => game.result?.homeScore ?? null),
        games.map((game) => game.result?.awayScore ?? null),
        games.map((game) => game.result?.isDefault ?? null),
        games.map((game) => game.result?.homeRatingPoints ?? null),
        games.map((game) => game.label),
        games.map((game) => game.cancelled),
      ],
    );
    if (previousId) {
      await client.query(
        `INSERT INTO snapshot_diffs (snapshot_id, games_scored, scores_corrected, ratings_changed, games_added,
           games_removed, games_cancelled)
         SELECT $1,
           (SELECT count(*) FROM snapshot_games c JOIN snapshot_games p USING (tuc_game_id)
            WHERE c.snapshot_id = $1 AND p.snapshot_id = $2 AND p.home_score IS NULL AND c.home_score IS NOT NULL),
           (SELECT count(*) FROM snapshot_games c JOIN snapshot_games p USING (tuc_game_id)
            WHERE c.snapshot_id = $1 AND p.snapshot_id = $2 AND p.home_score IS NOT NULL
              AND (c.home_score, c.away_score, c.is_default) IS DISTINCT FROM (p.home_score, p.away_score, p.is_default)),
           (SELECT count(*) FROM snapshot_teams c JOIN snapshot_teams p USING (tuc_team_id)
            WHERE c.snapshot_id = $1 AND p.snapshot_id = $2 AND c.rating <> p.rating),
           (SELECT count(*) FROM snapshot_games c WHERE c.snapshot_id = $1 AND NOT EXISTS
              (SELECT 1 FROM snapshot_games p WHERE p.snapshot_id = $2 AND p.tuc_game_id = c.tuc_game_id)),
           (SELECT count(*) FROM snapshot_games p WHERE p.snapshot_id = $2 AND NOT EXISTS
              (SELECT 1 FROM snapshot_games c WHERE c.snapshot_id = $1 AND c.tuc_game_id = p.tuc_game_id)),
           (SELECT count(*) FROM snapshot_games c JOIN snapshot_games p USING (tuc_game_id)
            WHERE c.snapshot_id = $1 AND p.snapshot_id = $2 AND c.cancelled AND NOT p.cancelled)`,
        [snapshotId, previousId],
      );
    }
    const finished = await client.query(
      "UPDATE syncs SET status = 'succeeded', finished_at = now() WHERE id = $1 AND status = 'running'",
      [syncId],
    );
    // A Sync already marked stale keeps its failure and gets no snapshot.
    await client.query(finished.rowCount === 1 ? "COMMIT" : "ROLLBACK");
  } catch (error) {
    await client.query("ROLLBACK");
    await finishSync(databaseUrl, syncId, "failed", (error as Error).message);
  } finally {
    client.release();
  }
}

export async function finishSync(databaseUrl: string, syncId: string, status: SyncStatus, error: string) {
  await poolFor(databaseUrl).query(
    "UPDATE syncs SET status = $2, error = $3, finished_at = now() WHERE id = $1 AND status = 'running'",
    [syncId, status, error],
  );
}

export async function latestSync(databaseUrl: string, leagueId: string): Promise<SyncRecord | null> {
  const { rows } = await poolFor(databaseUrl).query<SyncRecord>(
    `SELECT id::text, status, error, started_at AS "startedAt", finished_at AS "finishedAt"
     FROM syncs WHERE league_id = $1 ORDER BY syncs.id DESC LIMIT 1`,
    [leagueId],
  );
  return rows[0] ?? null;
}

/** The league's Sync snapshots, newest first. */
export async function snapshots(databaseUrl: string, leagueId: string): Promise<SnapshotSummary[]> {
  const { rows } = await poolFor(databaseUrl).query<SnapshotSummary>(
    `SELECT s.id::text, s.previous_snapshot_id::text AS "previousSnapshotId", s.league_name AS "leagueName",
       s.captured_at AS "capturedAt",
       (SELECT count(*)::int FROM snapshot_teams t WHERE t.snapshot_id = s.id) AS "teamCount",
       (SELECT count(*)::int FROM snapshot_games g WHERE g.snapshot_id = s.id) AS "gameCount",
       (SELECT count(*)::int FROM snapshot_games g WHERE g.snapshot_id = s.id AND g.home_score IS NOT NULL)
         AS "playedCount",
       (SELECT count(*)::int FROM snapshot_games g WHERE g.snapshot_id = s.id AND g.cancelled) AS "cancelledCount",
       CASE WHEN d.snapshot_id IS NULL THEN NULL ELSE json_build_object(
         'gamesScored', d.games_scored, 'scoresCorrected', d.scores_corrected, 'ratingsChanged', d.ratings_changed,
         'gamesAdded', d.games_added, 'gamesRemoved', d.games_removed, 'gamesCancelled', d.games_cancelled) END AS diff
     FROM sync_snapshots s LEFT JOIN snapshot_diffs d ON d.snapshot_id = s.id WHERE s.league_id = $1 ORDER BY s.id DESC`,
    [leagueId],
  );
  return rows;
}

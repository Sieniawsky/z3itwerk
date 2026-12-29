import {
  parseSolveProblem,
  parseSolveResult,
  type Game,
  type ScheduleScore,
  type ScoreRequest,
  type ScoreResult,
  type SolveProblem,
  type SolveResult,
  type Weights,
} from "@z3itwerk/schema";
import { constraintsFor } from "./constraints.server";
import type { League } from "./leagues.server";
import { poolFor } from "./pool.server";
import { readWeights } from "./soft-goals";

export type RunStatus = "running" | "succeeded" | "infeasible" | "failed";

export type RunSettings = {
  targetWeek: number;
  ratingWindow: number;
  timeLimitSeconds: number;
  singleThread: boolean;
  weights: Weights;
  /** The solver's seed; the fixed default unless a Run batch varies it. */
  seed?: number;
};

export type RunSummary = {
  id: string;
  targetWeek: number;
  status: RunStatus;
  startedAt: Date;
  /** The Schedule a hand edit was made from; null for a Run's own. */
  parentId: string | null;
};

/** A hand-edited Schedule: its games with the engine's score of them, and no objective since no solver ran. */
export type EditedSchedule = ScoreResult & { games: Game[] };

export type Run = RunSummary & {
  snapshotId: string;
  schemaVersion: string;
  /**
   * As stored (ADR-0009): a Run from before schema version 2 has no weights, and its schedule no objective; one from
   * before version 3 has no Manual constraints, and its schedule no score or diagnostics.
   */
  problem: SolveProblem;
  result: SolveResult | EditedSchedule | null;
  error: string | null;
};

/** The solver runs with a fixed seed (ADR-0006). */
const seed = 1;
export const defaultTimeLimitSeconds = 60;
const maxTimeLimitSeconds = 600;
/** The last three Weeks of every League are Playoff weeks, which playoff runs schedule. */
export const playoffWeeks = 3;
/** Longer than the run worker's Lambda timeout: a run still running after this has died. */
const staleAfter = "15 minutes";

/** The league's latest Sync snapshot and the week after its last week with games; null before the first sync. */
export async function latestSnapshot(
  databaseUrl: string,
  leagueId: string,
): Promise<{ id: string; defaultTargetWeek: number } | null> {
  const { rows } = await poolFor(databaseUrl).query<{ id: string; defaultTargetWeek: number }>(
    `SELECT s.id::text,
       coalesce((SELECT max(week) FROM snapshot_games g WHERE g.snapshot_id = s.id), 0) + 1 AS "defaultTargetWeek"
     FROM sync_snapshots s WHERE s.league_id = $1 ORDER BY s.id DESC LIMIT 1`,
    [leagueId],
  );
  return rows[0] ?? null;
}

/** Reads the Generate form, filling in the defaults for blank fields. */
export function parseRunForm(form: FormData, league: League, defaultTargetWeek: number): RunSettings | { error: string } {
  const whole = (name: string, fallback: number) => {
    const value = String(form.get(name) ?? "").trim();
    if (value === "") return fallback;
    return /^\d+$/.test(value) && Number(value) > 0 ? Number(value) : null;
  };
  const targetWeek = whole("targetWeek", defaultTargetWeek);
  if (targetWeek === null || targetWeek > league.seasonLength) {
    return { error: `The target week must be a week of the season, 1 to ${league.seasonLength}.` };
  }
  const ratingWindow = whole("ratingWindow", league.ratingWindow);
  if (ratingWindow === null) return { error: "The rating window must be a whole number of rating points." };
  const timeLimitSeconds = whole("timeLimitSeconds", defaultTimeLimitSeconds);
  if (timeLimitSeconds === null || timeLimitSeconds > maxTimeLimitSeconds) {
    return { error: `The timeout must be 1 to ${maxTimeLimitSeconds} seconds.` };
  }
  const weights = readWeights(form, league.weights);
  if ("error" in weights) return weights;
  return { targetWeek, ratingWindow, timeLimitSeconds, singleThread: form.get("singleThread") !== null, weights };
}

/**
 * Whether TUC has every Game of the Week with both teams known; the Sync skips the rest. A Playoff run needs its
 * Playoff week's bracket populated.
 */
export async function bracketPopulated(databaseUrl: string, league: League, snapshotId: string, week: number): Promise<boolean> {
  const { rows } = await poolFor(databaseUrl).query<{ count: number }>(
    "SELECT count(*)::int AS count FROM snapshot_games WHERE snapshot_id = $1 AND week = $2",
    [snapshotId, week],
  );
  return rows[0]!.count === league.teamCount / 2;
}

/**
 * Records a running Run for the Target week, with its problem built only from the given Sync snapshot:
 * never from stored Schedules (ADR-0002). Every game in TUC before the Target week counts as history,
 * played or not, except a Cancelled game.
 */
export async function createRun(
  databaseUrl: string,
  league: League,
  snapshotId: string,
  settings: RunSettings,
  batchId: string | null = null,
): Promise<string> {
  const problem = await buildProblem(databaseUrl, league, snapshotId, settings);
  const { rows } = await poolFor(databaseUrl).query<{ id: string }>(
    `INSERT INTO runs (league_id, snapshot_id, target_week, schema_version, problem, status, batch_id)
     VALUES ($1, $2, $3, $4, $5, 'running', $6) RETURNING id::text`,
    [league.id, snapshotId, settings.targetWeek, problem.schemaVersion, problem, batchId],
  );
  return rows[0]!.id;
}

/** The engine input for the Target week, built only from the given Sync snapshot (ADR-0002). */
export async function buildProblem(
  databaseUrl: string,
  league: League,
  snapshotId: string,
  settings: RunSettings,
): Promise<SolveProblem> {
  const pool = poolFor(databaseUrl);
  const { rows: teams } = await pool.query<{ tucId: string; name: string; rating: number }>(
    `SELECT tuc_team_id::text AS "tucId", name, rating FROM snapshot_teams WHERE snapshot_id = $1 ORDER BY name`,
    [snapshotId],
  );
  const { rows: games } = await pool.query<{
    week: number;
    timeslot: string;
    field: string;
    homeTeamId: string;
    awayTeamId: string;
    label: string | null;
    cancelled: boolean;
  }>(
    `SELECT week, timeslot, field, home_team_id::text AS "homeTeamId", away_team_id::text AS "awayTeamId", label,
       cancelled
     FROM snapshot_games WHERE snapshot_id = $1 ORDER BY week, timeslot, field`,
    [snapshotId],
  );
  const names = new Map(teams.map((team) => [team.tucId, team.name]));
  const seen = [...new Set(games.map((game) => game.field))].sort();
  // TUC's field names, as history uses them, when the snapshot's games use exactly the league's field count.
  const fields =
    seen.length === league.fieldCount
      ? seen
      : Array.from({ length: league.fieldCount }, (_, index) => `Field ${index + 1}`);
  const constraints = await constraintsFor(databaseUrl, league.id, settings.targetWeek);
  const regularSeasonWeeks = league.seasonLength - playoffWeeks;
  const playoff = settings.targetWeek > regularSeasonWeeks;
  const teamsOf = (game: (typeof games)[number]): [string, string] => [
    names.get(game.homeTeamId) ?? game.homeTeamId,
    names.get(game.awayTeamId) ?? game.awayTeamId,
  ];
  return parseSolveProblem({
    schemaVersion: "3",
    teams: teams.map((team) => ({ name: team.name, rating: team.rating })),
    fields,
    timeslots: league.timeslots,
    // A Cancelled game is not history; the Target week's own games, cancelled or not, keep their Slots.
    history: games
      .filter((game) => game.week < settings.targetWeek && !game.cancelled)
      .map((game) => ({
        week: game.week,
        field: game.field,
        timeslot: game.timeslot,
        teams: teamsOf(game),
      })),
    targetWeek: settings.targetWeek,
    regularSeasonWeeks,
    ratingWindow: settings.ratingWindow,
    // TUC fixes a Playoff week's Matchups, so Manual constraints on matchups have nothing to act on.
    constraints: playoff
      ? constraints.filter((rule) => !["forbiddenMatchup", "lockedMatchup", "rematchBan"].includes(rule.type))
      : constraints,
    ...(playoff && {
      fixedMatchups: games
        .filter((game) => game.week === settings.targetWeek)
        .map((game) => {
          // A Placement game's label is its place, e.g. "9th".
          const placement = /^(\d+)(st|nd|rd|th)$/.exec(game.label ?? "")?.[1];
          return { field: game.field, timeslot: game.timeslot, teams: teamsOf(game), ...(placement && { placement: Number(placement) }) };
        }),
      // Playoff pins hold in the final Playoff week only.
      ...(settings.targetWeek === league.seasonLength && { playoffPins: league.playoffPins }),
    }),
    weights: settings.weights,
    settings: { timeLimitSeconds: settings.timeLimitSeconds, seed: settings.seed ?? seed, singleThread: settings.singleThread },
  });
}

/** Solves a Run that createRun recorded and stores its schedule or infeasibility report. */
export async function executeRun(
  databaseUrl: string,
  runId: string,
  solve: (problem: SolveProblem) => Promise<SolveResult>,
): Promise<void> {
  const { rows } = await poolFor(databaseUrl).query<{ problem: unknown }>(
    "SELECT problem FROM runs WHERE id = $1 AND status = 'running'",
    [runId],
  );
  if (!rows[0]) return;
  let result: SolveResult;
  try {
    result = parseSolveResult(await solve(parseSolveProblem(rows[0].problem)));
  } catch (error) {
    await failRun(databaseUrl, runId, (error as Error).message);
    return;
  }
  await poolFor(databaseUrl).query(
    `UPDATE runs SET status = $2, result = $3, finished_at = now() WHERE id = $1 AND status = 'running'`,
    [runId, "games" in result ? "succeeded" : "infeasible", result],
  );
}

/** The Run batch a Run belongs to; null for one the scheduler started. */
export async function batchOf(databaseUrl: string, runId: string): Promise<string | null> {
  const { rows } = await poolFor(databaseUrl).query<{ batchId: string | null }>(
    `SELECT batch_id::text AS "batchId" FROM runs WHERE id = $1`,
    [runId],
  );
  return rows[0]?.batchId ?? null;
}

export async function failRun(databaseUrl: string, runId: string, error: string) {
  await poolFor(databaseUrl).query(
    "UPDATE runs SET status = 'failed', error = $2, finished_at = now() WHERE id = $1 AND status = 'running'",
    [runId, error],
  );
}

const summaryColumns = `id::text, target_week AS "targetWeek", status, started_at AS "startedAt",
  parent_id::text AS "parentId"`;

/** The league's Runs, newest first. */
export async function listRuns(databaseUrl: string, leagueId: string): Promise<RunSummary[]> {
  await failStaleRuns(databaseUrl, leagueId);
  const { rows } = await poolFor(databaseUrl).query<RunSummary>(
    `SELECT ${summaryColumns} FROM runs WHERE league_id = $1 ORDER BY runs.id DESC`,
    [leagueId],
  );
  return rows;
}

export type WeekRun = RunSummary & { score: ScheduleScore | null; brokenRules: string[] | null };

/**
 * The league's Runs and hand edits for one week, oldest first, with each schedule's score (null for no schedule or
 * none stored) and a hand edit's broken Hard rules (null for a Run's own schedule, which never breaks one).
 */
export async function listWeekRuns(databaseUrl: string, leagueId: string, targetWeek: number): Promise<WeekRun[]> {
  const { rows } = await poolFor(databaseUrl).query<WeekRun>(
    `SELECT ${summaryColumns}, result->'score' AS score, result->'brokenRules' AS "brokenRules"
     FROM runs WHERE league_id = $1 AND target_week = $2 ORDER BY runs.id`,
    [leagueId, targetWeek],
  );
  return rows;
}

export async function findRun(databaseUrl: string, leagueId: string, runId: string): Promise<Run | null> {
  if (!/^\d+$/.test(runId)) return null;
  await failStaleRuns(databaseUrl, leagueId);
  const { rows } = await poolFor(databaseUrl).query<Run>(
    `SELECT ${summaryColumns}, snapshot_id::text AS "snapshotId", schema_version AS "schemaVersion", problem,
       result, error
     FROM runs WHERE league_id = $1 AND id = $2`,
    [leagueId, runId],
  );
  return rows[0] ?? null;
}

export async function failStaleRuns(databaseUrl: string, leagueId: string): Promise<void> {
  await poolFor(databaseUrl).query(
    `UPDATE runs SET status = 'failed', error = 'The run stopped without finishing.', finished_at = now()
     WHERE league_id = $1 AND status = 'running' AND started_at < now() - $2::interval`,
    [leagueId, staleAfter],
  );
}

/** The week's Selected schedule (null for none), and whether it is locked because the week is a Finalized week. */
export type Selection = { runId: string | null; locked: boolean };

export async function selection(databaseUrl: string, leagueId: string, week: number): Promise<Selection> {
  const { rows } = await poolFor(databaseUrl).query<Selection>(
    `SELECT (SELECT run_id::text FROM selected_schedules WHERE league_id = $1 AND week = $2) AS "runId",
       EXISTS (SELECT 1 FROM pipelines WHERE league_id = $1 AND week >= $2 AND status = 'finalized') AS locked`,
    [leagueId, week],
  );
  return rows[0]!;
}

/**
 * Marks the Run's schedule as its week's Selected schedule, replacing any other, which closes the week's pipeline.
 * False when the Run has no schedule or its week is finalized.
 */
export async function selectSchedule(databaseUrl: string, leagueId: string, runId: string): Promise<boolean> {
  const { rowCount } = await poolFor(databaseUrl).query(
    `INSERT INTO selected_schedules (league_id, week, run_id)
     SELECT league_id, target_week, id FROM runs r
     WHERE league_id = $1 AND id = $2 AND result ? 'games'
       AND NOT EXISTS (SELECT 1 FROM pipelines p
                       WHERE p.league_id = r.league_id AND p.week >= r.target_week AND p.status = 'finalized')
     ON CONFLICT (league_id, week) DO UPDATE SET run_id = excluded.run_id, selected_at = now()`,
    [leagueId, runId],
  );
  return rowCount === 1;
}

/** Records hand-edited games as a new schedule, linked to its parent and scored by the engine; the parent is never changed. */
export async function createEdit(
  databaseUrl: string,
  parent: Run,
  games: Game[],
  score: (request: ScoreRequest) => Promise<ScoreResult>,
): Promise<string> {
  const result: EditedSchedule = { games, ...(await score({ schemaVersion: "3", problem: parent.problem, games: games as ScoreRequest["games"] })) };
  const { rows } = await poolFor(databaseUrl).query<{ id: string }>(
    `INSERT INTO runs (league_id, snapshot_id, target_week, schema_version, problem, status, result, finished_at, parent_id)
     SELECT league_id, snapshot_id, target_week, schema_version, problem, 'succeeded', $2, now(), id FROM runs WHERE id = $1
     RETURNING id::text`,
    [parent.id, result],
  );
  return rows[0]!.id;
}

export type TucWeek = {
  week: number;
  /** TUC's games in the week, by timeslot and field. */
  games: Game[];
  /** The stored Schedule for the week with exactly TUC's games, if any: the Selected schedule, else the oldest. */
  matchedRunId: string | null;
  /** Whether the week differs from every stored Schedule; false when none is stored yet. */
  diverged: boolean;
  /** TUC's Cancelled games in the week, which it still scores in their Slots. */
  cancelled: Game[];
  /** The engine's score of TUC's games; null, with the reason, when it could not score them. */
  result: ScoreResult | null;
  scoreError: string | null;
};

/**
 * The week as the league's latest Sync snapshot has it in TUC, compared with the week's stored Schedules, the
 * Selected schedule first and then oldest first; null when TUC has no games for it. A Schedule matches when every
 * Game has the same Slot and Matchup.
 */
export async function tucWeek(
  databaseUrl: string,
  league: League,
  week: number,
  score: (request: ScoreRequest) => Promise<ScoreResult>,
): Promise<TucWeek | null> {
  const snapshot = await latestSnapshot(databaseUrl, league.id);
  if (!snapshot) return null;
  const pool = poolFor(databaseUrl);
  const { rows } = await pool.query<Game & { cancelled: boolean }>(
    `SELECT g.field, g.timeslot, json_build_array(coalesce(h.name, g.home_team_id::text),
       coalesce(a.name, g.away_team_id::text)) AS teams, g.cancelled
     FROM snapshot_games g
     LEFT JOIN snapshot_teams h ON h.snapshot_id = g.snapshot_id AND h.tuc_team_id = g.home_team_id
     LEFT JOIN snapshot_teams a ON a.snapshot_id = g.snapshot_id AND a.tuc_team_id = g.away_team_id
     WHERE g.snapshot_id = $1 AND g.week = $2 ORDER BY g.timeslot, g.field`,
    [snapshot.id, week],
  );
  if (!rows.length) return null;
  const plain = ({ field, timeslot, teams }: Game): Game => ({ field, timeslot, teams });
  const games = rows.map(plain);
  const cancelled = rows.filter((row) => row.cancelled).map(plain);
  const { rows: schedules } = await pool.query<{ id: string; games: Game[] }>(
    // The Selected schedule first, so it is the one a match names when another has the same games.
    `SELECT id::text, result->'games' AS games FROM runs
     WHERE league_id = $1 AND target_week = $2 AND result ? 'games'
     ORDER BY id = (SELECT run_id FROM selected_schedules WHERE league_id = $1 AND week = $2) DESC NULLS LAST, runs.id`,
    [league.id, week],
  );
  const key = (list: Game[]) =>
    list.map((game) => JSON.stringify([game.timeslot, game.field, [...game.teams].sort()])).sort().join("\n");
  const tuc = key(games);
  const matchedRunId = schedules.find((schedule) => key(schedule.games) === tuc)?.id ?? null;

  // shortcut: cached per snapshot, so a later change to Manual constraints or the rating window doesn't re-score.
  const cached = await pool.query<{ result: ScoreResult }>(
    "SELECT result FROM tuc_week_scores WHERE snapshot_id = $1 AND week = $2",
    [snapshot.id, week],
  );
  let result = cached.rows[0]?.result ?? null;
  let scoreError: string | null = null;
  if (!result) {
    try {
      const problem = await buildProblem(databaseUrl, league, snapshot.id, {
        targetWeek: week,
        ratingWindow: league.ratingWindow,
        timeLimitSeconds: defaultTimeLimitSeconds,
        singleThread: false,
        weights: league.weights,
      });
      result = await score({ schemaVersion: "3", problem, games: games as ScoreRequest["games"] });
      await pool.query(
        "INSERT INTO tuc_week_scores (snapshot_id, week, result) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
        [snapshot.id, week, result],
      );
    } catch (error) {
      // Unscored this time; the next view tries again.
      scoreError = (error as Error).message;
    }
  }
  return { week, games, matchedRunId, diverged: schedules.length > 0 && !matchedRunId, cancelled, result, scoreError };
}

/** The weeks with games in the league's latest Sync snapshot, in order; none before the first Sync. */
export async function tucWeeks(databaseUrl: string, leagueId: string): Promise<number[]> {
  const { rows } = await poolFor(databaseUrl).query<{ week: number }>(
    `SELECT DISTINCT week FROM snapshot_games
     WHERE snapshot_id = (SELECT max(id) FROM sync_snapshots WHERE league_id = $1) ORDER BY week`,
    [leagueId],
  );
  return rows.map((row) => row.week);
}

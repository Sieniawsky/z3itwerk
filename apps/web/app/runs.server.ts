import {
  parseSolveProblem,
  parseSolveResult,
  type ScheduleScore,
  type SolveProblem,
  type SolveResult,
  type Weights,
} from "@z3itwerk/schema";
import { constraintsFor } from "./constraints.server";
import type { League } from "./leagues.server";
import { poolFor } from "./pool.server";
import { maxWeight, softGoals } from "./soft-goals";

export type RunStatus = "running" | "succeeded" | "infeasible" | "failed";

export type RunSettings = {
  targetWeek: number;
  ratingWindow: number;
  timeLimitSeconds: number;
  singleThread: boolean;
  weights: Weights;
};

export type RunSummary = {
  id: string;
  targetWeek: number;
  status: RunStatus;
  startedAt: Date;
};

export type Run = RunSummary & {
  snapshotId: string;
  schemaVersion: string;
  /**
   * As stored (ADR-0009): a Run from before schema version 2 has no weights, and its schedule no objective; one from
   * before version 3 has no Manual constraints, and its schedule no score or diagnostics.
   */
  problem: SolveProblem;
  result: SolveResult | null;
  error: string | null;
};

/** The solver runs with a fixed seed (ADR-0006). */
const seed = 1;
const defaultTimeLimitSeconds = 60;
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
  const regularWeeks = league.seasonLength - playoffWeeks;
  if (targetWeek === null || targetWeek > league.seasonLength) {
    return { error: `The target week must be a week of the season, 1 to ${league.seasonLength}.` };
  }
  if (targetWeek > regularWeeks) {
    return { error: `Week ${targetWeek} is a playoff week, which Generate does not schedule.` };
  }
  const ratingWindow = whole("ratingWindow", league.ratingWindow);
  if (ratingWindow === null) return { error: "The rating window must be a whole number of rating points." };
  const timeLimitSeconds = whole("timeLimitSeconds", defaultTimeLimitSeconds);
  if (timeLimitSeconds === null || timeLimitSeconds > maxTimeLimitSeconds) {
    return { error: `The timeout must be 1 to ${maxTimeLimitSeconds} seconds.` };
  }
  const weights = { ...league.weights };
  for (const [goal] of softGoals) {
    const value = String(form.get(`weight.${goal}`) ?? "").trim();
    if (value === "") continue;
    if (!/^\d+$/.test(value) || Number(value) > maxWeight) {
      return { error: `Each weight must be a whole number from 0 to ${maxWeight}.` };
    }
    weights[goal] = Number(value);
  }
  return { targetWeek, ratingWindow, timeLimitSeconds, singleThread: form.get("singleThread") !== null, weights };
}

/**
 * Records a running Run for the Target week, with its problem built only from the given Sync snapshot:
 * never from stored Schedules (ADR-0002). Every game in TUC before the Target week counts as history,
 * played or not.
 */
export async function createRun(
  databaseUrl: string,
  league: League,
  snapshotId: string,
  settings: RunSettings,
): Promise<string> {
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
  }>(
    `SELECT week, timeslot, field, home_team_id::text AS "homeTeamId", away_team_id::text AS "awayTeamId"
     FROM snapshot_games WHERE snapshot_id = $1 ORDER BY week, timeslot, field`,
    [snapshotId],
  );
  const names = new Map(teams.map((team) => [team.tucId, team.name]));
  const seen = [...new Set(games.map((game) => game.field))].sort();
  // shortcut: TUC's field names when the snapshot uses exactly the league's field count; named fields come with #22.
  const fields =
    seen.length === league.fieldCount
      ? seen
      : Array.from({ length: league.fieldCount }, (_, index) => `Field ${index + 1}`);
  const constraints = await constraintsFor(databaseUrl, league.id, settings.targetWeek);
  const problem = parseSolveProblem({
    schemaVersion: "3",
    teams: teams.map((team) => ({ name: team.name, rating: team.rating })),
    fields,
    timeslots: league.timeslots,
    history: games
      .filter((game) => game.week < settings.targetWeek)
      .map((game) => ({
        week: game.week,
        field: game.field,
        timeslot: game.timeslot,
        teams: [names.get(game.homeTeamId) ?? game.homeTeamId, names.get(game.awayTeamId) ?? game.awayTeamId],
      })),
    targetWeek: settings.targetWeek,
    regularSeasonWeeks: league.seasonLength - playoffWeeks,
    ratingWindow: settings.ratingWindow,
    constraints,
    weights: settings.weights,
    settings: { timeLimitSeconds: settings.timeLimitSeconds, seed, singleThread: settings.singleThread },
  });
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO runs (league_id, snapshot_id, target_week, schema_version, problem, status)
     VALUES ($1, $2, $3, $4, $5, 'running') RETURNING id::text`,
    [league.id, snapshotId, settings.targetWeek, problem.schemaVersion, problem],
  );
  return rows[0]!.id;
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

export async function failRun(databaseUrl: string, runId: string, error: string) {
  await poolFor(databaseUrl).query(
    "UPDATE runs SET status = 'failed', error = $2, finished_at = now() WHERE id = $1 AND status = 'running'",
    [runId, error],
  );
}

const summaryColumns = `id::text, target_week AS "targetWeek", status, started_at AS "startedAt"`;

/** The league's Runs, newest first. */
export async function listRuns(databaseUrl: string, leagueId: string): Promise<RunSummary[]> {
  await failStaleRuns(databaseUrl, leagueId);
  const { rows } = await poolFor(databaseUrl).query<RunSummary>(
    `SELECT ${summaryColumns} FROM runs WHERE league_id = $1 ORDER BY id DESC`,
    [leagueId],
  );
  return rows;
}

/** The league's Runs for one week, oldest first, with each schedule's score; null for no schedule or none stored. */
export async function listWeekRuns(
  databaseUrl: string,
  leagueId: string,
  targetWeek: number,
): Promise<Array<RunSummary & { score: ScheduleScore | null }>> {
  const { rows } = await poolFor(databaseUrl).query<RunSummary & { score: ScheduleScore | null }>(
    `SELECT ${summaryColumns}, result->'score' AS score FROM runs WHERE league_id = $1 AND target_week = $2 ORDER BY id`,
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

async function failStaleRuns(databaseUrl: string, leagueId: string): Promise<void> {
  await poolFor(databaseUrl).query(
    `UPDATE runs SET status = 'failed', error = 'The run stopped without finishing.', finished_at = now()
     WHERE league_id = $1 AND status = 'running' AND started_at < now() - $2::interval`,
    [leagueId, staleAfter],
  );
}

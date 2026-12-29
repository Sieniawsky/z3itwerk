import {
  parseSimulateResult,
  parseSolveProblem,
  parseSolveResult,
  type MarginModel,
  type SimulateRequest,
  type SimulateResult,
  type SolveProblem,
  type SolveResult,
} from "@z3itwerk/schema";
import { defaultKFactor, fitBacktest, type BacktestFit, type FitGame } from "./backtest-fit";
import type { League } from "./leagues.server";
import { poolFor } from "./pool.server";
import { buildProblem, defaultTimeLimitSeconds, latestSnapshot, type Run } from "./runs.server";

export type BacktestStatus = "running" | "succeeded" | "failed";

export type BacktestEngine = {
  solve: (problem: SolveProblem) => Promise<SolveResult>;
  simulate: (request: SimulateRequest) => Promise<SimulateResult>;
};

export type BacktestSummary = {
  id: string;
  status: BacktestStatus;
  kFactor: number;
  marginModel: MarginModel;
  seed: number;
  /** Weeks simulated so far, of the Regular season's. */
  weeks: number;
  regularSeasonWeeks: number;
  error: string | null;
  startedAt: Date;
};

/** A single-seed Backtest's one Seed. */
const seed = 1;
/** Longer than a Regular season of 10-minute solves: a backtest still running after this has died. */
const staleAfter = "3 hours";

/** The K-factor and margin model fitted from the league's latest Sync snapshot; null before its first sync. */
export async function backtestFit(databaseUrl: string, leagueId: string): Promise<(BacktestFit & { snapshotId: string }) | null> {
  const snapshot = await latestSnapshot(databaseUrl, leagueId);
  if (!snapshot) return null;
  const pool = poolFor(databaseUrl);
  const { rows: teams } = await pool.query<{ tucId: string; rating: number }>(
    `SELECT tuc_team_id::text AS "tucId", rating FROM snapshot_teams WHERE snapshot_id = $1`,
    [snapshot.id],
  );
  const { rows: games } = await pool.query<FitGame>(
    `SELECT week, home_team_id::text AS "homeTeamId", away_team_id::text AS "awayTeamId", home_score AS "homeScore",
       away_score AS "awayScore", is_default AS "isDefault", home_rating_points AS "homeRatingPoints"
     FROM snapshot_games WHERE snapshot_id = $1`,
    [snapshot.id],
  );
  return { ...fitBacktest(teams, games), snapshotId: snapshot.id };
}

/** Reads the Backtest form's K-factor: blank means the fitted one, or the default when fitting failed. */
export function parseBacktestForm(form: FormData, fitted: number | null): { kFactor: number } | { error: string } {
  const value = String(form.get("kFactor") ?? "").trim();
  if (value === "") return { kFactor: fitted ?? defaultKFactor };
  const kFactor = Number(value);
  return /^\d+(\.\d+)?$/.test(value) && kFactor > 0 ? { kFactor } : { error: "The K-factor must be a positive number." };
}

/**
 * Records a running Backtest of the league's Regular season from its latest Sync snapshot: its teams at their week-1
 * Ratings, with no history and no Manual constraints. Returns null before the league's first sync.
 */
export async function createBacktest(databaseUrl: string, league: League, kFactor?: number): Promise<string | null> {
  const fit = await backtestFit(databaseUrl, league.id);
  if (!fit) return null;
  const pool = poolFor(databaseUrl);
  const { rows: teams } = await pool.query<{ tucId: string; name: string }>(
    `SELECT tuc_team_id::text AS "tucId", name FROM snapshot_teams WHERE snapshot_id = $1`,
    [fit.snapshotId],
  );
  const start = new Map(teams.map((team) => [team.name, fit.startRatings.get(team.tucId)]));
  const live = await buildProblem(databaseUrl, league, fit.snapshotId, {
    targetWeek: 1,
    ratingWindow: league.ratingWindow,
    timeLimitSeconds: defaultTimeLimitSeconds,
    singleThread: false,
    weights: league.weights,
  });
  const problem = parseSolveProblem({
    ...live,
    teams: live.teams.map((team) => ({ name: team.name, rating: start.get(team.name) ?? team.rating })),
    constraints: [],
  });
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO backtests (league_id, snapshot_id, k_factor, margin_model, seed, problem, status)
     VALUES ($1, $2, $3, $4, $5, $6, 'running') RETURNING id::text`,
    [league.id, fit.snapshotId, kFactor ?? fit.kFactor ?? defaultKFactor, fit.marginModel, seed, problem],
  );
  return rows[0]!.id;
}

/**
 * Runs the Backtest's next Week: solve on its simulated history, simulate the schedule's results, then record both.
 * Step Functions calls it once per Regular season week, in order; any failure marks the backtest failed, after which
 * further calls do nothing. Reports whether the backtest is done.
 */
export async function executeBacktestWeek(
  databaseUrl: string,
  backtestId: string,
  engine: BacktestEngine,
): Promise<{ done: boolean }> {
  const pool = poolFor(databaseUrl);
  const { rows } = await pool.query<{ problem: SolveProblem; kFactor: number; marginModel: MarginModel; seed: number }>(
    `SELECT problem, k_factor AS "kFactor", margin_model AS "marginModel", seed
     FROM backtests WHERE id = $1 AND status = 'running'`,
    [backtestId],
  );
  const backtest = rows[0];
  if (!backtest) return { done: true };
  const { rows: weeks } = await pool.query<{ simulated: SimulateResult }>(
    "SELECT simulated FROM backtest_weeks WHERE backtest_id = $1 ORDER BY week",
    [backtestId],
  );
  const week = weeks.length + 1;
  try {
    const problem = parseSolveProblem({
      ...backtest.problem,
      targetWeek: week,
      teams: weeks.at(-1)?.simulated.teams ?? backtest.problem.teams,
      history: weeks.flatMap(({ simulated }, index) =>
        simulated.results.map(({ field, timeslot, teams }) => ({ week: index + 1, field, timeslot, teams })),
      ),
    });
    const result = parseSolveResult(await engine.solve(problem));
    if (!("games" in result)) throw new Error(`Week ${week} has no valid schedule. These rules conflict: ${result.rules.join("; ")}.`);
    const simulated = parseSimulateResult(
      await engine.simulate({
        schemaVersion: "3",
        teams: problem.teams,
        games: result.games,
        kFactor: backtest.kFactor,
        marginModel: backtest.marginModel,
        // A different but reproducible draw each week.
        seed: backtest.seed * 1000 + week,
      }),
    );
    await pool.query(
      "INSERT INTO backtest_weeks (backtest_id, week, problem, result, simulated) VALUES ($1, $2, $3, $4, $5)",
      [backtestId, week, problem, result, simulated],
    );
  } catch (error) {
    await failBacktest(databaseUrl, backtestId, (error as Error).message);
    return { done: true };
  }
  if (week < backtest.problem.regularSeasonWeeks) return { done: false };
  await pool.query("UPDATE backtests SET status = 'succeeded', finished_at = now() WHERE id = $1 AND status = 'running'", [
    backtestId,
  ]);
  return { done: true };
}

export async function failBacktest(databaseUrl: string, backtestId: string, error: string): Promise<void> {
  await poolFor(databaseUrl).query(
    "UPDATE backtests SET status = 'failed', error = $2, finished_at = now() WHERE id = $1 AND status = 'running'",
    [backtestId, error],
  );
}

/** The league's Backtests, newest first. */
export async function listBacktests(databaseUrl: string, leagueId: string): Promise<BacktestSummary[]> {
  const pool = poolFor(databaseUrl);
  await pool.query(
    `UPDATE backtests SET status = 'failed', error = 'The backtest stopped without finishing.', finished_at = now()
     WHERE league_id = $1 AND status = 'running' AND started_at < now() - $2::interval`,
    [leagueId, staleAfter],
  );
  const { rows } = await pool.query<BacktestSummary>(
    `SELECT id::text, status, k_factor AS "kFactor", margin_model AS "marginModel", seed,
       (SELECT count(*)::int FROM backtest_weeks w WHERE w.backtest_id = b.id) AS weeks,
       (problem->>'regularSeasonWeeks')::int AS "regularSeasonWeeks", error, started_at AS "startedAt"
     FROM backtests b WHERE league_id = $1 ORDER BY id DESC`,
    [leagueId],
  );
  return rows;
}

/** One simulated Week, shaped as a Run so the Review page can show it; null if the backtest has no such week. */
export async function backtestWeek(databaseUrl: string, leagueId: string, backtestId: string, week: string): Promise<Run | null> {
  if (!/^\d+$/.test(backtestId) || !/^\d+$/.test(week)) return null;
  const { rows } = await poolFor(databaseUrl).query<Run>(
    `SELECT w.week::text AS id, w.week AS "targetWeek", 'succeeded' AS status, b.started_at AS "startedAt",
       NULL AS "parentId", b.snapshot_id::text AS "snapshotId", w.problem->>'schemaVersion' AS "schemaVersion",
       w.problem, w.result, NULL AS error
     FROM backtest_weeks w JOIN backtests b ON b.id = w.backtest_id
     WHERE b.league_id = $1 AND b.id = $2 AND w.week = $3`,
    [leagueId, backtestId, week],
  );
  return rows[0] ?? null;
}

/** The Backtest's simulated Weeks in order, with its week-1 problem; null if the league has no such backtest. */
export async function backtestSeason(
  databaseUrl: string,
  leagueId: string,
  backtestId: string,
): Promise<{ problem: SolveProblem; weeks: SimulateResult[] } | null> {
  if (!/^\d+$/.test(backtestId)) return null;
  const pool = poolFor(databaseUrl);
  const { rows } = await pool.query<{ problem: SolveProblem }>(
    "SELECT problem FROM backtests WHERE league_id = $1 AND id = $2",
    [leagueId, backtestId],
  );
  if (!rows[0]) return null;
  const { rows: weeks } = await pool.query<{ simulated: SimulateResult }>(
    "SELECT simulated FROM backtest_weeks WHERE backtest_id = $1 ORDER BY week",
    [backtestId],
  );
  return { problem: rows[0].problem, weeks: weeks.map((week) => week.simulated) };
}

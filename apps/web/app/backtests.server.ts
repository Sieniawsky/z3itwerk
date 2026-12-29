import {
  parseSimulateResult,
  parseSolveProblem,
  parseSolveResult,
  type MarginModel,
  type ScheduleScore,
  type ScoreRequest,
  type ScoreResult,
  type SimulateRequest,
  type SimulateResult,
  type SolveProblem,
  type SolveResult,
} from "@z3itwerk/schema";
import { defaultKFactor, defaultSeeds, fitBacktest, maxSeeds, type BacktestFit, type FitGame } from "./backtest-fit";
import { metrics, percentile, seasonMetrics, spread, type Metric, type SeasonWeek, type Spread } from "./backtest-report";
import type { League } from "./leagues.server";
import { poolFor } from "./pool.server";
import { buildProblem, defaultTimeLimitSeconds, latestSnapshot, playoffWeeks, tucWeek, type Run } from "./runs.server";

export type BacktestStatus = "running" | "succeeded" | "failed";

export type BacktestEngine = {
  solve: (problem: SolveProblem) => Promise<SolveResult>;
  simulate: (request: SimulateRequest) => Promise<SimulateResult>;
};

export type SeedProgress = {
  seed: number;
  status: BacktestStatus;
  /** Weeks simulated so far, of the Regular season's. */
  weeks: number;
  error: string | null;
};

export type BacktestSummary = {
  id: string;
  /** Running while any Seed runs; then succeeded if any Seed did, else failed. */
  status: BacktestStatus;
  kFactor: number;
  marginModel: MarginModel;
  regularSeasonWeeks: number;
  startedAt: Date;
  seeds: SeedProgress[];
};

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

/**
 * Reads the Backtest form's K-factor and Seed count: a blank K-factor means the fitted one, or the default when fitting
 * failed; a blank seed count means the default.
 */
export function parseBacktestForm(
  form: FormData,
  fitted: number | null,
): { kFactor: number; seeds: number } | { error: string } {
  const value = String(form.get("kFactor") ?? "").trim();
  const kFactor = value === "" ? (fitted ?? defaultKFactor) : Number(value);
  if (value !== "" && !(/^\d+(\.\d+)?$/.test(value) && kFactor > 0)) return { error: "The K-factor must be a positive number." };
  const count = String(form.get("seeds") ?? "").trim();
  const seeds = count === "" ? defaultSeeds : Number(count);
  if (!/^\d*$/.test(count) || seeds < 1 || seeds > maxSeeds) {
    return { error: `The seed count must be a whole number from 1 to ${maxSeeds}.` };
  }
  return { kFactor, seeds };
}

/**
 * Records a running Backtest of the league's Regular season from its latest Sync snapshot: its teams at their week-1
 * Ratings, with no history and no Manual constraints. Returns null before the league's first sync.
 */
export async function createBacktest(
  databaseUrl: string,
  league: League,
  kFactor?: number,
  seeds = defaultSeeds,
): Promise<string | null> {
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
    // So a re-run with the same seeds solves the same schedules (ADR-0006), unless a solve stops at its time limit.
    singleThread: true,
    weights: league.weights,
  });
  const problem = parseSolveProblem({
    ...live,
    teams: live.teams.map((team) => ({ name: team.name, rating: start.get(team.name) ?? team.rating })),
    constraints: [],
  });
  const { rows } = await pool.query<{ id: string }>(
    // Seeds 1 to n, so a backtest with the same count and inputs draws the same Simulated results.
    `WITH backtest AS (
       INSERT INTO backtests (league_id, snapshot_id, k_factor, margin_model, problem)
       VALUES ($1, $2, $3, $4, $5) RETURNING id
     ), seeds AS (
       INSERT INTO backtest_seeds (backtest_id, seed, status)
       SELECT id, generate_series(1, $6::int), 'running' FROM backtest
     )
     SELECT id::text FROM backtest`,
    [league.id, fit.snapshotId, kFactor ?? fit.kFactor ?? defaultKFactor, fit.marginModel, problem, seeds],
  );
  return rows[0]!.id;
}

/**
 * Runs the Seed's next Week: solve on its simulated history, simulate the schedule's results, then record both.
 * Step Functions calls it once per Regular season week, in order, for each seed in parallel; any failure marks that
 * seed failed, after which further calls for it do nothing. Reports whether the seed is done.
 */
export async function executeBacktestWeek(
  databaseUrl: string,
  backtestId: string,
  seed: number,
  engine: BacktestEngine,
): Promise<{ done: boolean }> {
  const pool = poolFor(databaseUrl);
  const { rows } = await pool.query<{ problem: SolveProblem; kFactor: number; marginModel: MarginModel }>(
    `SELECT problem, k_factor AS "kFactor", margin_model AS "marginModel"
     FROM backtests b JOIN backtest_seeds s ON s.backtest_id = b.id
     WHERE b.id = $1 AND s.seed = $2 AND s.status = 'running'`,
    [backtestId, seed],
  );
  const backtest = rows[0];
  if (!backtest) return { done: true };
  const { rows: weeks } = await pool.query<{ simulated: SimulateResult }>(
    "SELECT simulated FROM backtest_weeks WHERE backtest_id = $1 AND seed = $2 ORDER BY week",
    [backtestId, seed],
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
        seed: seed * 1000 + week,
      }),
    );
    await pool.query(
      "INSERT INTO backtest_weeks (backtest_id, seed, week, problem, result, simulated) VALUES ($1, $2, $3, $4, $5, $6)",
      [backtestId, seed, week, problem, result, simulated],
    );
  } catch (error) {
    await failBacktest(databaseUrl, backtestId, (error as Error).message, seed);
    return { done: true };
  }
  if (week < backtest.problem.regularSeasonWeeks) return { done: false };
  await pool.query(
    `UPDATE backtest_seeds SET status = 'succeeded', finished_at = now()
     WHERE backtest_id = $1 AND seed = $2 AND status = 'running'`,
    [backtestId, seed],
  );
  return { done: true };
}

/** Marks the running Seed failed, or every running seed of the backtest when no seed is given. */
export async function failBacktest(databaseUrl: string, backtestId: string, error: string, seed?: number): Promise<void> {
  await poolFor(databaseUrl).query(
    `UPDATE backtest_seeds SET status = 'failed', error = $2, finished_at = now()
     WHERE backtest_id = $1 AND ($3::int IS NULL OR seed = $3) AND status = 'running'`,
    [backtestId, error, seed ?? null],
  );
}

/** The league's Backtests, newest first. */
export async function listBacktests(databaseUrl: string, leagueId: string): Promise<BacktestSummary[]> {
  const pool = poolFor(databaseUrl);
  await pool.query(
    `UPDATE backtest_seeds s SET status = 'failed', error = 'The backtest stopped without finishing.', finished_at = now()
     FROM backtests b
     WHERE b.id = s.backtest_id AND b.league_id = $1 AND s.status = 'running' AND b.started_at < now() - $2::interval`,
    [leagueId, staleAfter],
  );
  const { rows } = await pool.query<Omit<BacktestSummary, "status">>(
    `SELECT id::text, k_factor AS "kFactor", margin_model AS "marginModel",
       (problem->>'regularSeasonWeeks')::int AS "regularSeasonWeeks", started_at AS "startedAt",
       (SELECT json_agg(json_build_object('seed', s.seed, 'status', s.status, 'error', s.error,
          'weeks', (SELECT count(*)::int FROM backtest_weeks w WHERE w.backtest_id = s.backtest_id AND w.seed = s.seed))
          ORDER BY s.seed)
        FROM backtest_seeds s WHERE s.backtest_id = b.id) AS seeds
     FROM backtests b WHERE league_id = $1 ORDER BY b.id DESC`,
    [leagueId],
  );
  return rows.map((row) => ({ ...row, status: overallStatus(row.seeds) }));
}

function overallStatus(seeds: SeedProgress[]): BacktestStatus {
  if (seeds.some((seed) => seed.status === "running")) return "running";
  return seeds.some((seed) => seed.status === "succeeded") ? "succeeded" : "failed";
}

/** One Seed's simulated Week, shaped as a Run so the Review page can show it; null if the backtest has no such week. */
export async function backtestWeek(
  databaseUrl: string,
  leagueId: string,
  backtestId: string,
  seed: string,
  week: string,
): Promise<Run | null> {
  if (![backtestId, seed, week].every((value) => /^\d+$/.test(value))) return null;
  const { rows } = await poolFor(databaseUrl).query<Run>(
    `SELECT w.week::text AS id, w.week AS "targetWeek", 'succeeded' AS status, b.started_at AS "startedAt",
       NULL AS "parentId", b.snapshot_id::text AS "snapshotId", w.problem->>'schemaVersion' AS "schemaVersion",
       w.problem, w.result, NULL AS error
     FROM backtest_weeks w JOIN backtests b ON b.id = w.backtest_id
     WHERE b.league_id = $1 AND b.id = $2 AND w.seed = $3 AND w.week = $4`,
    [leagueId, backtestId, seed, week],
  );
  return rows[0] ?? null;
}

/** The Seed's simulated Weeks in order, with the backtest's week-1 problem; null if the league has no such seed. */
export async function backtestSeason(
  databaseUrl: string,
  leagueId: string,
  backtestId: string,
  seed: string,
): Promise<{ problem: SolveProblem; weeks: SimulateResult[] } | null> {
  if (!/^\d+$/.test(backtestId) || !/^\d+$/.test(seed)) return null;
  const pool = poolFor(databaseUrl);
  const { rows } = await pool.query<{ problem: SolveProblem }>(
    `SELECT problem FROM backtests b JOIN backtest_seeds s ON s.backtest_id = b.id
     WHERE b.league_id = $1 AND b.id = $2 AND s.seed = $3`,
    [leagueId, backtestId, seed],
  );
  if (!rows[0]) return null;
  const { rows: weeks } = await pool.query<{ simulated: SimulateResult }>(
    "SELECT simulated FROM backtest_weeks WHERE backtest_id = $1 AND seed = $2 ORDER BY week",
    [backtestId, seed],
  );
  return { problem: rows[0].problem, weeks: weeks.map((week) => week.simulated) };
}

export type BacktestReport = {
  backtest: BacktestSummary;
  /** Succeeded Seeds, which the report covers; failed and running seeds are left out. */
  seedsCounted: number;
  rows: Array<{ metric: Metric | "weeklyScore"; label: string; seeds: Spread | null; real: number | null }>;
  /** The score threshold this backtest suggests: the 25th percentile of its weekly Schedule scores; null without any. */
  suggestedThreshold: number | null;
};

/** The percentile of a backtest's weekly Schedule scores that it suggests as the league's score threshold. */
const thresholdPercentile = 25;

/**
 * Each metric's mean and spread across the Backtest's succeeded Seeds, next to the real TUC Regular season's value from
 * the league's latest Sync snapshot, scored by the same score operation. The last row spreads every weekly Schedule
 * score of every succeeded seed. Null if the league has no such backtest.
 */
export async function backtestReport(
  databaseUrl: string,
  league: League,
  backtestId: string,
  score: (request: ScoreRequest) => Promise<ScoreResult>,
): Promise<BacktestReport | null> {
  const backtest = (await listBacktests(databaseUrl, league.id)).find((candidate) => candidate.id === backtestId);
  if (!backtest) return null;
  const pool = poolFor(databaseUrl);
  const { rows } = await pool.query<{ seed: number; result: SolveResult & { score: ScheduleScore }; simulated: SimulateResult }>(
    `SELECT w.seed, w.result, w.simulated FROM backtest_weeks w
     JOIN backtest_seeds s ON s.backtest_id = w.backtest_id AND s.seed = w.seed
     WHERE w.backtest_id = $1 AND s.status = 'succeeded' ORDER BY w.seed, w.week`,
    [backtestId],
  );
  const seasons = new Map<number, SeasonWeek[]>();
  for (const row of rows) {
    seasons.set(row.seed, [...(seasons.get(row.seed) ?? []), { score: row.result.score, games: row.simulated.results }]);
  }
  const weeklyScores = rows.map((row) => row.result.score.value);
  const simulated = [...seasons.values()].map((weeks) => seasonMetrics(weeks, league.blowoutThreshold));
  const real = seasonMetrics(await realSeason(databaseUrl, league, score), league.blowoutThreshold);
  return {
    backtest,
    seedsCounted: seasons.size,
    rows: [
      ...metrics.map(([metric, label]) => ({
        metric,
        label,
        seeds: spread(simulated.flatMap((values) => (values[metric] === null ? [] : [values[metric]]))),
        real: real[metric],
      })),
      {
        metric: "weeklyScore" as const,
        label: "Weekly schedule score",
        seeds: spread(weeklyScores),
        real: real.scheduleScore,
      },
    ],
    suggestedThreshold: percentile(weeklyScores, thresholdPercentile),
  };
}

/**
 * The real TUC Regular season from the league's latest Sync snapshot, each week scored as the Review page scores it.
 * Cancelled games are left out of its games, but a week lost to them is still scored.
 */
async function realSeason(
  databaseUrl: string,
  league: League,
  score: (request: ScoreRequest) => Promise<ScoreResult>,
): Promise<SeasonWeek[]> {
  const snapshot = await latestSnapshot(databaseUrl, league.id);
  if (!snapshot) return [];
  const { rows: games } = await poolFor(databaseUrl).query<SeasonWeek["games"][number] & { week: number; cancelled: boolean }>(
    `SELECT week, timeslot, json_build_array(home_team_id::text, away_team_id::text) AS teams,
       CASE WHEN is_default THEN NULL ELSE home_score - away_score END AS margin, cancelled
     FROM snapshot_games WHERE snapshot_id = $1 AND week <= $2 ORDER BY week`,
    [snapshot.id, league.seasonLength - playoffWeeks],
  );
  const weeks = [...new Set(games.map((game) => game.week))];
  return Promise.all(
    weeks.map(async (week) => ({
      score: (await tucWeek(databaseUrl, league, week, score))?.result?.score ?? null,
      games: games.filter((game) => game.week === week && !game.cancelled),
    })),
  );
}

export type SuggestedThreshold = { value: number; backtestId: string; leagueId: string; leagueName: string | null };

/**
 * The score threshold suggested for an Active league: the 25th percentile of weekly Schedule scores across the
 * succeeded Seeds of the latest finished Backtest of a Past league at the same night (weekday of play) and venue (a Field
 * in common). Null without one.
 */
export async function suggestThreshold(databaseUrl: string, leagueId: string): Promise<SuggestedThreshold | null> {
  const pool = poolFor(databaseUrl);
  const { rows } = await pool.query<Omit<SuggestedThreshold, "value">>(
    `WITH mine AS (SELECT max(id) AS id FROM sync_snapshots WHERE league_id = $1)
     SELECT b.id::text AS "backtestId", b.league_id::text AS "leagueId",
       (SELECT league_name FROM sync_snapshots WHERE id = b.snapshot_id) AS "leagueName"
     FROM backtests b JOIN leagues l ON l.id = b.league_id AND l.past, mine
     -- Finished, so the suggestion doesn't move as each seed of a running backtest finishes.
     WHERE NOT EXISTS (SELECT 1 FROM backtest_seeds s WHERE s.backtest_id = b.id AND s.status = 'running')
       AND EXISTS (SELECT 1 FROM backtest_seeds s WHERE s.backtest_id = b.id AND s.status = 'succeeded')
       AND EXISTS (
         SELECT 1 FROM snapshot_games theirs JOIN snapshot_games ours
           ON extract(isodow FROM ours.date) = extract(isodow FROM theirs.date)
         WHERE theirs.snapshot_id = b.snapshot_id AND ours.snapshot_id = mine.id)
       AND EXISTS (
         SELECT 1 FROM snapshot_fields theirs JOIN snapshot_fields ours ON ours.name = theirs.name
         WHERE theirs.snapshot_id = b.snapshot_id AND ours.snapshot_id = mine.id)
     ORDER BY b.id DESC LIMIT 1`,
    [leagueId],
  );
  const source = rows[0];
  if (!source) return null;
  const { rows: scores } = await pool.query<{ value: number }>(
    `SELECT (w.result->'score'->>'value')::float AS value FROM backtest_weeks w
     JOIN backtest_seeds s ON s.backtest_id = w.backtest_id AND s.seed = w.seed
     WHERE w.backtest_id = $1 AND s.status = 'succeeded'`,
    [source.backtestId],
  );
  // A succeeded seed has every Regular season week stored, so there are scores.
  return { ...source, value: percentile(scores.map((score) => score.value), thresholdPercentile)! };
}

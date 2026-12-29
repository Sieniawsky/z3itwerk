import type { ScheduleScore } from "@z3itwerk/schema";
import { subScores } from "./soft-goals";

/** One Week of a season, simulated or real: its Schedule score, if scored, and its games' margins (null for no score). */
export type SeasonWeek = {
  score: ScheduleScore | null;
  games: Array<{ timeslot: string; teams: string[]; margin: number | null }>;
};

/** The metrics a Backtest report compares, in the order it shows them. */
export const metrics = [
  ["scheduleScore", "Schedule score"],
  ...subScores,
  ["blowoutRate", "Blowout rate"],
  ["rematchGames", "Rematch games"],
  ["elevenPmSpread", "11pm spread"],
] as const;

export type Metric = (typeof metrics)[number][0];

export type Spread = { mean: number; sd: number; min: number; max: number };

/** A season's metrics: weekly scores averaged, and fairness counted over all its games; null without data. */
export function seasonMetrics(weeks: SeasonWeek[], blowoutThreshold: number): Record<Metric, number | null> {
  const scores = weeks.flatMap((week) => (week.score ? [week.score] : []));
  const games = weeks.flatMap((week) => week.games);
  const margins = games.flatMap((game) => (game.margin === null ? [] : [Math.abs(game.margin)]));
  const seen = new Set<string>();
  let rematchGames = 0;
  const late = new Map<string, number>();
  for (const game of games) {
    const key = [...game.teams].sort().join("\n");
    if (seen.has(key)) rematchGames++;
    seen.add(key);
    for (const team of game.teams) late.set(team, (late.get(team) ?? 0) + (game.timeslot === "23:00" ? 1 : 0));
  }
  return {
    scheduleScore: spread(scores.map((score) => score.value))?.mean ?? null,
    ...(Object.fromEntries(
      subScores.map(([key]) => [key, spread(scores.map((score) => score.subScores[key]))?.mean ?? null]),
    ) as Record<(typeof subScores)[number][0], number | null>),
    blowoutRate: margins.length ? margins.filter((margin) => margin >= blowoutThreshold).length / margins.length : null,
    rematchGames: games.length ? rematchGames : null,
    elevenPmSpread: late.size ? Math.max(...late.values()) - Math.min(...late.values()) : null,
  };
}

/** Mean, sample standard deviation and range; null for no values. */
export function spread(values: number[]): Spread | null {
  if (!values.length) return null;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const squares = values.reduce((sum, value) => sum + (value - mean) ** 2, 0);
  return {
    mean,
    sd: values.length > 1 ? Math.sqrt(squares / (values.length - 1)) : 0,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

/** The p-th percentile (0–100), interpolating linearly between the closest ranks; null for no values. */
export function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = (p / 100) * (sorted.length - 1);
  const below = Math.floor(rank);
  const above = Math.min(below + 1, sorted.length - 1);
  return sorted[below]! + (sorted[above]! - sorted[below]!) * (rank - below);
}

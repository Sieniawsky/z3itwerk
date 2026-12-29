import type { MarginModel } from "@z3itwerk/schema";

/** A Past league's game as its Sync snapshot holds it; teams are identified by their TUC ids. */
export type FitGame = {
  week: number;
  homeTeamId: string;
  awayTeamId: string;
  homeScore: number | null;
  awayScore: number | null;
  isDefault: boolean | null;
  homeRatingPoints: number | null;
};

export type BacktestFit = {
  /** Least squares fit of TUC's rating points to K × (score − expected score); null when it can't be fitted. */
  kFactor: number | null;
  marginModel: MarginModel;
  /** Each team's Rating before week 1: its Rating now less every game's rating points. */
  startRatings: Map<string, number>;
};

export const defaultKFactor = 32;
export const defaultSeeds = 5;
export const maxSeeds = 20;
/** shortcut: a guess at a typical indoor margin, used when a league has under 3 decisive games; tune it from real leagues. */
export const defaultMarginModel: MarginModel = { intercept: 5, slope: 0, sd: 3 };

const expected = (rating: number, opponent: number) => 1 / (1 + 10 ** ((opponent - rating) / 400));

/** Fits a Backtest's Elo K-factor and margin model from a Past league's real games (ADR-0007). */
export function fitBacktest(teams: Array<{ tucId: string; rating: number }>, games: FitGame[]): BacktestFit {
  const pointed = games.filter((game) => game.homeRatingPoints !== null);
  const pointsBefore = (team: string, week = Infinity) =>
    pointed
      .filter((game) => game.week < week)
      .reduce(
        (sum, game) =>
          sum + (game.homeTeamId === team ? game.homeRatingPoints! : game.awayTeamId === team ? -game.homeRatingPoints! : 0),
        0,
      );
  const startRatings = new Map(teams.map((team) => [team.tucId, team.rating - pointsBefore(team.tucId)]));
  const ratingAt = (team: string, week: number) => (startRatings.get(team) ?? 0) + pointsBefore(team, week);
  const scored = games.filter((game) => game.homeScore !== null && game.awayScore !== null && !game.isDefault);

  let [xy, xx] = [0, 0];
  for (const game of scored.filter((game) => game.homeRatingPoints !== null)) {
    const actual = game.homeScore! > game.awayScore! ? 1 : game.homeScore === game.awayScore ? 0.5 : 0;
    const x = actual - expected(ratingAt(game.homeTeamId, game.week), ratingAt(game.awayTeamId, game.week));
    xy += x * game.homeRatingPoints!;
    xx += x * x;
  }
  const k = xy / xx;
  const kFactor = Number.isFinite(k) && k > 0 ? Math.round(k * 10) / 10 : null;

  // The winner's margin against the winner's Rating lead, over decisive games.
  const points = scored
    .filter((game) => game.homeScore !== game.awayScore)
    .map((game) => {
      const gap = ratingAt(game.homeTeamId, game.week) - ratingAt(game.awayTeamId, game.week);
      const margin = game.homeScore! - game.awayScore!;
      return margin > 0 ? { gap, margin } : { gap: -gap, margin: -margin };
    });
  return { kFactor, marginModel: fitLine(points) ?? defaultMarginModel, startRatings };
}

function fitLine(points: Array<{ gap: number; margin: number }>): MarginModel | null {
  const n = points.length;
  if (n < 3) return null;
  const meanGap = points.reduce((sum, point) => sum + point.gap, 0) / n;
  const meanMargin = points.reduce((sum, point) => sum + point.margin, 0) / n;
  const spread = points.reduce((sum, point) => sum + (point.gap - meanGap) ** 2, 0);
  const slope = spread ? points.reduce((sum, point) => sum + (point.gap - meanGap) * (point.margin - meanMargin), 0) / spread : 0;
  const intercept = meanMargin - slope * meanGap;
  const residuals = points.reduce((sum, point) => sum + (point.margin - intercept - slope * point.gap) ** 2, 0);
  return { intercept, slope, sd: Math.sqrt(residuals / (n - 2)) };
}

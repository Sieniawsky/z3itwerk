import { poolFor } from "./pool.server";

export type RatingPoint = { week: number; rating: number };

export type TeamFairness = {
  tucId: string;
  name: string;
  rating: number;
  timeslots: Record<string, number>;
  fields: Record<string, number>;
  /** Opponents met more than once this season. */
  rematches: Array<{ opponent: string; games: number }>;
  blowouts: number;
  /** Games with a score, defaults excluded: the denominator of the blowout rate. */
  scoredGames: number;
  /** Rating after each week with scores; week 0 is the starting rating. */
  history: RatingPoint[];
  /** Rebuilt from rating points, unless one of the team's scored games has none. */
  historySource: "rating points" | "sync snapshots";
};

export type Fairness = {
  leagueName: string;
  teams: TeamFairness[];
};

type Game = {
  week: number;
  timeslot: string;
  field: string;
  homeTeamId: string;
  awayTeamId: string;
  homeScore: number | null;
  awayScore: number | null;
  isDefault: boolean | null;
  homeRatingPoints: number | null;
};

/** Fairness of the season so far, read from the league's latest Sync snapshot; null before its first sync. */
export async function fairness(
  databaseUrl: string,
  leagueId: string,
  blowoutThreshold: number,
): Promise<Fairness | null> {
  const pool = poolFor(databaseUrl);
  const latest = await pool.query<{ id: string; leagueName: string }>(
    `SELECT id::text, league_name AS "leagueName" FROM sync_snapshots
     WHERE league_id = $1 ORDER BY id DESC LIMIT 1`,
    [leagueId],
  );
  const snapshot = latest.rows[0];
  if (!snapshot) return null;
  const { rows: teams } = await pool.query<{ tucId: string; name: string; rating: number }>(
    `SELECT tuc_team_id::text AS "tucId", name, rating FROM snapshot_teams WHERE snapshot_id = $1 ORDER BY name`,
    [snapshot.id],
  );
  const { rows: games } = await pool.query<Game>(
    `SELECT week, timeslot, field, home_team_id::text AS "homeTeamId", away_team_id::text AS "awayTeamId",
       home_score AS "homeScore", away_score AS "awayScore", is_default AS "isDefault",
       home_rating_points AS "homeRatingPoints"
     FROM snapshot_games WHERE snapshot_id = $1 ORDER BY week, timeslot, field`,
    [snapshot.id],
  );

  const scored = games.filter((game) => game.homeScore !== null && !game.isDefault);
  // TUC gives no rating points for defaults, so only scored games can be missing them.
  const lacksPoints = new Set(
    scored.filter((game) => game.homeRatingPoints === null).flatMap((game) => [game.homeTeamId, game.awayTeamId]),
  );
  const fromPoints = historyFromPoints(teams, games);
  const fromSnapshots = lacksPoints.size ? await historyFromSnapshots(databaseUrl, leagueId) : new Map();
  const names = new Map(teams.map((team) => [team.tucId, team.name]));

  return {
    leagueName: snapshot.leagueName,
    teams: teams.map((team) => {
      const own = games.filter((game) => game.homeTeamId === team.tucId || game.awayTeamId === team.tucId);
      const opponents = tally(own.map((game) => (game.homeTeamId === team.tucId ? game.awayTeamId : game.homeTeamId)));
      const ownScored = own.filter((game) => scored.includes(game));
      const fallback = lacksPoints.has(team.tucId);
      return {
        ...team,
        timeslots: tally(own.map((game) => game.timeslot)),
        fields: tally(own.map((game) => game.field)),
        rematches: Object.entries(opponents)
          .filter(([, count]) => count > 1)
          .map(([id, count]) => ({ opponent: names.get(id) ?? id, games: count })),
        blowouts: ownScored.filter((game) => Math.abs(game.homeScore! - game.awayScore!) >= blowoutThreshold).length,
        scoredGames: ownScored.length,
        history: (fallback ? fromSnapshots : fromPoints).get(team.tucId) ?? [],
        historySource: fallback ? "sync snapshots" : "rating points",
      };
    }),
  };
}

function tally(values: string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const value of values) counts[value] = (counts[value] ?? 0) + 1;
  return counts;
}

/** Starting rating = current rating − Σ rating points, then forward week by week. Away points are −home points. */
function historyFromPoints(teams: Array<{ tucId: string; rating: number }>, games: Game[]) {
  const weeks = [...new Set(games.filter((game) => game.homeRatingPoints !== null).map((game) => game.week))].sort(
    (a, b) => a - b,
  );
  const history = new Map<string, RatingPoint[]>();
  for (const team of teams) {
    const points = (week?: number) =>
      games
        .filter((game) => game.homeRatingPoints !== null && (week === undefined || game.week === week))
        .reduce((sum, game) => {
          if (game.homeTeamId === team.tucId) return sum + game.homeRatingPoints!;
          if (game.awayTeamId === team.tucId) return sum - game.homeRatingPoints!;
          return sum;
        }, 0);
    let rating = team.rating - points();
    const series = [{ week: 0, rating }];
    for (const week of weeks) {
      rating += points(week);
      series.push({ week, rating });
    }
    history.set(team.tucId, series);
  }
  return history;
}

/** Each team's Rating as captured by the latest Sync after each week, labelled by its last scored week. */
async function historyFromSnapshots(databaseUrl: string, leagueId: string) {
  const { rows } = await poolFor(databaseUrl).query<{ tucId: string; week: number; rating: number }>(
    `SELECT DISTINCT ON (t.tuc_team_id, w.week) t.tuc_team_id::text AS "tucId", w.week, t.rating
     FROM sync_snapshots s
     CROSS JOIN LATERAL (SELECT coalesce(max(week), 0) AS week FROM snapshot_games g
                         WHERE g.snapshot_id = s.id AND g.home_score IS NOT NULL) w
     JOIN snapshot_teams t ON t.snapshot_id = s.id
     WHERE s.league_id = $1
     ORDER BY t.tuc_team_id, w.week, s.id DESC`,
    [leagueId],
  );
  const history = new Map<string, RatingPoint[]>();
  for (const row of rows) history.set(row.tucId, [...(history.get(row.tucId) ?? []), { week: row.week, rating: row.rating }]);
  return history;
}

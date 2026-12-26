import type { Weights } from "@z3itwerk/schema";
import { leagueIdFromUrl } from "@z3itwerk/scraper";
import { leagueDefaults } from "./league-defaults";
import { poolFor } from "./pool.server";

export type LeagueConfig = {
  tucUrl: string;
  teamCount: number;
  fieldCount: number;
  timeslots: string[];
  seasonLength: number;
  blowoutThreshold: number;
  ratingWindow: number;
  /** A Past league can be viewed but never scheduled. */
  past: boolean;
};

export type League = LeagueConfig & {
  id: string;
  /** Default Soft goal weights, which seed the Generate page's sliders. */
  weights: Weights;
  /** From the latest Sync snapshot; null before the first. */
  name: string | null;
};

/** Reads the add-league form, filling in the defaults for blank fields. */
export function parseLeagueForm(form: FormData): LeagueConfig | { error: string } {
  const text = (name: string) => String(form.get(name) ?? "").trim();
  const whole = (name: string, fallback?: number) => {
    const value = text(name);
    if (value === "" && fallback !== undefined) return fallback;
    return /^\d+$/.test(value) && Number(value) > 0 ? Number(value) : null;
  };

  const tucUrl = text("tucUrl");
  if (!leagueIdFromUrl(tucUrl)) {
    return { error: "Paste a TUC league URL like https://www.tuc.org/zuluru/leagues/view?league=932." };
  }
  const seasonLength = whole("seasonLength");
  if (seasonLength === null) return { error: "Season length must be a whole number of weeks." };
  const teamCount = whole("teamCount", leagueDefaults.teamCount);
  const fieldCount = whole("fieldCount", leagueDefaults.fieldCount);
  const blowoutThreshold = whole("blowoutThreshold", leagueDefaults.blowoutThreshold);
  const ratingWindow = whole("ratingWindow", leagueDefaults.ratingWindow);
  if (teamCount === null || fieldCount === null || blowoutThreshold === null || ratingWindow === null) {
    return { error: "Team count, fields, blowout threshold and rating window must be whole numbers." };
  }
  const timeslots = text("timeslots")
    ? text("timeslots").split(",").map((slot) => slot.trim())
    : [...leagueDefaults.timeslots];
  if (!timeslots.every((slot) => /^([01]\d|2[0-3]):[0-5]\d$/.test(slot))) {
    return { error: "Timeslots must be 24-hour start times separated by commas, like 19:00, 20:00." };
  }
  const slots = fieldCount * timeslots.length;
  if (teamCount !== 2 * slots) {
    return {
      error: `${teamCount} teams cannot fill ${fieldCount} fields × ${timeslots.length} timeslots: a league needs exactly ${2 * slots} teams.`,
    };
  }
  const past = form.get("past") !== null;
  return { tucUrl, teamCount, fieldCount, timeslots, seasonLength, blowoutThreshold, ratingWindow, past };
}

const columns = `id::text, tuc_url AS "tucUrl", team_count AS "teamCount", field_count AS "fieldCount",
  timeslots, season_length AS "seasonLength", blowout_threshold AS "blowoutThreshold",
  rating_window AS "ratingWindow", past, weights,
  (SELECT league_name FROM sync_snapshots s WHERE s.league_id = leagues.id ORDER BY s.id DESC LIMIT 1) AS name`;

/** Stores a league, or returns null when one with the same TUC URL exists. */
export async function addLeague(databaseUrl: string, config: LeagueConfig): Promise<string | null> {
  const { rows } = await poolFor(databaseUrl).query<{ id: string }>(
    `INSERT INTO leagues (tuc_url, team_count, field_count, timeslots, season_length, blowout_threshold, rating_window, past)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (tuc_url) DO NOTHING
     RETURNING id::text`,
    [
      config.tucUrl,
      config.teamCount,
      config.fieldCount,
      config.timeslots,
      config.seasonLength,
      config.blowoutThreshold,
      config.ratingWindow,
      config.past,
    ],
  );
  return rows[0]?.id ?? null;
}

export async function listLeagues(databaseUrl: string): Promise<League[]> {
  const { rows } = await poolFor(databaseUrl).query<League>(`SELECT ${columns} FROM leagues ORDER BY id`);
  return rows;
}

export async function findLeague(databaseUrl: string, id: string): Promise<League | null> {
  if (!/^\d+$/.test(id)) return null;
  const { rows } = await poolFor(databaseUrl).query<League>(`SELECT ${columns} FROM leagues WHERE id = $1`, [id]);
  return rows[0] ?? null;
}

export async function markPast(databaseUrl: string, id: string): Promise<void> {
  await poolFor(databaseUrl).query("UPDATE leagues SET past = true WHERE id = $1", [id]);
}

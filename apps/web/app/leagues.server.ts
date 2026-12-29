import type { PlayoffPin, Weights } from "@z3itwerk/schema";
import { leagueIdFromUrl } from "@z3itwerk/scraper";
import { leagueDefaults } from "./league-defaults";
import { ordinal } from "./ordinal";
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
  /** Placement games of the final Playoff week fixed to a Field and Timeslot, in placement order. */
  playoffPins: PlayoffPin[];
  /** The Schedule score below which a Run batch's best is flagged in its email; null for none. */
  scoreThreshold: number | null;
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
  rating_window AS "ratingWindow", past, weights, playoff_pins AS "playoffPins",
  score_threshold AS "scoreThreshold",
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
  const { rows } = await poolFor(databaseUrl).query<League>(`SELECT ${columns} FROM leagues ORDER BY leagues.id`);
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

/** The Fields of the league's latest Sync snapshot, in name order; none before the first Sync. */
export async function leagueFields(databaseUrl: string, leagueId: string): Promise<Array<{ tucId: string; name: string }>> {
  const { rows } = await poolFor(databaseUrl).query<{ tucId: string; name: string }>(
    `SELECT tuc_field_id::text AS "tucId", name FROM snapshot_fields
     WHERE snapshot_id = (SELECT max(id) FROM sync_snapshots WHERE league_id = $1) ORDER BY name`,
    [leagueId],
  );
  return rows;
}

/**
 * Reads the Playoff pins form: one row per pin, as parallel `placement`, `field` and `timeslot` inputs, skipping
 * blank rows. Every pin must name one of the league's fields and timeslots, and no placement or slot twice.
 */
export function parsePinsForm(form: FormData, league: League, fields: string[]): PlayoffPin[] | { error: string } {
  if (!fields.length) return { error: "Sync the league first: its field names come from TUC." };
  const column = (name: string) => form.getAll(name).map((value) => String(value).trim());
  const [placements, fieldNames, timeslots] = [column("placement"), column("field"), column("timeslot")];
  const pins: PlayoffPin[] = [];
  for (const [index, placement] of placements.entries()) {
    const field = fieldNames[index] ?? "";
    const timeslot = timeslots[index] ?? "";
    if (!placement && !field && !timeslot) continue;
    if (!/^\d+$/.test(placement) || Number(placement) < 1 || Number(placement) > league.teamCount) {
      return { error: `A pin's placement must be a whole number from 1 to ${league.teamCount}.` };
    }
    const place = ordinal(Number(placement));
    if (!fields.includes(field)) {
      return { error: `The ${place} place pin names ${field || "no field"}, which is not one of this league's fields (${fields.join(", ")}).` };
    }
    if (!league.timeslots.includes(timeslot)) {
      return { error: `The ${place} place pin names ${timeslot || "no timeslot"}, which is not one of this league's timeslots.` };
    }
    const twin = pins.find((pin) => pin.placement === Number(placement));
    if (twin) return { error: `Only one pin can name the ${place} place game.` };
    const sharing = pins.find((pin) => pin.field === field && pin.timeslot === timeslot);
    if (sharing) {
      return { error: `The ${ordinal(sharing.placement)} and ${place} place pins both name ${field} at ${timeslot}.` };
    }
    pins.push({ placement: Number(placement), field, timeslot });
  }
  return pins.sort((a, b) => a.placement - b.placement);
}

/** Replaces the league's Playoff pins with ones parsePinsForm accepted. */
export async function savePlayoffPins(databaseUrl: string, id: string, pins: PlayoffPin[]): Promise<void> {
  await poolFor(databaseUrl).query("UPDATE leagues SET playoff_pins = $2 WHERE id = $1", [id, JSON.stringify(pins)]);
}

/** Reads the league defaults form: the default rating window and the blowout threshold, both whole numbers. */
export function parseDefaultsForm(form: FormData): { ratingWindow: number; blowoutThreshold: number } | { error: string } {
  const whole = (name: string) => {
    const value = String(form.get(name) ?? "").trim();
    return /^\d+$/.test(value) && Number(value) > 0 ? Number(value) : null;
  };
  const ratingWindow = whole("ratingWindow");
  const blowoutThreshold = whole("blowoutThreshold");
  if (ratingWindow === null || blowoutThreshold === null) {
    return { error: "The rating window and blowout threshold must be whole numbers." };
  }
  return { ratingWindow, blowoutThreshold };
}

/** Stored Runs keep their rating window, so this changes only what later Runs start from and how blowouts count. */
export async function saveLeagueDefaults(
  databaseUrl: string,
  id: string,
  defaults: { ratingWindow: number; blowoutThreshold: number },
): Promise<void> {
  await poolFor(databaseUrl).query("UPDATE leagues SET rating_window = $2, blowout_threshold = $3 WHERE id = $1", [
    id,
    defaults.ratingWindow,
    defaults.blowoutThreshold,
  ]);
}

/** Stored Runs keep the weights in their problems, so this changes only what later Runs start from. */
export async function saveDefaultWeights(databaseUrl: string, id: string, weights: Weights): Promise<void> {
  await poolFor(databaseUrl).query("UPDATE leagues SET weights = $2 WHERE id = $1", [id, weights]);
}

/** Reads the score threshold form: a Schedule score from 0 to 100, or blank for none. */
export function parseThresholdForm(form: FormData): { scoreThreshold: number | null } | { error: string } {
  const value = String(form.get("scoreThreshold") ?? "").trim();
  if (value === "") return { scoreThreshold: null };
  const scoreThreshold = Number(value);
  if (!/^\d+(\.\d+)?$/.test(value) || scoreThreshold > 100) {
    return { error: "The score threshold must be a number from 0 to 100, or blank for none." };
  }
  return { scoreThreshold };
}

/** Only the scheduler sets the league's score threshold: a new Backtest changes its suggestion, never the threshold. */
export async function saveScoreThreshold(databaseUrl: string, id: string, scoreThreshold: number | null): Promise<void> {
  await poolFor(databaseUrl).query("UPDATE leagues SET score_threshold = $2 WHERE id = $1", [id, scoreThreshold]);
}

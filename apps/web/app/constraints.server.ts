import type { ManualConstraint } from "@z3itwerk/schema";
import { poolFor } from "./pool.server";

export type StoredConstraint = { id: string; week: number; rule: ManualConstraint; description: string };

const kinds = ["unavailable", "required", "forbiddenMatchup", "lockedMatchup", "rematchBan", "backToBack"] as const;

/** Reads the Manual constraint form; `week` defaults to the Generate page's target week. */
export function parseConstraintForm(
  form: FormData,
  teams: string[],
  timeslots: string[],
  defaultWeek: number,
  lastWeek: number,
): { week: number; rule: ManualConstraint } | { error: string } {
  const text = (name: string) => String(form.get(name) ?? "").trim();
  const type = text("type") as (typeof kinds)[number];
  if (!kinds.includes(type)) return { error: "Choose a kind of constraint." };
  const week = text("week") === "" ? defaultWeek : Number(text("week"));
  if (!Number.isInteger(week) || week < 1 || week > lastWeek) {
    return { error: `The week must be a regular-season week, 1 to ${lastWeek}.` };
  }
  const scope = { hard: form.get("soft") === null, restOfSeason: form.get("restOfSeason") !== null };
  if (type === "rematchBan") {
    const weeks = text("weeks");
    if (!/^\d+$/.test(weeks) || Number(weeks) < 1) return { error: "The rematch ban must cover a whole number of weeks." };
    return { week, rule: { type, weeks: Number(weeks), ...scope } };
  }
  const team = text("teamA");
  const other = text("teamB");
  const named = type === "unavailable" || type === "required" ? [team] : [team, other];
  if (!named.every((name) => teams.includes(name))) return { error: "Choose teams from the league." };
  if (type === "unavailable" || type === "required") {
    const chosen = form.getAll("timeslot").map(String);
    if (!chosen.every((slot) => timeslots.includes(slot))) return { error: "Choose timeslots from the league." };
    if (type === "required") {
      if (chosen.length !== 1) return { error: "Choose exactly one timeslot." };
      return { week, rule: { type, team, timeslot: chosen[0]!, ...scope } };
    }
    if (!chosen.length) return { error: "Choose at least one timeslot." };
    return { week, rule: { type, team, timeslots: chosen as [string, ...string[]], ...scope } };
  }
  if (team === other) return { error: "Choose two different teams." };
  return { week, rule: { type, teams: [team, other], ...scope } };
}

/** Names a Manual constraint as the engine does, with its scope. */
export function describeConstraint(rule: ManualConstraint): string {
  const scope = `${rule.hard ? "hard" : "soft"}${rule.restOfSeason ? ", rest of season" : ""}`;
  const what =
    rule.type === "unavailable"
      ? `${rule.team} unavailable at ${rule.timeslots.join(", ")}`
      : rule.type === "required"
        ? `${rule.team} required at ${rule.timeslot}`
        : rule.type === "rematchBan"
          ? `No rematch within ${rule.weeks} weeks`
          : rule.type === "backToBack"
            ? `Back-to-back pair: ${rule.teams[0]} and ${rule.teams[1]}`
            : `${rule.type === "lockedMatchup" ? "Locked" : "Forbidden"} matchup: ${rule.teams[0]} vs ${rule.teams[1]}`;
  return `${what} (${scope})`;
}

export async function listConstraints(databaseUrl: string, leagueId: string): Promise<StoredConstraint[]> {
  const { rows } = await poolFor(databaseUrl).query<Omit<StoredConstraint, "description">>(
    `SELECT id::text, week, rule FROM manual_constraints WHERE league_id = $1 ORDER BY week, id`,
    [leagueId],
  );
  return rows.map((row) => ({ ...row, description: describeConstraint(row.rule) }));
}

/** The rules a Run for the Target week must carry: that week's, and rest-of-season ones from earlier weeks. */
export async function constraintsFor(databaseUrl: string, leagueId: string, targetWeek: number): Promise<ManualConstraint[]> {
  const { rows } = await poolFor(databaseUrl).query<{ rule: ManualConstraint }>(
    `SELECT rule FROM manual_constraints
     WHERE league_id = $1 AND (week = $2 OR (week < $2 AND (rule->>'restOfSeason')::boolean))
     ORDER BY week, id`,
    [leagueId, targetWeek],
  );
  return rows.map((row) => row.rule);
}

/** Adds a constraint, or replaces the one with the given id. */
export async function saveConstraint(
  databaseUrl: string,
  leagueId: string,
  id: string | null,
  week: number,
  rule: ManualConstraint,
): Promise<void> {
  if (id === null) {
    await poolFor(databaseUrl).query(`INSERT INTO manual_constraints (league_id, week, rule) VALUES ($1, $2, $3)`, [
      leagueId,
      week,
      rule,
    ]);
    return;
  }
  await poolFor(databaseUrl).query(`UPDATE manual_constraints SET week = $3, rule = $4 WHERE league_id = $1 AND id = $2`, [
    leagueId,
    id,
    week,
    rule,
  ]);
}

export async function removeConstraint(databaseUrl: string, leagueId: string, id: string): Promise<void> {
  await poolFor(databaseUrl).query(`DELETE FROM manual_constraints WHERE league_id = $1 AND id = $2`, [leagueId, id]);
}

/** The team names a constraint may use: those in the Sync snapshot that Runs are built from. */
export async function snapshotTeamNames(databaseUrl: string, snapshotId: string): Promise<string[]> {
  const { rows } = await poolFor(databaseUrl).query<{ name: string }>(
    `SELECT name FROM snapshot_teams WHERE snapshot_id = $1 ORDER BY name`,
    [snapshotId],
  );
  return rows.map((row) => row.name);
}

export interface SolveContract {
  [k: string]: unknown;
}
/**
 * This interface was referenced by `SolveContract`'s JSON-Schema
 * via the `definition` "SolveProblem".
 */
export interface SolveProblem {
  schemaVersion: "1";
  /**
   * @minItems 2
   */
  teams: [string, string, ...string[]];
  /**
   * @minItems 1
   */
  fields: [string, ...string[]];
  /**
   * @minItems 1
   */
  timeslots: [string, ...string[]];
}
/**
 * This interface was referenced by `SolveContract`'s JSON-Schema
 * via the `definition` "Game".
 */
export interface Game {
  field: string;
  timeslot: string;
  /**
   * @minItems 2
   * @maxItems 2
   */
  teams: [string, string];
}
/**
 * This interface was referenced by `SolveContract`'s JSON-Schema
 * via the `definition` "SolveResult".
 */
export interface SolveResult {
  schemaVersion: "1";
  games: Game[];
}

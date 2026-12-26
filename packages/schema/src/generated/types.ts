/**
 * This interface was referenced by `SolveContract`'s JSON-Schema
 * via the `definition` "SolveResult".
 */
export type SolveResult = ScheduleResult | InfeasibilityReport;

export interface SolveContract {
  [k: string]: unknown;
}
/**
 * This interface was referenced by `SolveContract`'s JSON-Schema
 * via the `definition` "Team".
 */
export interface Team {
  name: string;
  rating: number;
}
/**
 * This interface was referenced by `SolveContract`'s JSON-Schema
 * via the `definition` "SolveSettings".
 */
export interface SolveSettings {
  timeLimitSeconds: number;
  seed: number;
  /**
   * One solver worker, so the same problem and seed give the same schedule (ADR-0006).
   */
  singleThread: boolean;
}
/**
 * This interface was referenced by `SolveContract`'s JSON-Schema
 * via the `definition` "HistoryGame".
 */
export interface HistoryGame {
  week: number;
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
 * via the `definition` "SolveProblem".
 */
export interface SolveProblem {
  schemaVersion: "1";
  /**
   * @minItems 2
   */
  teams: [Team, Team, ...Team[]];
  /**
   * @minItems 1
   */
  fields: [string, ...string[]];
  /**
   * In start order; the last is the 11pm tier that 11pm balance counts.
   *
   * @minItems 1
   */
  timeslots: [string, ...string[]];
  /**
   * Every game in TUC before the Target week, played or not.
   */
  history: HistoryGame[];
  ratingWindow: number;
  settings: SolveSettings;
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
 * via the `definition` "ScheduleResult".
 */
export interface ScheduleResult {
  schemaVersion: "1";
  /**
   * @minItems 1
   */
  games: [Game, ...Game[]];
}
/**
 * This interface was referenced by `SolveContract`'s JSON-Schema
 * via the `definition` "InfeasibilityReport".
 */
export interface InfeasibilityReport {
  schemaVersion: "1";
  /**
   * The smallest set of conflicting rules.
   *
   * @minItems 1
   */
  rules: [string, ...string[]];
}

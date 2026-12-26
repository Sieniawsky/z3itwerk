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
  schemaVersion: "2";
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
  targetWeek: number;
  /**
   * Weeks before the Playoff weeks. The Rolling horizon plans no further.
   */
  regularSeasonWeeks: number;
  ratingWindow: number;
  weights: Weights;
  settings: SolveSettings;
}
/**
 * One weight per Soft goal, 0 (ignored) to 10. The engine scales each so that equal weights roughly follow the PRD's priority order, highest first.
 *
 * This interface was referenced by `SolveContract`'s JSON-Schema
 * via the `definition` "Weights".
 */
export interface Weights {
  /**
   * Balance combined 10pm+11pm counts across teams.
   */
  lateBalance: number;
  /**
   * Balance each team's counts at the timeslots before 10pm (7, 8 and 9pm).
   */
  timeslotBalance: number;
  /**
   * Keep opponents' ratings close, within the window.
   */
  ratingDifference: number;
  /**
   * Avoid Rematches this season, most of all recent ones.
   */
  rematches: number;
  /**
   * Avoid a late (10/11pm) or early (7pm) timeslot in consecutive weeks for the same team.
   */
  consecutiveLateOrEarly: number;
  /**
   * Balance each team's field counts.
   */
  fieldBalance: number;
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
  schemaVersion: "2";
  /**
   * @minItems 1
   */
  games: [Game, ...Game[]];
  objective: Objective;
}
/**
 * The solver's weighted total over the Target week and the weeks it planned after it, and each Soft goal's share of it.
 *
 * This interface was referenced by `SolveContract`'s JSON-Schema
 * via the `definition` "Objective".
 */
export interface Objective {
  value: number;
  terms: {
    lateBalance: number;
    timeslotBalance: number;
    ratingDifference: number;
    rematches: number;
    consecutiveLateOrEarly: number;
    fieldBalance: number;
  };
}
/**
 * This interface was referenced by `SolveContract`'s JSON-Schema
 * via the `definition` "InfeasibilityReport".
 */
export interface InfeasibilityReport {
  schemaVersion: "2";
  /**
   * The smallest set of conflicting rules.
   *
   * @minItems 1
   */
  rules: [string, ...string[]];
}

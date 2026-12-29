/**
 * This interface was referenced by `SolveContract`'s JSON-Schema
 * via the `definition` "ManualConstraint".
 */
export type ManualConstraint =
  | UnavailableConstraint
  | RequiredConstraint
  | ForbiddenMatchupConstraint
  | LockedMatchupConstraint
  | RematchBanConstraint
  | BackToBackConstraint;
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
 * Fixes a Placement game of the final Playoff week to one Slot.
 *
 * This interface was referenced by `SolveContract`'s JSON-Schema
 * via the `definition` "PlayoffPin".
 */
export interface PlayoffPin {
  /**
   * The place the game decides: 1 for the 1st place game.
   */
  placement: number;
  /**
   * One of the problem's fields, by its TUC name.
   */
  field: string;
  timeslot: string;
}
/**
 * This interface was referenced by `SolveContract`'s JSON-Schema
 * via the `definition` "SolveProblem".
 */
export interface SolveProblem {
  schemaVersion: "3";
  /**
   * @minItems 2
   */
  teams: [Team, Team, ...Team[]];
  /**
   * Field names as TUC gives them, e.g. LAM B. Fields are equivalent except where a Playoff pin names one.
   *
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
  /**
   * The Manual constraints for the Target week, including rest-of-season ones from earlier weeks.
   */
  constraints: ManualConstraint[];
  weights: Weights;
  /**
   * The League's Playoff pins, present only when the Target week is the final Playoff week: each fixes the Fixed matchup with its placement to one Slot.
   */
  playoffPins?: PlayoffPin[];
  /**
   * Present for a Playoff run only: the Playoff week's games as TUC has them. Their Matchups are fixed and the Rating window does not apply.
   */
  fixedMatchups?: FixedMatchup[];
  settings: SolveSettings;
}
/**
 * The team plays at none of the timeslots.
 *
 * This interface was referenced by `SolveContract`'s JSON-Schema
 * via the `definition` "UnavailableConstraint".
 */
export interface UnavailableConstraint {
  type: "unavailable";
  team: string;
  /**
   * @minItems 1
   */
  timeslots: [string, ...string[]];
  /**
   * Hard rule if true; otherwise a Soft goal at a fixed cost.
   */
  hard: boolean;
  /**
   * Applies to every week the Rolling horizon plans, not only the Target week.
   */
  restOfSeason: boolean;
}
/**
 * The team plays at the timeslot.
 *
 * This interface was referenced by `SolveContract`'s JSON-Schema
 * via the `definition` "RequiredConstraint".
 */
export interface RequiredConstraint {
  type: "required";
  team: string;
  timeslot: string;
  /**
   * Hard rule if true; otherwise a Soft goal at a fixed cost.
   */
  hard: boolean;
  /**
   * Applies to every week the Rolling horizon plans, not only the Target week.
   */
  restOfSeason: boolean;
}
/**
 * The two teams do not play each other.
 *
 * This interface was referenced by `SolveContract`'s JSON-Schema
 * via the `definition` "ForbiddenMatchupConstraint".
 */
export interface ForbiddenMatchupConstraint {
  type: "forbiddenMatchup";
  /**
   * @minItems 2
   * @maxItems 2
   */
  teams: [string, string];
  /**
   * Hard rule if true; otherwise a Soft goal at a fixed cost.
   */
  hard: boolean;
  /**
   * Applies to every week the Rolling horizon plans, not only the Target week.
   */
  restOfSeason: boolean;
}
/**
 * The two teams play each other.
 *
 * This interface was referenced by `SolveContract`'s JSON-Schema
 * via the `definition` "LockedMatchupConstraint".
 */
export interface LockedMatchupConstraint {
  type: "lockedMatchup";
  /**
   * @minItems 2
   * @maxItems 2
   */
  teams: [string, string];
  /**
   * Hard rule if true; otherwise a Soft goal at a fixed cost.
   */
  hard: boolean;
  /**
   * Applies to every week the Rolling horizon plans, not only the Target week.
   */
  restOfSeason: boolean;
}
/**
 * No two teams meet again within this many weeks of their last meeting.
 *
 * This interface was referenced by `SolveContract`'s JSON-Schema
 * via the `definition` "RematchBanConstraint".
 */
export interface RematchBanConstraint {
  type: "rematchBan";
  weeks: number;
  /**
   * Hard rule if true; otherwise a Soft goal at a fixed cost.
   */
  hard: boolean;
  /**
   * Applies to every week the Rolling horizon plans, not only the Target week.
   */
  restOfSeason: boolean;
}
/**
 * The two teams play different opponents in consecutive timeslots, on any field.
 *
 * This interface was referenced by `SolveContract`'s JSON-Schema
 * via the `definition` "BackToBackConstraint".
 */
export interface BackToBackConstraint {
  type: "backToBack";
  /**
   * @minItems 2
   * @maxItems 2
   */
  teams: [string, string];
  /**
   * Hard rule if true; otherwise a Soft goal at a fixed cost.
   */
  hard: boolean;
  /**
   * Applies to every week the Rolling horizon plans, not only the Target week.
   */
  restOfSeason: boolean;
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
  /**
   * Keep soft Manual constraints. Its unit is large, so at equal weights they hold unless the Hard rules leave no room.
   */
  manualConstraints: number;
}
/**
 * A Playoff week's Game as TUC has it: its Matchup is fixed, and only its Slot can change.
 *
 * This interface was referenced by `SolveContract`'s JSON-Schema
 * via the `definition` "FixedMatchup".
 */
export interface FixedMatchup {
  field: string;
  timeslot: string;
  /**
   * @minItems 2
   * @maxItems 2
   */
  teams: [string, string];
  /**
   * The place a Placement game decides, from its TUC label (1 for 1st); absent for other games.
   */
  placement?: number;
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
  schemaVersion: "3";
  /**
   * @minItems 1
   */
  games: [Game, ...Game[]];
  objective: Objective;
  score: ScheduleScore;
  diagnostics: Diagnostics;
  /**
   * A Playoff run's Swaps, in order, that turn TUC's week into this schedule. Empty when TUC's week keeps the pins and no swap improves the objective.
   */
  swaps?: Swap[];
  /**
   * A Playoff run's Schedule score minus that of TUC's week.
   */
  scoreChange?: number;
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
    /**
     * The cost of soft Manual constraints not met.
     */
    manualConstraints: number;
  };
}
/**
 * 0-100, from fixed reference weights that no Run's settings change (ADR-0008).
 *
 * This interface was referenced by `SolveContract`'s JSON-Schema
 * via the `definition` "ScheduleScore".
 */
export interface ScheduleScore {
  value: number;
  subScores: {
    lateBalance: number;
    timeslotBalance: number;
    ratingCloseness: number;
    rematches: number;
    fieldBalance: number;
  };
}
/**
 * This interface was referenced by `SolveContract`'s JSON-Schema
 * via the `definition` "Diagnostics".
 */
export interface Diagnostics {
  ratingGaps: {
    mean: number;
    max: number;
    min: number;
  };
  /**
   * Each team's season games at each timeslot, this week included, in timeslot order.
   */
  timeslotCounts: {
    team: string;
    counts: number[];
  }[];
  rematches: number;
  expectedBlowouts: number;
  /**
   * The Explanation report: template-generated statements, never AI-generated.
   */
  explanation: string[];
}
/**
 * An exchange of two Games' Slots: each game, at its Slot before the swap, moves to the other's.
 *
 * This interface was referenced by `SolveContract`'s JSON-Schema
 * via the `definition` "Swap".
 */
export interface Swap {
  /**
   * @minItems 2
   * @maxItems 2
   */
  games: [Game, Game];
}
/**
 * This interface was referenced by `SolveContract`'s JSON-Schema
 * via the `definition` "InfeasibilityReport".
 */
export interface InfeasibilityReport {
  schemaVersion: "3";
  /**
   * The smallest set of conflicting rules.
   *
   * @minItems 1
   */
  rules: [string, ...string[]];
}
/**
 * Scores any Schedule for the problem's Target week: a Run's, a hand edit or TUC's own.
 *
 * This interface was referenced by `SolveContract`'s JSON-Schema
 * via the `definition` "ScoreRequest".
 */
export interface ScoreRequest {
  schemaVersion: "3";
  problem: SolveProblem;
  /**
   * @minItems 1
   */
  games: [Game, ...Game[]];
}
/**
 * This interface was referenced by `SolveContract`'s JSON-Schema
 * via the `definition` "ScoreResult".
 */
export interface ScoreResult {
  schemaVersion: "3";
  score: ScheduleScore;
  diagnostics: Diagnostics;
  /**
   * Every Hard rule the Schedule breaks, hard Manual constraints included.
   */
  brokenRules: string[];
}
/**
 * A simulated Game's winning margin: intercept + slope × (winner's Rating − loser's Rating), plus normal noise with standard deviation sd, rounded; a margin of 0 or less is a tie.
 *
 * This interface was referenced by `SolveContract`'s JSON-Schema
 * via the `definition` "MarginModel".
 */
export interface MarginModel {
  intercept: number;
  slope: number;
  sd: number;
}
/**
 * Draws a Backtest week's Simulated results and updates Ratings with simple Elo (ADR-0007).
 *
 * This interface was referenced by `SolveContract`'s JSON-Schema
 * via the `definition` "SimulateRequest".
 */
export interface SimulateRequest {
  schemaVersion: "3";
  /**
   * Every Team with its Rating before the week.
   *
   * @minItems 2
   */
  teams: [Team, Team, ...Team[]];
  /**
   * @minItems 1
   */
  games: [Game, ...Game[]];
  kFactor: number;
  marginModel: MarginModel;
  seed: number;
}
/**
 * This interface was referenced by `SolveContract`'s JSON-Schema
 * via the `definition` "SimulatedResult".
 */
export interface SimulatedResult {
  field: string;
  timeslot: string;
  /**
   * @minItems 2
   * @maxItems 2
   */
  teams: [string, string];
  /**
   * The first team's score minus the second's: 0 is a tie.
   */
  margin: number;
}
/**
 * This interface was referenced by `SolveContract`'s JSON-Schema
 * via the `definition` "SimulateResult".
 */
export interface SimulateResult {
  schemaVersion: "3";
  /**
   * One per Game, in the request's order.
   */
  results: SimulatedResult[];
  /**
   * Every Team with its Rating after the week, in the request's order.
   */
  teams: Team[];
}

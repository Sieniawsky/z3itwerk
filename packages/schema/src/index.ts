import problemFixture from "../fixtures/thirty-team-problem.json" with { type: "json" };
import resultFixture from "../fixtures/thirty-team-result.json" with { type: "json" };
import { parseSolveProblem, parseSolveResult } from "./validate";

export {
  SchemaError,
  parseScoreRequest,
  parseScoreResult,
  parseSimulateRequest,
  parseSimulateResult,
  parseSolveProblem,
  parseSolveResult,
} from "./validate";
export type {
  Diagnostics,
  Game,
  ManualConstraint,
  MarginModel,
  InfeasibilityReport,
  Objective,
  ScheduleResult,
  ScheduleScore,
  ScoreRequest,
  ScoreResult,
  SimulateRequest,
  SimulateResult,
  SimulatedResult,
  PlayoffPin,
  SolveProblem,
  SolveResult,
  Swap,
  Weights,
} from "./generated/types";

export const thirtyTeamProblem = parseSolveProblem(problemFixture);
export const thirtyTeamResult = parseSolveResult(resultFixture);

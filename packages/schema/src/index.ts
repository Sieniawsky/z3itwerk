import problemFixture from "../fixtures/thirty-team-problem.json" with { type: "json" };
import resultFixture from "../fixtures/thirty-team-result.json" with { type: "json" };
import { parseSolveProblem, parseSolveResult } from "./validate";

export { SchemaError, parseScoreRequest, parseScoreResult, parseSolveProblem, parseSolveResult } from "./validate";
export type {
  Diagnostics,
  Game,
  ManualConstraint,
  InfeasibilityReport,
  Objective,
  ScheduleResult,
  ScheduleScore,
  ScoreRequest,
  ScoreResult,
  PlayoffPin,
  SolveProblem,
  SolveResult,
  Weights,
} from "./generated/types";

export const thirtyTeamProblem = parseSolveProblem(problemFixture);
export const thirtyTeamResult = parseSolveResult(resultFixture);

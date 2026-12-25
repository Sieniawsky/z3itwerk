import problemFixture from "../fixtures/thirty-team-problem.json" with { type: "json" };
import resultFixture from "../fixtures/thirty-team-result.json" with { type: "json" };
import { parseSolveProblem, parseSolveResult } from "./validate";

export { SchemaError, parseSolveProblem, parseSolveResult } from "./validate";
export type {
  Game,
  InfeasibilityReport,
  ScheduleResult,
  SolveProblem,
  SolveResult,
} from "./generated/types";

export const thirtyTeamProblem = parseSolveProblem(problemFixture);
export const thirtyTeamResult = parseSolveResult(resultFixture);

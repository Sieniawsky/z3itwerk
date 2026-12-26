import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SchemaError, parseSolveProblem, parseSolveResult } from "../src/index";

const fixtureDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../fixtures");

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(path.join(fixtureDir, name), "utf8"));
}

describe("solve schema", () => {
  it("accepts the hard-coded 30-team problem and a 15-game result", () => {
    const problem = parseSolveProblem(fixture("thirty-team-problem.json"));
    expect(problem.schemaVersion).toBe("3");
    expect(problem.teams).toHaveLength(30);
    expect(problem.teams[0]).toEqual({ name: "Team 1", rating: 1400 });
    expect(problem.settings).toEqual({ timeLimitSeconds: 60, seed: 1, singleThread: false });
    expect(problem.fields).toEqual(["Field 1", "Field 2", "Field 3"]);
    expect(problem.timeslots).toEqual(["7pm", "8pm", "9pm", "10pm", "11pm"]);
    expect(problem).toMatchObject({ targetWeek: 1, regularSeasonWeeks: 7 });
    expect(problem.weights.lateBalance).toBe(5);

    const result = parseSolveResult(fixture("thirty-team-result.json"));
    if (!("games" in result)) throw new Error("expected a schedule");
    expect(result.schemaVersion).toBe("3");
    expect(result.games).toHaveLength(15);
    expect(result.objective.value).toBe(750);
    expect(result.score.value).toBeGreaterThan(0);
    expect(result.diagnostics.explanation[0]).toMatch(/the largest gap this week/);
    expect(result.games[0]).toEqual({
      field: "Field 1",
      timeslot: "7pm",
      teams: ["Team 1", "Team 2"],
    });
    expect(result.games[14]).toEqual({
      field: "Field 3",
      timeslot: "11pm",
      teams: ["Team 29", "Team 30"],
    });
  });

  it("carries Playoff pins, each fixing a placement to a field and timeslot", () => {
    const problem = fixture("thirty-team-problem.json") as Record<string, unknown>;
    const pins = [{ placement: 1, field: "Field 2", timeslot: "8pm" }];
    expect(parseSolveProblem({ ...problem, playoffPins: pins }).playoffPins).toEqual(pins);
    expect(() => parseSolveProblem({ ...problem, playoffPins: [{ ...pins[0], placement: 0 }] })).toThrow(SchemaError);
  });

  it("rejects a problem that omits the schema version", () => {
    const problem = fixture("thirty-team-problem.json") as Record<string, unknown>;
    delete problem.schemaVersion;
    expect(() => parseSolveProblem(problem)).toThrow(SchemaError);
  });

  it("rejects a solver time limit over 10 minutes", () => {
    const problem = fixture("thirty-team-problem.json") as { settings: { timeLimitSeconds: number } };
    problem.settings.timeLimitSeconds = 601;
    expect(() => parseSolveProblem(problem)).toThrow(SchemaError);
  });

  it("rejects a Soft goal weight over 10", () => {
    const problem = fixture("thirty-team-problem.json") as { weights: { rematches: number } };
    problem.weights.rematches = 11;
    expect(() => parseSolveProblem(problem)).toThrow(SchemaError);
  });

  it("accepts each kind of Manual constraint", () => {
    const problem = fixture("thirty-team-problem.json") as Record<string, unknown>;
    const scope = { hard: true, restOfSeason: false };
    problem.constraints = [
      { type: "unavailable", team: "Team 1", timeslots: ["7pm", "8pm"], ...scope },
      { type: "required", team: "Team 2", timeslot: "11pm", ...scope },
      { type: "forbiddenMatchup", teams: ["Team 1", "Team 2"], ...scope },
      { type: "lockedMatchup", teams: ["Team 3", "Team 4"], ...scope },
      { type: "rematchBan", weeks: 3, ...scope },
      { type: "backToBack", teams: ["Team 5", "Team 6"], hard: false, restOfSeason: true },
    ];
    expect(parseSolveProblem(problem).constraints).toHaveLength(6);
  });

  it("rejects a Manual constraint missing what its kind needs", () => {
    const problem = fixture("thirty-team-problem.json") as Record<string, unknown>;
    problem.constraints = [{ type: "lockedMatchup", teams: ["Team 3"], hard: true, restOfSeason: false }];
    expect(() => parseSolveProblem(problem)).toThrow(SchemaError);
  });

  it("rejects a version 2 problem, which has no Manual constraints", () => {
    const problem = fixture("thirty-team-problem.json") as Record<string, unknown>;
    problem.schemaVersion = "2";
    delete problem.constraints;
    expect(() => parseSolveProblem(problem)).toThrow(SchemaError);
  });

  it("rejects a version 1 problem, which has no weights", () => {
    const problem = fixture("thirty-team-problem.json") as Record<string, unknown>;
    problem.schemaVersion = "1";
    delete problem.weights;
    expect(() => parseSolveProblem(problem)).toThrow(SchemaError);
  });

  it("accepts an infeasibility report that names the conflicting rules", () => {
    expect(
      parseSolveResult({
        schemaVersion: "3",
        rules: ["Every team plays once and every slot is filled"],
      }),
    ).toEqual({
      schemaVersion: "3",
      rules: ["Every team plays once and every slot is filled"],
    });
  });

  it("rejects a result that lists games and conflicting rules together", () => {
    const result = fixture("thirty-team-result.json") as Record<string, unknown>;
    result.rules = ["Every team plays once and every slot is filled"];
    expect(() => parseSolveResult(result)).toThrow(SchemaError);
  });

  it("rejects a result whose game does not name two teams", () => {
    const result = fixture("thirty-team-result.json") as {
      games: Array<{ teams: string[] }>;
    };
    result.games[0]!.teams = ["Team 1"];
    expect(() => parseSolveResult(result)).toThrow(SchemaError);
  });
});

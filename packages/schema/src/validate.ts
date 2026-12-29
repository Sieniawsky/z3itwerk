import Ajv2020 from "ajv/dist/2020.js";
import type { ValidateFunction } from "ajv";
import schema from "../solve.schema.json" with { type: "json" };
import type {
  ScoreRequest,
  ScoreResult,
  SimulateRequest,
  SimulateResult,
  SolveProblem,
  SolveResult,
} from "./generated/types";

const ajv = new Ajv2020({ allErrors: true, strict: true });
ajv.addSchema(schema);

const validateProblem = mustCompile<SolveProblem>(
  "https://z3itwerk.local/schema/solve/v3.json#/$defs/SolveProblem",
);
const validateResult = mustCompile<SolveResult>(
  "https://z3itwerk.local/schema/solve/v3.json#/$defs/SolveResult",
);
const validateScoreRequest = mustCompile<ScoreRequest>(
  "https://z3itwerk.local/schema/solve/v3.json#/$defs/ScoreRequest",
);
const validateScoreResult = mustCompile<ScoreResult>(
  "https://z3itwerk.local/schema/solve/v3.json#/$defs/ScoreResult",
);
const validateSimulateRequest = mustCompile<SimulateRequest>(
  "https://z3itwerk.local/schema/solve/v3.json#/$defs/SimulateRequest",
);
const validateSimulateResult = mustCompile<SimulateResult>(
  "https://z3itwerk.local/schema/solve/v3.json#/$defs/SimulateResult",
);

export class SchemaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SchemaError";
  }
}

export function parseSolveProblem(value: unknown): SolveProblem {
  if (!validateProblem(value)) fail(validateProblem);
  return value;
}

export function parseSolveResult(value: unknown): SolveResult {
  if (!validateResult(value)) fail(validateResult);
  return value;
}

export function parseScoreRequest(value: unknown): ScoreRequest {
  if (!validateScoreRequest(value)) fail(validateScoreRequest);
  return value;
}

export function parseScoreResult(value: unknown): ScoreResult {
  if (!validateScoreResult(value)) fail(validateScoreResult);
  return value;
}

export function parseSimulateRequest(value: unknown): SimulateRequest {
  if (!validateSimulateRequest(value)) fail(validateSimulateRequest);
  return value;
}

export function parseSimulateResult(value: unknown): SimulateResult {
  if (!validateSimulateResult(value)) fail(validateSimulateResult);
  return value;
}

function mustCompile<T>(ref: string): ValidateFunction<T> {
  const validate = ajv.getSchema<T>(ref);
  if (!validate) throw new Error(`Missing schema ${ref}`);
  return validate;
}

function fail(validate: ValidateFunction): never {
  const message = (validate.errors ?? [])
    .map((error) => `${error.instancePath || "/"} ${error.message ?? "is invalid"}`)
    .join("; ");
  throw new SchemaError(message || "Payload does not match the solve schema");
}

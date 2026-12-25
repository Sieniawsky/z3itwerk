import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compile, type JSONSchema } from "json-schema-to-typescript";
import schema from "../solve.schema.json" with { type: "json" };

const packageRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.join(packageRoot, "../..");

const types = await compile(schema as JSONSchema, "SolveContract", {
  additionalProperties: false,
  bannerComment: "",
  unreachableDefinitions: true,
  style: { singleQuote: false },
});

writeFileSync(path.join(packageRoot, "src/generated/types.ts"), types);

const solverDir = path.join(repoRoot, "services/solver");
const generated = spawnSync(
  "uv",
  [
    "run",
    "--directory",
    solverDir,
    "datamodel-codegen",
    "--input",
    path.join(packageRoot, "solve.schema.json"),
    "--input-file-type",
    "jsonschema",
    "--output",
    path.join(solverDir, "src/solver/models.py"),
    "--output-model-type",
    "pydantic_v2.BaseModel",
    "--target-python-version",
    "3.12",
    "--extra-fields",
    "forbid",
    "--enum-field-as-literal",
    "all",
    "--use-annotated",
    "--collapse-root-models",
    "--disable-timestamp",
    "--formatters",
    "black",
  ],
  { stdio: "inherit" },
);

if (generated.status !== 0) {
  throw new Error("datamodel-codegen failed");
}

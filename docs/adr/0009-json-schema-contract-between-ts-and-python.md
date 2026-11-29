# One JSON Schema is the contract between the TypeScript API and the Python solver

The solver must be Python because that's where OR-Tools is available, while everything else is TypeScript. A single JSON Schema in `packages/schema` defines the scheduling problem and its result. TypeScript types and Pydantic models are both generated from it, so neither side can drift from the other. Every stored problem records its schema version, so old runs stay readable for auditing.

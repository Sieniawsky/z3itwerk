-- A Manual constraint applies to its week, or to that week and every later one when its rule is rest-of-season.
-- The rule is the engine's ManualConstraint as each Run's problem carries it (ADR-0009).
CREATE TABLE manual_constraints (
  id bigserial PRIMARY KEY,
  league_id bigint NOT NULL REFERENCES leagues ON DELETE CASCADE,
  week integer NOT NULL CHECK (week > 0),
  rule jsonb NOT NULL
);
CREATE INDEX manual_constraints_league ON manual_constraints (league_id, week);

-- A Past league is read-only: it can be viewed but never scheduled.
ALTER TABLE leagues ADD COLUMN past boolean NOT NULL DEFAULT false;

-- A Run is built only from its Sync snapshot (ADR-0002). Its problem is the exact engine input, which
-- carries the schema version, rating window and settings (time limit, seed, single-thread flag) (ADR-0006).
CREATE TABLE runs (
  id bigserial PRIMARY KEY,
  league_id bigint NOT NULL REFERENCES leagues ON DELETE CASCADE,
  snapshot_id bigint NOT NULL REFERENCES sync_snapshots,
  target_week integer NOT NULL CHECK (target_week > 0),
  schema_version text NOT NULL,
  problem jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('running', 'succeeded', 'infeasible', 'failed')),
  -- The engine's schedule or infeasibility report.
  result jsonb,
  error text,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

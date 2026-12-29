-- A Backtest replays a Past league's Regular season from its own simulated history. It is kept apart from runs and
-- never feeds a live problem (ADR-0007).
CREATE TABLE backtests (
  id bigserial PRIMARY KEY,
  league_id bigint NOT NULL REFERENCES leagues ON DELETE CASCADE,
  snapshot_id bigint NOT NULL REFERENCES sync_snapshots,
  k_factor double precision NOT NULL CHECK (k_factor > 0),
  -- The engine's MarginModel (ADR-0009).
  margin_model jsonb NOT NULL,
  seed integer NOT NULL CHECK (seed >= 0),
  -- The week-1 problem: the league's teams at their week-1 Ratings and no history. Each week's problem builds on it.
  problem jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('running', 'succeeded', 'failed')),
  error text,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

-- One simulated Week: the exact solve input, the engine's schedule, and its Simulated results and Ratings after.
CREATE TABLE backtest_weeks (
  backtest_id bigint NOT NULL REFERENCES backtests ON DELETE CASCADE,
  week integer NOT NULL CHECK (week > 0),
  problem jsonb NOT NULL,
  result jsonb NOT NULL,
  simulated jsonb NOT NULL,
  PRIMARY KEY (backtest_id, week)
);

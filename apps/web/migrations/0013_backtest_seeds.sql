-- A Backtest runs several Seeds in parallel. Each Seed is its own sequence of Weeks that succeeds or fails alone, so
-- one seed's failure keeps the others' results.
CREATE TABLE backtest_seeds (
  backtest_id bigint NOT NULL REFERENCES backtests ON DELETE CASCADE,
  seed integer NOT NULL CHECK (seed >= 0),
  status text NOT NULL CHECK (status IN ('running', 'succeeded', 'failed')),
  error text,
  finished_at timestamptz,
  PRIMARY KEY (backtest_id, seed)
);

-- Single-seed backtests become backtests with one seed.
INSERT INTO backtest_seeds (backtest_id, seed, status, error, finished_at)
SELECT id, seed, status, error, finished_at FROM backtests;

ALTER TABLE backtest_weeks ADD COLUMN seed integer;
UPDATE backtest_weeks w SET seed = b.seed FROM backtests b WHERE b.id = w.backtest_id;
ALTER TABLE backtest_weeks
  ALTER COLUMN seed SET NOT NULL,
  DROP CONSTRAINT backtest_weeks_pkey,
  ADD PRIMARY KEY (backtest_id, seed, week),
  ADD FOREIGN KEY (backtest_id, seed) REFERENCES backtest_seeds ON DELETE CASCADE;

ALTER TABLE backtests DROP COLUMN seed, DROP COLUMN status, DROP COLUMN error, DROP COLUMN finished_at;

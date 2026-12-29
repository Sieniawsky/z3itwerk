-- The Automatic pipeline's state for each played Week of a League: watched by scheduled Syncs until it is a Finalized
-- week, or stopped by an issue or failure until the scheduler re-runs it.
CREATE TABLE pipelines (
  league_id bigint NOT NULL REFERENCES leagues ON DELETE CASCADE,
  week integer NOT NULL CHECK (week > 0),
  status text NOT NULL CHECK (status IN ('watching', 'finalized', 'stopped')),
  -- Why it stopped, as emailed to the scheduler; null unless stopped.
  reason text,
  -- The Sync snapshot of the Week's latest check: the baseline for spotting scores corrected in earlier Weeks.
  snapshot_id bigint REFERENCES sync_snapshots,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (league_id, week)
);

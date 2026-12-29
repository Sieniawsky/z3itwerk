-- The Runs the Automatic pipeline launched together for a Target week, once the previous Week was a Finalized week.
-- One per league and week, so a week's pipeline never launches a second.
CREATE TABLE run_batches (
  id bigserial PRIMARY KEY,
  league_id bigint NOT NULL REFERENCES leagues ON DELETE CASCADE,
  target_week integer NOT NULL CHECK (target_week > 0),
  -- When the scheduler was emailed that the batch finished; null until then.
  emailed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (league_id, target_week)
);
ALTER TABLE runs ADD COLUMN batch_id bigint REFERENCES run_batches ON DELETE CASCADE;

-- The Schedule the scheduler chose to enter into TUC for a Week: a Run's own or a hand edit.
CREATE TABLE selected_schedules (
  league_id bigint NOT NULL REFERENCES leagues ON DELETE CASCADE,
  week integer NOT NULL CHECK (week > 0),
  run_id bigint NOT NULL REFERENCES runs ON DELETE CASCADE,
  selected_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (league_id, week)
);

-- The Schedule score below which a run batch's best is flagged in its email; null for none.
ALTER TABLE leagues ADD COLUMN score_threshold real;

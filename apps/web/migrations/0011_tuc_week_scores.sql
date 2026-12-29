-- The engine's score of a TUC Week as one Sync snapshot captured it, made the first time the week is reviewed.
CREATE TABLE tuc_week_scores (
  snapshot_id bigint NOT NULL REFERENCES sync_snapshots,
  week integer NOT NULL,
  result jsonb NOT NULL,
  PRIMARY KEY (snapshot_id, week)
);

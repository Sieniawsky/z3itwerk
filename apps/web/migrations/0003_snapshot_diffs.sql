-- What a Sync snapshot changed against its predecessor, written in the transaction that inserts it.
-- The first snapshot of a league has no predecessor and no row.
CREATE TABLE snapshot_diffs (
  snapshot_id bigint PRIMARY KEY REFERENCES sync_snapshots,
  -- Games scored since the predecessor, and earlier scores that changed or were withdrawn.
  games_scored integer NOT NULL,
  scores_corrected integer NOT NULL,
  ratings_changed integer NOT NULL,
  games_added integer NOT NULL,
  games_removed integer NOT NULL
);

CREATE TRIGGER snapshot_diffs_unchangeable BEFORE UPDATE OR DELETE ON snapshot_diffs
  FOR EACH ROW EXECUTE FUNCTION refuse_snapshot_change();

-- A Cancelled game: TUC marked it cancelled, so it is settled with no result (null scores).
ALTER TABLE snapshot_games ADD COLUMN cancelled boolean NOT NULL DEFAULT false;
-- Games cancelled since the predecessor; 0 for diffs written before cancellations were captured.
ALTER TABLE snapshot_diffs ADD COLUMN games_cancelled integer NOT NULL DEFAULT 0;
